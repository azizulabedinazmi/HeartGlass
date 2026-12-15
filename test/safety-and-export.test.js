import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createTorchGuard, TORCH_LIMIT_MS } from '../src/torchSafety.js';
import { createDiagnostics, createSummaryLog, toCSV, DIAG_COLUMNS } from '../src/diagnostics.js';
import { generateFrames } from '../src/synthetic.js';

const fakeClock = () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  return () => mock.timers.reset();
};

test('torch is cut off after 25 s and can be restarted immediately', () => {
  const done = fakeClock();
  try {
    const cuts = [];
    const guard = createTorchGuard({ onCutoff: (r) => cuts.push(r) });
    guard.start();
    mock.timers.tick(TORCH_LIMIT_MS - 1);
    assert.equal(guard.active, true);
    assert.ok(guard.remainingMs() <= 1);
    mock.timers.tick(1);
    assert.equal(guard.active, false);
    assert.deepEqual(cuts, ['time limit']);
    guard.start();
    assert.equal(guard.active, true);
    assert.equal(guard.remainingMs(), TORCH_LIMIT_MS);
    mock.timers.tick(TORCH_LIMIT_MS);
    assert.deepEqual(cuts, ['time limit', 'time limit']);
  } finally { done(); }
});

test('"Too warm? Stop now" cuts the torch at once and cancels the timer', () => {
  const done = fakeClock();
  try {
    const cuts = [];
    const guard = createTorchGuard({ onCutoff: (r) => cuts.push(r) });
    guard.start();
    mock.timers.tick(5000);
    guard.tooWarm();
    assert.equal(guard.active, false);
    mock.timers.tick(TORCH_LIMIT_MS);
    assert.deepEqual(cuts, ['too warm']);
  } finally { done(); }
});

test('starting the torch in one tab stops it in another', async () => {
  const a = new BroadcastChannel('ihrm-torch-test');
  const b = new BroadcastChannel('ihrm-torch-test');
  const cuts = [];
  const tabA = createTorchGuard({ channel: a, tabId: 'A', onCutoff: (r) => cuts.push(`A:${r}`) });
  const tabB = createTorchGuard({ channel: b, tabId: 'B', onCutoff: (r) => cuts.push(`B:${r}`) });
  tabA.start();
  await new Promise((r) => setTimeout(r, 30));
  tabB.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(tabA.active, false);
  assert.equal(tabB.active, true);
  assert.deepEqual(cuts, ['A:another tab started the flashlight']);
  tabA.dispose(); tabB.dispose(); a.close(); b.close();
});

test('diagnostic CSV has a kind column, media_time_s, filtered values and escaping', () => {
  const diag = createDiagnostics();
  for (const f of generateFrames({ bpm: 76, seconds: 12 })) {
    diag.frame({ media_time_s: f.t, status: 'ok', ...f.sources[0] });
  }
  diag.window({ media_time_s: 12, status: 'rejected', detail: 'low SNR, "red"' });
  diag.peak({ media_time_s: 3.1, status: 'rejected', detail: 'low prominence' });
  diag.camera({ media_time_s: 0, detail: 'exposureMode=continuous' });
  const csv = diag.toCSV('fingertip');
  const [header, ...lines] = csv.trim().split('\n');
  assert.equal(header, DIAG_COLUMNS.join(','));
  assert.ok(header.startsWith('kind,media_time_s'));
  const kinds = new Set(lines.map((l) => l.split(',')[0]));
  assert.deepEqual([...kinds].sort(), ['camera', 'frame', 'peak', 'window']);
  assert.ok(csv.includes('"low SNR, ""red"""'));
  const filteredCol = DIAG_COLUMNS.indexOf('filtered');
  const filled = lines.filter((l) => l.startsWith('frame,') && l.split(',')[filteredCol] !== '');
  assert.ok(filled.length > 300, `filtered values on ${filled.length} frames`);
});

test('diagnostic capture stops at the frame limit until reset', () => {
  const diag = createDiagnostics({ maxFrames: 100 });
  for (let i = 0; i < 150; i++) diag.frame({ media_time_s: i / 30, status: 'ok', r: 1, g: 1, b: 1 });
  assert.equal(diag.frameCount, 100);
  assert.equal(diag.truncated, true);
  diag.reset();
  assert.equal(diag.frame({ media_time_s: 0, status: 'ok' }), true);
});

test('summary log writes about once a second and when a reading appears or drops', () => {
  const log = createSummaryLog();
  for (let i = 0; i <= 100; i++) {
    const t = i / 10;
    log.log(t, { bpm: t >= 5.05 && t < 8.05 ? 75 : null, state: 'x' });
  }
  const notes = log.rows.map((r) => r.note).filter(Boolean);
  assert.deepEqual(notes, ['reading accepted', 'reading dropped']);
  assert.ok(log.rows.length >= 10 && log.rows.length <= 13, `${log.rows.length} rows`);
  assert.ok(toCSV(['a'], [{ a: 1 }]).startsWith('a\n1'));
});

test('a held reading stays visible through a short dropout, then expires', async () => {
  const { displayReading, HOLD_S } = await import('../src/readings.js');
  const lastGood = { bpm: 74, at: 30 };
  assert.deepEqual(displayReading({ accepted: true, bpm: 75, lastGood, elapsed: 31 }), { bpm: 75, kind: 'live' });
  assert.deepEqual(displayReading({ accepted: false, bpm: null, lastGood, elapsed: 38 }), { bpm: 74, kind: 'held', ageS: 8 });
  assert.equal(displayReading({ accepted: false, bpm: null, lastGood, elapsed: 30 + HOLD_S + 1 }), null);
  assert.equal(displayReading({ accepted: false, bpm: null, lastGood: null, elapsed: 5 }), null);
});

test('the final reading is the median of accepted readings', async () => {
  const { finalReading } = await import('../src/readings.js');
  assert.equal(finalReading([]), null);
  assert.deepEqual(finalReading([{ bpm: 70 }, { bpm: 90 }, { bpm: 72 }]), { bpm: 72, count: 3 });
  assert.deepEqual(finalReading([{ bpm: 70 }, { bpm: 73 }]), { bpm: 72, count: 2 });
});
