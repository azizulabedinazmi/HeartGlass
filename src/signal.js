// Signal processing for optical pulse (PPG / rPPG) estimation.
// Pure functions plus a small stateful estimator, so everything here runs in Node tests.

export const MIN_BPM = 42;
export const MAX_BPM = 210;
export const ANALYSIS_FS = 30;
export const FIRST_WINDOW_S = 15;
export const ROLLING_WINDOW_S = 20;
export const MAX_FRAME_GAP_S = 0.25;
export const FACE_REGIONS = ['forehead', 'left cheek', 'right cheek'];
export const FINGER_CHANNELS = ['red', 'green'];

const MIN_HZ = MIN_BPM / 60;
const MAX_HZ = MAX_BPM / 60;

// ---------- pixels ----------

// Average RGB over an RGBA pixel array. Counts pixels near black or near white (all channels),
// and, separately, how often each channel is saturated: with the flash on, red is often pinned
// at 255 across a fingertip while green still carries the pulse.
export function summarizePixels(data, size) {
  const count = Math.max(1, Math.min(data.length / 4, size * size));
  let r = 0, g = 0, b = 0, dark = 0, bright = 0, satR = 0, satG = 0, satB = 0;
  for (let i = 0; i < count * 4; i += 4) {
    const R = data[i], G = data[i + 1], B = data[i + 2];
    r += R; g += G; b += B;
    if (R >= 250) satR++;
    if (G >= 250) satG++;
    if (B >= 250) satB++;
    if (R <= 8 && G <= 8 && B <= 8) dark++;
    else if (R >= 250 && G >= 250 && B >= 250) bright++;
  }
  return {
    r: r / count, g: g / count, b: b / count,
    dark: dark / count, bright: bright / count,
    satR: satR / count, satG: satG / count, satB: satB / count,
  };
}

// A channel with most of its pixels saturated cannot show a pulse.
export const SATURATED = 0.5;

export const luminance = (s) => 0.299 * s.r + 0.587 * s.g + 0.114 * s.b;

// ---------- basic series helpers ----------

export function mean(x) {
  let s = 0;
  for (const v of x) s += v;
  return x.length ? s / x.length : 0;
}

export function std(x) {
  const m = mean(x);
  let s = 0;
  for (const v of x) s += (v - m) ** 2;
  return x.length > 1 ? Math.sqrt(s / (x.length - 1)) : 0;
}

export function median(x) {
  if (!x.length) return NaN;
  const s = [...x].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Centered moving average; the window shrinks at the edges.
export function movingAverage(values, width) {
  const n = values.length;
  const half = Math.max(1, Math.floor(width / 2));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + values[i];
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    out[i] = (prefix[b] - prefix[a]) / (b - a);
  }
  return out;
}

// Fractional change from a slowly varying baseline: 1% above baseline -> ~0.01.
// The 5-count minimum avoids dividing by a near-zero baseline.
export function relativeChange(values, baseline) {
  return values.map((value, i) => value / Math.max(5, baseline[i]) - 1);
}

// ---------- timing ----------

export function checkTiming(times) {
  if (times.length < 3) return { ok: false, fps: 0, maxGap: 0, cv: 0, reason: 'not enough frames' };
  const dts = [];
  for (let i = 1; i < times.length; i++) dts.push(times[i] - times[i - 1]);
  const span = times[times.length - 1] - times[0];
  const fps = (times.length - 1) / span;
  const maxGap = Math.max(...dts);
  const cv = std(dts) / mean(dts);
  let reason = null;
  if (dts.some((d) => d <= 0)) reason = 'timestamps out of order';
  else if (maxGap > MAX_FRAME_GAP_S) reason = `missing frames (gap ${maxGap.toFixed(2)} s)`;
  else if (fps < 12) reason = `frame rate too low (${fps.toFixed(1)} FPS)`;
  else if (cv > 0.6) reason = 'irregular frame cadence';
  return { ok: !reason, fps, maxGap, cv, reason };
}

// Linear interpolation of an unevenly sampled series onto an even grid, using real timestamps.
export function resample(times, values, fs = ANALYSIS_FS) {
  const t0 = times[0];
  const span = times[times.length - 1] - t0;
  const n = Math.floor(span * fs) + 1;
  const outT = new Array(n);
  const outV = new Array(n);
  let j = 0;
  for (let k = 0; k < n; k++) {
    const t = t0 + k / fs;
    while (j < times.length - 2 && times[j + 1] < t) j++;
    const dt = times[j + 1] - times[j] || 1;
    const frac = Math.min(1, Math.max(0, (t - times[j]) / dt));
    outT[k] = t;
    outV[k] = values[j] + (values[j + 1] - values[j]) * frac;
  }
  return { times: outT, values: outV };
}

// ---------- filtering ----------

export function biquad(type, fc, fs, q = Math.SQRT1_2) {
  const w0 = (2 * Math.PI * fc) / fs;
  const alpha = Math.sin(w0) / (2 * q);
  const c = Math.cos(w0);
  const a0 = 1 + alpha;
  const b = type === 'lowpass'
    ? [(1 - c) / 2, 1 - c, (1 - c) / 2]
    : [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  return { type, b0: b[0] / a0, b1: b[1] / a0, b2: b[2] / a0, a1: (-2 * c) / a0, a2: (1 - alpha) / a0 };
}

function runBiquad(f, x) {
  const y = new Array(x.length);
  let x1 = x[0], x2 = x[0];
  let y1 = f.type === 'lowpass' ? x[0] : 0, y2 = y1;
  for (let i = 0; i < x.length; i++) {
    const v = f.b0 * x[i] + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}

// Zero-phase band-pass (forward + backward) over the plausible heart-rate band, with reflection padding.
export function bandpass(x, fs = ANALYSIS_FS, lo = MIN_HZ, hi = MAX_HZ) {
  if (x.length < 8) return x.slice();
  const pad = Math.min(x.length - 1, Math.round(fs * 1.5));
  const padded = [];
  for (let i = pad; i > 0; i--) padded.push(2 * x[0] - x[i]);
  padded.push(...x);
  for (let i = 1; i <= pad; i++) padded.push(2 * x[x.length - 1] - x[x.length - 1 - i]);
  const sections = [biquad('highpass', lo, fs), biquad('lowpass', hi, fs)];
  let y = padded;
  for (const s of sections) y = runBiquad(s, y);
  y.reverse();
  for (const s of sections) y = runBiquad(s, y);
  y.reverse();
  return y.slice(pad, pad + x.length);
}

// Causal filter for the live waveform display (one sample at a time).
export function createLiveFilter(fs = ANALYSIS_FS) {
  const hp = biquad('highpass', MIN_HZ, fs);
  const lp = biquad('lowpass', MAX_HZ, fs);
  const alpha = 1 / fs;
  let baseline = null;
  const st = [null, null];
  const step = (f, k, v) => {
    if (!st[k]) st[k] = { x1: v, x2: v, y1: f.type === 'lowpass' ? v : 0, y2: f.type === 'lowpass' ? v : 0 };
    const s = st[k];
    const y = f.b0 * v + f.b1 * s.x1 + f.b2 * s.x2 - f.a1 * s.y1 - f.a2 * s.y2;
    s.x2 = s.x1; s.x1 = v; s.y2 = s.y1; s.y1 = y;
    return y;
  };
  return {
    push(value) {
      baseline = baseline === null ? value : baseline + alpha * (value - baseline);
      const rel = -(value / Math.max(5, baseline) - 1);
      return step(lp, 1, step(hp, 0, rel));
    },
    reset() { baseline = null; st[0] = st[1] = null; },
  };
}

// ---------- face: Plane-Orthogonal-to-Skin (Wang et al., 2017) ----------

export function posSignal(r, g, b, fs = ANALYSIS_FS) {
  const n = r.length;
  const l = Math.max(2, Math.round(1.6 * fs));
  const h = new Array(n).fill(0);
  if (n < l) return h;
  for (let t = 0; t + l <= n; t++) {
    let mr = 0, mg = 0, mb = 0;
    for (let k = t; k < t + l; k++) { mr += r[k]; mg += g[k]; mb += b[k]; }
    mr /= l; mg /= l; mb /= l;
    const s1 = new Array(l);
    const s2 = new Array(l);
    for (let k = 0; k < l; k++) {
      const R = r[t + k] / mr, G = g[t + k] / mg, B = b[t + k] / mb;
      s1[k] = G - B;
      s2[k] = G + B - 2 * R;
    }
    const sd2 = std(s2);
    const alpha = sd2 > 1e-12 ? std(s1) / sd2 : 0;
    const seg = s1.map((v, k) => v + alpha * s2[k]);
    const m = mean(seg);
    for (let k = 0; k < l; k++) h[t + k] += seg[k] - m;
  }
  return h;
}

// ---------- estimates ----------

export function spectrum(x, fs = ANALYSIS_FS, fMin = 0.6, fMax = 4.0, step = 0.005) {
  const n = x.length;
  const m = mean(x);
  const w = x.map((v, i) => (v - m) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, n - 1))));
  const freqs = [];
  const power = [];
  for (let f = fMin; f <= fMax + 1e-9; f += step) {
    const d = (2 * Math.PI * f) / fs;
    const cd = Math.cos(d), sd = Math.sin(d);
    let c = 1, s = 0, re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      re += w[i] * c; im -= w[i] * s;
      const c2 = c * cd - s * sd;
      s = s * cd + c * sd; c = c2;
    }
    freqs.push(f);
    power.push(re * re + im * im);
  }
  return { freqs, power };
}

// Strongest repeating frequency within 42-210 BPM, plus an SNR in dB
// (power near the fundamental and its first harmonic vs. the rest of the band).
export function spectralEstimate(x, fs = ANALYSIS_FS) {
  const { freqs, power } = spectrum(x, fs);
  let best = -1;
  for (let i = 0; i < freqs.length; i++) {
    if (freqs[i] < MIN_HZ || freqs[i] > MAX_HZ) continue;
    if (best < 0 || power[i] > power[best]) best = i;
  }
  if (best < 0) return { bpm: NaN, hz: NaN, snrDb: -Infinity };
  let f0 = freqs[best];
  if (best > 0 && best < freqs.length - 1) {
    const a = power[best - 1], b = power[best], c = power[best + 1];
    const den = a - 2 * b + c;
    if (den !== 0) f0 += (0.5 * (a - c) / den) * (freqs[1] - freqs[0]);
  }
  let sig = 0, noise = 0;
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i];
    if (Math.abs(f - f0) <= 0.1 || Math.abs(f - 2 * f0) <= 0.2) sig += power[i];
    else noise += power[i];
  }
  const snrDb = noise > 0 ? 10 * Math.log10(sig / noise) : Infinity;
  return { bpm: f0 * 60, hz: f0, snrDb };
}

// Local maxima with a prominence test and a refractory distance; weaker neighbours are rejected.
export function findPeaks(x, fs = ANALYSIS_FS, { minDistanceS = 60 / MAX_BPM, minProminence } = {}) {
  const sd = std(x);
  const promFloor = minProminence ?? 0.35 * sd;
  const w = Math.round(0.6 * fs);
  const candidates = [];
  const rejected = [];
  for (let i = 1; i < x.length - 1; i++) {
    if (!(x[i] > x[i - 1] && x[i] >= x[i + 1])) continue;
    let leftMin = x[i], rightMin = x[i];
    for (let k = Math.max(0, i - w); k < i; k++) leftMin = Math.min(leftMin, x[k]);
    for (let k = i + 1; k <= Math.min(x.length - 1, i + w); k++) rightMin = Math.min(rightMin, x[k]);
    const prominence = x[i] - Math.max(leftMin, rightMin);
    if (prominence < promFloor) rejected.push({ index: i, value: x[i], prominence, reason: 'low prominence' });
    else candidates.push({ index: i, value: x[i], prominence });
  }
  const minDist = Math.max(1, Math.round(minDistanceS * fs));
  const kept = [];
  for (const p of [...candidates].sort((a, b) => b.value - a.value)) {
    if (kept.some((k) => Math.abs(k.index - p.index) < minDist)) rejected.push({ ...p, reason: 'too close to a stronger peak' });
    else kept.push(p);
  }
  kept.sort((a, b) => a.index - b.index);
  return { peaks: kept, rejected };
}

export function intervalEstimate(peaks, fs = ANALYSIS_FS) {
  const intervals = [];
  for (let i = 1; i < peaks.length; i++) intervals.push((peaks[i].index - peaks[i - 1].index) / fs);
  if (intervals.length < 3) return { bpm: NaN, intervals, regularity: 0 };
  const med = median(intervals);
  const regular = intervals.filter((v) => Math.abs(v - med) <= 0.25 * med).length / intervals.length;
  return { bpm: 60 / med, intervals, regularity: regular };
}

export const estimatesAgree = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= Math.max(5, 0.06 * b);

// Run both estimators on one filtered source and decide whether it is usable.
export function analyzeSource(name, filtered, fs = ANALYSIS_FS, { minSnrDb = 0 } = {}) {
  const spec = spectralEstimate(filtered, fs);
  const minDistanceS = Number.isFinite(spec.hz) ? Math.max(60 / MAX_BPM, 0.5 / spec.hz) : 60 / MAX_BPM;
  const { peaks, rejected } = findPeaks(filtered, fs, { minDistanceS });
  const iv = intervalEstimate(peaks, fs);
  const out = {
    name,
    spectralBpm: spec.bpm,
    snrDb: spec.snrDb,
    intervalBpm: iv.bpm,
    regularity: iv.regularity,
    modulation: std(filtered),
    peaks,
    rejectedPeaks: rejected,
    accepted: false,
    reason: null,
  };
  if (!(out.modulation > 1e-5)) out.reason = 'no modulation';
  else if (spec.snrDb < minSnrDb) out.reason = `low SNR (${spec.snrDb.toFixed(1)} dB)`;
  else if (!Number.isFinite(iv.bpm)) out.reason = 'too few peaks';
  else if (iv.regularity < 0.6) out.reason = 'irregular peak intervals';
  else if (!estimatesAgree(iv.bpm, spec.bpm)) out.reason = `estimates disagree (${iv.bpm.toFixed(0)} vs ${spec.bpm.toFixed(0)} BPM)`;
  else if (spec.bpm < MIN_BPM || spec.bpm > MAX_BPM) out.reason = 'outside 42-210 BPM';
  else out.accepted = true;
  if (out.accepted) out.bpm = (iv.bpm + spec.bpm) / 2;
  return out;
}

// Turn one channel of the evenly sampled window into a filtered pulse signal (fingertip).
export function fingertipPulse(values, fs = ANALYSIS_FS) {
  const baseline = movingAverage(values, Math.round(fs));
  // Blood absorbs light, so brightness dips at each beat: invert so beats point up.
  const rel = relativeChange(values, baseline).map((v) => -v);
  return bandpass(rel, fs);
}

export function facePulse(r, g, b, fs = ANALYSIS_FS) {
  return bandpass(posSignal(r, g, b, fs), fs);
}

// Analyze a window of frames: [{ t, sources: [{ r, g, b }] }].
export function analyzeWindow(frames, mode, fs = ANALYSIS_FS) {
  const times = frames.map((f) => f.t);
  const timing = checkTiming(times);
  const base = { accepted: false, bpm: null, timing, sources: [], selected: null, peaks: [], filtered: null };
  if (!timing.ok) return { ...base, reason: timing.reason };

  const pick = (src, ch) => frames.map((f) => f.sources[src][ch]);
  const grid = resample(times, pick(0, 'r'), fs).times;
  const even = (src, ch) => resample(times, pick(src, ch), fs).values;

  if (mode === 'face') {
    const results = FACE_REGIONS.map((name, i) => {
      const filtered = facePulse(even(i, 'r'), even(i, 'g'), even(i, 'b'), fs);
      return { ...analyzeSource(name, filtered, fs, { minSnrDb: -1 }), filtered };
    });
    const ok = results.filter((s) => s.accepted);
    let cluster = [];
    for (const s of ok) {
      const c = ok.filter((o) => Math.abs(o.bpm - s.bpm) <= 6);
      if (c.length > cluster.length) cluster = c;
    }
    const sources = results.map(({ filtered, ...rest }) => rest);
    if (cluster.length < 2) {
      const reason = ok.length >= 2 ? 'face regions disagree' : `face regions unusable: ${results.map((s) => `${s.name} ${s.reason ?? 'ok'}`).join('; ')}`;
      return { ...base, sources, reason };
    }
    const values = grid.map((_, k) => cluster.reduce((acc, s) => acc + s.filtered[k], 0) / cluster.length);
    const best = cluster.reduce((a, b) => (b.snrDb > a.snrDb ? b : a));
    return {
      ...base,
      accepted: true,
      reason: null,
      bpm: mean(cluster.map((s) => s.bpm)),
      selected: cluster.map((s) => s.name).join(' + '),
      sources,
      peaks: best.peaks.map((p) => grid[p.index]),
      filtered: { times: grid, values },
    };
  }

  const satKey = { red: 'satR', green: 'satG' };
  const results = FINGER_CHANNELS.map((name) => {
    const sat = mean(frames.map((f) => f.sources[0][satKey[name]] ?? 0));
    const filtered = fingertipPulse(even(0, name[0]), fs);
    if (sat > SATURATED) {
      return { name, accepted: false, reason: `${name} channel saturated (${Math.round(sat * 100)}% of pixels)`, saturation: sat, peaks: [], rejectedPeaks: [], snrDb: -Infinity, regularity: 0, modulation: 0, filtered };
    }
    return { ...analyzeSource(name, filtered, fs, { minSnrDb: 1 }), saturation: sat, filtered };
  });
  const ok = results.filter((s) => s.accepted).sort((a, b) => b.snrDb - a.snrDb);
  const sources = results.map(({ filtered, ...rest }) => rest);
  if (!ok.length) return { ...base, sources, reason: results.map((s) => `${s.name}: ${s.reason}`).join('; ') };
  const best = ok[0];
  return {
    ...base,
    accepted: true,
    reason: null,
    bpm: best.bpm,
    selected: best.name,
    sources,
    peaks: best.peaks.map((p) => grid[p.index]),
    filtered: { times: grid, values: best.filtered },
  };
}

// ---------- per-frame quality ----------

// Largest frame-to-frame brightness change accepted. A fingertip pulse changes brightness by a
// few percent over a whole beat, so a bigger jump between two frames means motion or exposure.
const JUMP_LIMIT = { fingertip: 0.12, face: 0.08 };

export function classifyFrame(frame, prev, mode) {
  for (const s of frame.sources) {
    if (s.dark + s.bright > 0.4) return { ok: false, reason: 'clipping (too dark or too bright)' };
    if (mode === 'face' && Math.max(s.satR ?? 0, s.satG ?? 0, s.satB ?? 0) > SATURATED) return { ok: false, reason: 'clipping (overexposed skin)' };
  }
  if (mode === 'fingertip') {
    const s = frame.sources[0];
    if (s.r < 30) return { ok: false, reason: 'low light' };
    // Red must dominate. When red is clipped its true level is higher than measured, so a
    // smaller margin is enough.
    const margin = (s.satR ?? 0) > SATURATED ? 1.15 : 1.3;
    if (s.r < margin * s.g || s.r < margin * s.b) return { ok: false, reason: 'no fingertip contact' };
    if ((s.satG ?? 0) > SATURATED) return { ok: false, reason: 'clipping (too bright: press lighter or move off the flash)' };
  } else if (frame.sources.some((s) => luminance(s) < 25)) {
    return { ok: false, reason: 'low light' };
  }
  if (prev) {
    const ratios = frame.sources.map((s, i) => luminance(s) / Math.max(1, luminance(prev.sources[i])) - 1);
    if (ratios.some((v) => Math.abs(v) > JUMP_LIMIT[mode])) {
      const uniform = ratios.every((v) => Math.sign(v) === Math.sign(ratios[0]) && Math.abs(v - ratios[0]) < 0.03);
      return { ok: false, reason: mode === 'face' && !uniform ? 'motion' : 'sudden brightness change (motion or exposure)' };
    }
  }
  return { ok: true, reason: null };
}

// ---------- rolling estimator ----------

export function createEstimator({ mode = 'fingertip', fs = ANALYSIS_FS, firstWindowS = FIRST_WINDOW_S, rollingWindowS = ROLLING_WINDOW_S } = {}) {
  let frames = [];
  let prev = null;
  let lastIssue = null;
  let restarts = 0;
  let pulses = 0;
  let lastCountedPeak = -Infinity;
  let everAccepted = false;

  const restart = (reason) => {
    frames = [];
    lastIssue = reason;
    restarts++;
  };

  return {
    get mode() { return mode; },
    get restarts() { return restarts; },
    get pulses() { return pulses; },
    get lastIssue() { return lastIssue; },
    push(frame) {
      if (prev && frame.t - prev.t > MAX_FRAME_GAP_S) restart(`missing frames (gap ${(frame.t - prev.t).toFixed(2)} s)`);
      const q = classifyFrame(frame, prev, mode);
      prev = frame;
      if (!q.ok) {
        restart(q.reason);
        return q;
      }
      frames.push(frame);
      const cutoff = frame.t - rollingWindowS - 0.5;
      while (frames.length && frames[0].t < cutoff) frames.shift();
      return q;
    },
    usableSeconds() {
      return frames.length > 1 ? frames[frames.length - 1].t - frames[0].t : 0;
    },
    analyze() {
      const span = this.usableSeconds();
      if (span < firstWindowS) {
        return { state: 'collecting', progress: span / firstWindowS, usableSeconds: span, reason: lastIssue, accepted: false, bpm: null };
      }
      const end = frames[frames.length - 1].t;
      const windowFrames = frames.filter((f) => f.t >= end - rollingWindowS);
      const result = analyzeWindow(windowFrames, mode, fs);
      if (result.accepted) {
        everAccepted = true;
        for (const t of result.peaks) {
          if (t > lastCountedPeak + 0.2) { pulses++; lastCountedPeak = t; }
        }
      }
      return { ...result, state: result.accepted ? 'accepted' : 'rejected', progress: 1, usableSeconds: span, everAccepted };
    },
    reset() {
      frames = []; prev = null; lastIssue = null; restarts = 0; pulses = 0; lastCountedPeak = -Infinity; everAccepted = false;
    },
  };
}
