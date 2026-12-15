// Synthetic optical pulse signals, used by the tests and by the in-browser demo stream.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rand) {
  const u = Math.max(1e-12, rand());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

// A pulse shape over one beat (phase 0..1): systolic peak plus a smaller dicrotic wave.
export function ppgShape(phase) {
  const g = (mu, s) => {
    let v = 0;
    for (const shift of [-1, 0, 1]) v += Math.exp(-((phase - mu + shift) ** 2) / (2 * s * s));
    return v;
  };
  return (g(0.2, 0.08) + 0.35 * g(0.48, 0.09)) / 1.05;
}

// Generate frames shaped like the live sampler output: { t, sources: [{ r, g, b, dark, bright }] }.
export function generateFrames({
  bpm = 76,
  seconds = 20,
  fps = 30,
  amplitude = 0.02,
  noise = 0.001,
  jitter = 0,
  seed = 1,
  steps = [],
  clipFrom = Infinity,
  startT = 0,
} = {}) {
  const rand = mulberry32(seed);
  const n = Math.round(seconds * fps);
  const frames = [];
  for (let k = 0; k < n; k++) {
    const t = startT + (k + (jitter ? (rand() - 0.5) * 2 * jitter : 0)) / fps;
    let scale = 1;
    for (const s of steps) if (t >= s.at) scale *= s.factor;
    const p = ppgShape(((t * bpm) / 60) % 1);
    const c = (base, k2) => base * scale * (1 - amplitude * k2 * p + noise * gaussian(rand));
    frames.push({ t, sources: [{ r: c(182, 1), g: c(38, 1.3), b: c(14, 1), dark: 0, bright: t >= clipFrom ? 0.6 : 0 }] });
  }
  if (jitter) frames.sort((a, b) => a.t - b.t);
  return frames;
}
