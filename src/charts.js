// Canvas rendering for the pulse waveform and the raw RGB strips.

export const TRACE = '#ff3b5c';
const GRID = 'rgba(243, 233, 226, 0.05)';
const GRID_STRONG = 'rgba(243, 233, 226, 0.1)';
const LABEL = 'rgba(243, 233, 226, 0.4)';
const FONT = '10px "Martian Mono", Consolas, monospace';

function fit(canvas) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function grid(ctx, w, h, cols, rows) {
  ctx.lineWidth = 1;
  for (let i = 0; i <= cols; i++) {
    ctx.strokeStyle = i % 2 ? GRID : GRID_STRONG;
    const x = Math.round((i / cols) * w) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
  }
  for (let i = 0; i <= rows; i++) {
    ctx.strokeStyle = GRID;
    const y = Math.round((i / rows) * h) + 0.5;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }
}

function scaleOf(values) {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!Number.isFinite(lo)) return { lo: 0, hi: 1 };
  const pad = Math.max((hi - lo) * 0.12, 1e-6);
  return { lo: lo - pad, hi: hi + pad };
}

// points: [{ t, v }], peaks: [t]; the right edge is `now`.
export function drawWaveform(canvas, { points, peaks = [], now, windowS = 8, message }) {
  const { ctx, w, h } = fit(canvas);
  const plotH = h - 16;
  grid(ctx, w, plotH, windowS, 6);
  ctx.fillStyle = LABEL;
  ctx.font = FONT;
  for (let s = 0; s <= windowS; s += 2) {
    const x = w - (s / windowS) * w;
    const text = s === 0 ? 'now' : `-${s}s`;
    ctx.textAlign = s === 0 ? 'right' : s === windowS ? 'left' : 'center';
    ctx.fillText(text, x + (s === 0 ? -2 : s === windowS ? 2 : 0), h - 4);
  }
  const visible = points.filter((p) => p.t >= now - windowS);
  if (visible.length < 2) {
    if (message) {
      ctx.textAlign = 'center';
      ctx.fillStyle = LABEL;
      ctx.font = FONT;
      ctx.fillText(message, w / 2, plotH / 2);
    }
    return;
  }
  const { lo, hi } = scaleOf(visible.map((p) => p.v));
  const X = (t) => w - ((now - t) / windowS) * w;
  const Y = (v) => plotH - ((v - lo) / (hi - lo)) * plotH;
  const fill = ctx.createLinearGradient(0, 0, 0, plotH);
  fill.addColorStop(0, 'rgba(255, 59, 92, 0.28)');
  fill.addColorStop(1, 'rgba(255, 59, 92, 0)');
  ctx.beginPath();
  visible.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.v)) : ctx.moveTo(X(p.t), Y(p.v))));
  ctx.lineTo(X(visible[visible.length - 1].t), plotH);
  ctx.lineTo(X(visible[0].t), plotH);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.save();
  ctx.strokeStyle = TRACE;
  ctx.lineWidth = 2.2;
  ctx.shadowColor = TRACE;
  ctx.shadowBlur = 14;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  visible.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.v)) : ctx.moveTo(X(p.t), Y(p.v))));
  ctx.stroke();
  ctx.restore();
  // Sweep head
  const lastP = visible[visible.length - 1];
  ctx.fillStyle = '#fff';
  ctx.shadowColor = TRACE;
  ctx.shadowBlur = 16;
  ctx.beginPath(); ctx.arc(X(lastP.t), Y(lastP.v), 3.5, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0;
  // Detected beats from the last accepted window
  ctx.fillStyle = '#f3e9e2';
  ctx.strokeStyle = 'rgba(243, 233, 226, 0.18)';
  ctx.setLineDash([2, 4]);
  for (const t of peaks) {
    if (t < now - windowS) continue;
    const x = Math.round(X(t)) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, 10); ctx.lineTo(x, plotH); ctx.stroke();
    ctx.beginPath(); ctx.arc(x, 6, 3, 0, Math.PI * 2); ctx.fill();
  }
  ctx.setLineDash([]);
}

export function drawStrip(canvas, { values, color }) {
  const { ctx, w, h } = fit(canvas);
  grid(ctx, w, h, 8, 2);
  if (values.length < 2) return null;
  const { lo, hi } = scaleOf(values);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.shadowColor = color;
  ctx.shadowBlur = 6;
  ctx.beginPath();
  values.forEach((v, i) => {
    const x = (i / (values.length - 1)) * w;
    const y = h - ((v - lo) / (hi - lo)) * h;
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  });
  ctx.stroke();
  ctx.restore();
  return { lo, hi };
}
