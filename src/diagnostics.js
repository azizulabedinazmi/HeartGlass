// Session summary CSV and the frame-level diagnostics CSV.
import { ANALYSIS_FS, MAX_FRAME_GAP_S, resample, fingertipPulse, facePulse } from './signal.js';

export const MAX_DIAG_FRAMES = 36_000;

export const DIAG_COLUMNS = [
  'kind', 'media_time_s', 'wall_time_ms', 'source', 'status', 'fps', 'frame_dt_s',
  'r', 'g', 'b', 'dark_frac', 'bright_frac', 'sat_r_frac', 'sat_g_frac', 'filtered',
  'bpm', 'spectral_bpm', 'interval_bpm', 'snr_db', 'modulation', 'prominence', 'detail',
];

export const SUMMARY_COLUMNS = [
  'elapsed_s', 'wall_clock', 'mode', 'state', 'bpm', 'selected', 'quality',
  'fps', 'torch', 'exposure', 'r', 'g', 'b', 'pulses', 'note',
];

const fmt = (v) => {
  if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(+v.toPrecision(7));
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCSV(columns, rows) {
  return [columns.join(','), ...rows.map((r) => columns.map((c) => fmt(r[c])).join(','))].join('\n') + '\n';
}

// Rebuild a filtered series for the exported frames: analyze overlapping blocks of
// contiguous good frames and map each block's centre back to the original timestamps.
export function reconstructFiltered(frames, mode, { blockS = 10, overlapS = 2.5, fs = ANALYSIS_FS } = {}) {
  const runs = [];
  let run = [];
  for (const f of frames) {
    const broken = f.status !== 'ok' || (run.length && f.media_time_s - run[run.length - 1].media_time_s > MAX_FRAME_GAP_S);
    if (broken && run.length) { runs.push(run); run = []; }
    if (f.status === 'ok') run.push(f);
  }
  if (run.length) runs.push(run);

  for (const r of runs) {
    const t0 = r[0].media_time_s;
    const tEnd = r[r.length - 1].media_time_s;
    if (tEnd - t0 < 3) continue;
    for (let start = t0; start < tEnd; start += blockS - 2 * overlapS) {
      const block = r.filter((f) => f.media_time_s >= start && f.media_time_s <= start + blockS);
      if (block.length < fs * 2) continue;
      const times = block.map((f) => f.media_time_s);
      const ev = (ch) => resample(times, block.map((f) => f[ch]), fs);
      const R = ev('r');
      const filtered = mode === 'face' ? facePulse(R.values, ev('g').values, ev('b').values, fs) : fingertipPulse(R.values, fs);
      const lo = start === t0 ? -Infinity : start + overlapS;
      const hi = start + blockS - overlapS;
      for (const f of block) {
        if (f.media_time_s < lo || (f.media_time_s > hi && start + blockS < tEnd)) continue;
        const k = Math.min(filtered.length - 1, Math.max(0, Math.round((f.media_time_s - R.times[0]) * fs)));
        f.filtered = filtered[k];
      }
    }
  }
  return frames;
}

export function createDiagnostics({ maxFrames = MAX_DIAG_FRAMES, wallClock = () => Date.now() } = {}) {
  let records = [];
  let frameCount = 0;
  let truncated = false;
  const add = (kind, rec) => records.push({ kind, wall_time_ms: wallClock(), ...rec });

  return {
    get frameCount() { return frameCount; },
    get truncated() { return truncated; },
    get size() { return records.length; },
    frame(rec) {
      if (frameCount >= maxFrames) {
        if (!truncated) add('event', { media_time_s: rec.media_time_s, detail: `diagnostic frame limit (${maxFrames}) reached` });
        truncated = true;
        return false;
      }
      frameCount++;
      add('frame', rec);
      return true;
    },
    window: (rec) => add('window', rec),
    source: (rec) => add('source', rec),
    peak: (rec) => add('peak', rec),
    camera: (rec) => add('camera', rec),
    event: (rec) => add('event', rec),
    // `from` limits the export to records added after a mark() (one run's slice).
    mark: () => records.length,
    toCSV(mode = 'fingertip', { from = 0 } = {}) {
      const slice = records.slice(from);
      reconstructFiltered(slice.filter((r) => r.kind === 'frame'), mode);
      return toCSV(DIAG_COLUMNS, slice);
    },
    reset() { records = []; frameCount = 0; truncated = false; },
  };
}

// Roughly one row per second, plus a row whenever an accepted reading appears or drops out.
export function createSummaryLog({ intervalS = 1 } = {}) {
  let rows = [];
  let lastT = -Infinity;
  let lastAccepted = null;
  return {
    get rows() { return rows; },
    log(elapsed, snapshot) {
      const accepted = snapshot.bpm !== null && snapshot.bpm !== undefined;
      const changed = lastAccepted !== null && accepted !== lastAccepted;
      if (elapsed - lastT < intervalS && !changed) return false;
      rows.push({
        elapsed_s: +elapsed.toFixed(2),
        wall_clock: new Date().toISOString(),
        ...snapshot,
        note: changed ? (accepted ? 'reading accepted' : 'reading dropped') : snapshot.note,
      });
      lastT = elapsed;
      lastAccepted = accepted;
      return true;
    },
    mark: () => rows.length,
    toCSV({ from = 0 } = {}) { return toCSV(SUMMARY_COLUMNS, rows.slice(from)); },
    reset() { rows = []; lastT = -Infinity; lastAccepted = null; },
  };
}

export function downloadText(filename, text, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
