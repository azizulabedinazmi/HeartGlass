import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  relativeChange, summarizePixels, resample, checkTiming, spectralEstimate, findPeaks,
  intervalEstimate, analyzeWindow, createEstimator,
} from '../src/signal.js';
import { generateFrames, mulberry32, ppgShape } from '../src/synthetic.js';

const near = (actual, expected, tol, msg) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg ?? ''} expected ${expected}±${tol}, got ${actual}`);

function runEstimator(frames, mode) {
  const est = createEstimator({ mode });
  let last = null;
  let nextAnalysis = frames[0].t + 1;
  for (const f of frames) {
    est.push(f);
    if (f.t >= nextAnalysis) { last = est.analyze(); nextAnalysis += 1; }
  }
  return { est, last: est.analyze(), lastTick: last };
}

test('relativeChange measures fractional change and guards a near-zero baseline', () => {
  assert.deepEqual(relativeChange([101, 99], [100, 100]).map((v) => +v.toFixed(6)), [0.01, -0.01]);
  assert.equal(relativeChange([10], [0])[0], 1); // 10 / max(5, 0) - 1
});

test('summarizePixels averages RGB and counts near-black and near-white pixels', () => {
  const px = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 100, 50, 20, 255, 60, 30, 10, 255]);
  const s = summarizePixels(px, 2);
  near(s.r, (0 + 255 + 100 + 60) / 4, 1e-9);
  assert.equal(s.dark, 0.25);
  assert.equal(s.bright, 0.25);
});

test('resample keeps real timing and interpolates onto an even grid', () => {
  const r = resample([0, 0.1, 0.35, 0.4], [0, 1, 3.5, 4], 10);
  assert.deepEqual(r.times.map((t) => +t.toFixed(3)), [0, 0.1, 0.2, 0.3, 0.4]);
  assert.deepEqual(r.values.map((v) => +v.toFixed(3)), [0, 1, 2, 3, 4]);
});

test('timing checks flag missing frames and a low frame rate before interpolation', () => {
  const gap = [0, 0.033, 0.066, 0.5, 0.533];
  assert.match(checkTiming(gap).reason, /missing frames/);
  const slow = Array.from({ length: 30 }, (_, i) => i * 0.2);
  assert.equal(checkTiming(slow).ok, false);
  const good = Array.from({ length: 300 }, (_, i) => i / 30);
  assert.equal(checkTiming(good).ok, true);
});

test('worked example: 1.25 Hz gives 75 BPM by spectrum and by 0.8 s peak intervals', () => {
  const fs = 30;
  const x = Array.from({ length: fs * 16 }, (_, i) => Math.sin(2 * Math.PI * 1.25 * (i / fs)));
  near(spectralEstimate(x, fs).bpm, 75, 0.5);
  const { peaks } = findPeaks(x, fs);
  const iv = intervalEstimate(peaks, fs);
  near(iv.bpm, 75, 1);
  near(iv.intervals[0], 0.8, 0.04);
});

test('peaks too close to a stronger peak are rejected', () => {
  const fs = 30;
  // A main beat every 1 s, each followed 0.2 s later by a smaller echo.
  const bump = (t, c, w) => Math.exp(-((t - c) ** 2) / (2 * w * w));
  const x = Array.from({ length: fs * 8 }, (_, i) => {
    const t = i / fs;
    let v = 0;
    for (let k = 0; k < 9; k++) v += bump(t, k + 0.3, 0.05) + 0.6 * bump(t, k + 0.5, 0.04);
    return v;
  });
  const { peaks, rejected } = findPeaks(x, fs, { minDistanceS: 0.5 });
  assert.ok(rejected.some((p) => p.reason === 'too close to a stronger peak'));
  near(intervalEstimate(peaks, fs).bpm, 60, 3);
});

test('fingertip mode recovers 76 BPM', () => {
  const r = analyzeWindow(generateFrames({ bpm: 76, seconds: 20 }), 'fingertip');
  assert.equal(r.accepted, true, r.reason);
  near(r.bpm, 76, 2);
});

test('face camera mode recovers 81 BPM with all three regions agreeing', () => {
  const r = analyzeWindow(generateFrames({ mode: 'face', bpm: 81, seconds: 20, seed: 3 }), 'face');
  assert.equal(r.accepted, true, r.reason);
  near(r.bpm, 81, 2);
  assert.equal(r.selected.split(' + ').length, 3);
});

test('rates near both ends of the 42-210 BPM range are recovered', () => {
  for (const bpm of [48, 180]) {
    const r = analyzeWindow(generateFrames({ bpm, seconds: 20, seed: bpm }), 'fingertip');
    assert.equal(r.accepted, true, `${bpm}: ${r.reason}`);
    near(r.bpm, bpm, 3, `${bpm} BPM`);
  }
});

test('uneven frame timing still gives the right rate', () => {
  const r = analyzeWindow(generateFrames({ bpm: 76, seconds: 20, jitter: 0.35, seed: 9 }), 'fingertip');
  assert.equal(r.accepted, true, r.reason);
  near(r.bpm, 76, 2);
});

test('a low-amplitude pulse (0.3%) is still detected', () => {
  const r = analyzeWindow(generateFrames({ bpm: 70, amplitude: 0.003, noise: 0.0003, seconds: 20, seed: 5 }), 'fingertip');
  assert.equal(r.accepted, true, r.reason);
  near(r.bpm, 70, 2);
});

test('moderate noise on top of the pulse is tolerated', () => {
  const r = analyzeWindow(generateFrames({ bpm: 92, amplitude: 0.02, noise: 0.006, seconds: 20, seed: 11 }), 'fingertip');
  assert.equal(r.accepted, true, r.reason);
  near(r.bpm, 92, 3);
});

test('noise alone is rejected instead of producing a BPM', () => {
  const r = analyzeWindow(generateFrames({ amplitude: 0, noise: 0.01, seconds: 20, seed: 21 }), 'fingertip');
  assert.equal(r.accepted, false);
  assert.equal(r.bpm, null);
});

test('repeated motion keeps restarting collection, so no BPM is shown', () => {
  const steps = [];
  for (let t = 4; t < 40; t += 5) steps.push({ at: t, factor: t % 10 < 5 ? 1.15 : 1 / 1.15 });
  const { last, est } = runEstimator(generateFrames({ bpm: 76, seconds: 40, steps }), 'fingertip');
  assert.equal(last.state, 'collecting');
  assert.match(est.lastIssue, /brightness change|motion/);
  assert.ok(est.restarts >= 5);
});

test('a camera exposure step restarts collection, then a reading resumes', () => {
  const frames = generateFrames({ bpm: 76, seconds: 40, steps: [{ at: 10, factor: 0.8 }] });
  const est = createEstimator({ mode: 'fingertip' });
  let sawReset = false;
  for (const f of frames) {
    const before = est.usableSeconds();
    est.push(f);
    if (before > 9 && est.usableSeconds() < 1) sawReset = true;
  }
  assert.ok(sawReset, 'collection restarted at the step');
  const r = est.analyze();
  assert.equal(r.state, 'accepted', r.reason);
  near(r.bpm, 76, 2);
});

test('clipped frames are rejected with a clipping reason', () => {
  const { last, est } = runEstimator(generateFrames({ bpm: 76, seconds: 30, clipFrom: 5 }), 'fingertip');
  assert.equal(last.state, 'collecting');
  assert.match(est.lastIssue, /clipping/);
});

test('fingertip mode reports missing contact when red does not dominate', () => {
  // Lens uncovered, pointing at a grey wall: no red-dominant light from the fingertip.
  const frames = Array.from({ length: 30 }, (_, i) => ({ t: i / 30, sources: [{ r: 120, g: 118, b: 115, dark: 0, bright: 0 }] }));
  const est = createEstimator({ mode: 'fingertip' });
  frames.forEach((f) => est.push(f));
  assert.match(est.lastIssue, /contact/);
});

test('POS suppresses brightness changes shared across color channels', () => {
  const r = analyzeWindow(generateFrames({ mode: 'face', bpm: 81, illumination: 0.03, seconds: 20, seed: 4 }), 'face');
  assert.equal(r.accepted, true, r.reason);
  near(r.bpm, 81, 2);
});

test('face regions that disagree withhold the reading', () => {
  const r = analyzeWindow(generateFrames({ mode: 'face', regionBpms: [60, 90, 130], seconds: 20, seed: 8 }), 'face');
  assert.equal(r.accepted, false);
  assert.match(r.reason, /disagree/);
});

test('first estimate needs 15 s of usable signal, then the window rolls at 20 s', () => {
  const frames = generateFrames({ bpm: 76, seconds: 30 });
  const est = createEstimator({ mode: 'fingertip' });
  let firstAccepted = null;
  for (const f of frames) {
    est.push(f);
    const r = est.analyze();
    if (r.state === 'accepted' && firstAccepted === null) firstAccepted = f.t;
    if (f.t > 25) {
      near(r.filtered.times.at(-1) - r.filtered.times[0], 20, 0.1);
      break;
    }
  }
  assert.ok(firstAccepted >= 15 && firstAccepted < 15.2, `first accepted at ${firstAccepted}`);
  assert.ok(est.pulses > 15);
});

// A flash-lit fingertip: most pixels have red pinned at 255, the pulse rides on green.
function flashFingertipFrames({ bpm = 74, seconds = 22, fps = 30, size = 16, seed = 2 } = {}) {
  const rand = mulberry32(seed);
  const frames = [];
  for (let k = 0; k < seconds * fps; k++) {
    const t = k / fps;
    const p = ppgShape(((t * bpm) / 60) % 1);
    const px = new Uint8ClampedArray(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      const edge = i % size < 3; // a few unsaturated pixels near the patch edge
      px[i * 4] = edge ? 225 * (1 - 0.01 * p) + rand() * 3 : 255;
      px[i * 4 + 1] = 58 * (1 - 0.03 * p) + (rand() - 0.5) * 4;
      px[i * 4 + 2] = 20 + (rand() - 0.5) * 4;
      px[i * 4 + 3] = 255;
    }
    frames.push({ t, sources: [summarizePixels(px, size)] });
  }
  return frames;
}

test('flash-lit fingertip with a saturated red channel still gives a reading from green', () => {
  const frames = flashFingertipFrames({ bpm: 74 });
  assert.ok(frames[0].sources[0].satR > 0.7, 'red is mostly saturated');
  const est = createEstimator({ mode: 'fingertip' });
  frames.forEach((f) => est.push(f));
  assert.equal(est.lastIssue, null, `no frame rejected, got: ${est.lastIssue}`);
  const r = est.analyze();
  assert.equal(r.state, 'accepted', r.reason);
  assert.equal(r.selected, 'green');
  near(r.bpm, 74, 2);
});

test('a fully white or black patch is still rejected as clipping', () => {
  const white = new Uint8ClampedArray(16 * 16 * 4).fill(255);
  const black = new Uint8ClampedArray(16 * 16 * 4).fill(0);
  for (let i = 3; i < black.length; i += 4) black[i] = 255;
  for (const px of [white, black]) {
    const est = createEstimator({ mode: 'fingertip' });
    est.push({ t: 0, sources: [summarizePixels(px, 16)] });
    assert.match(est.lastIssue, /clipping|low light/);
  }
});

test('contact check tolerates bright green when red is clipped, but not white light', () => {
  const patch = (R, G, B) => {
    const px = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < px.length; i += 4) { px[i] = R; px[i + 1] = G; px[i + 2] = B; px[i + 3] = 255; }
    return summarizePixels(px, 16);
  };
  const issue = (s) => { const e = createEstimator({ mode: 'fingertip' }); e.push({ t: 0, sources: [s] }); return e.lastIssue; };
  assert.equal(issue(patch(255, 200, 60)), null, 'clipped red with bright green is a finger');
  assert.match(issue(patch(255, 240, 235)), /contact|clipping/, 'near-white is not a finger');
  assert.match(issue(patch(200, 170, 60)), /contact/, 'unclipped red needs the full margin');
});
