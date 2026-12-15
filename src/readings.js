// How long the last accepted reading stays on screen (dimmed, labelled "held") while the
// estimator re-collects after a rejected window or a restart.
export const HOLD_S = 20;

// The number to show when a run ends: the median of its accepted readings.
export function finalReading(bpms) {
  if (!bpms.length) return null;
  const v = bpms.map((b) => b.bpm).sort((a, b) => a - b);
  const mid = v.length >> 1;
  return { bpm: Math.round(v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2), count: v.length };
}

// What the big number shows. `bpm` in the UI state stays live-only, so the beep and the
// beating glow never run on a stale value.
export function displayReading({ accepted, bpm, lastGood, elapsed }) {
  if (accepted) return { bpm, kind: 'live' };
  if (lastGood && elapsed - lastGood.at <= HOLD_S) return { bpm: lastGood.bpm, kind: 'held', ageS: Math.round(elapsed - lastGood.at) };
  return null;
}
