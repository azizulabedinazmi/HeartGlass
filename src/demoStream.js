// A controlled video stream for trying the monitor without a camera.
// It paints a synthetic fingertip or face onto a canvas and exposes it through
// captureStream(), so the samples go through the same frame callback, Canvas read
// and signal pipeline as a real camera.
import { ppgShape, SKIN_PULSE, mulberry32 } from './synthetic.js';

const W = 320;
const H = 240;

function paintBase(mode) {
  const base = new Float32Array(W * H * 3);
  const pulse = new Float32Array(W * H); // how strongly each pixel carries the pulse
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const nx = x / W;
      const ny = y / H;
      let r, g, b, k = 0;
      if (mode === 'face') {
        r = 28; g = 34; b = 52; // backdrop
        const fx = (nx - 0.5) / 0.3;
        const fy = (ny - 0.45) / 0.42;
        if (fx * fx + fy * fy < 1) {
          const shade = 1 - 0.18 * (fx * fx + fy * fy);
          r = 172 * shade; g = 124 * shade; b = 104 * shade; k = 1;
          const eye = (cx) => ((nx - cx) / 0.045) ** 2 + ((ny - 0.37) / 0.03) ** 2 < 1;
          if (eye(0.38) || eye(0.62)) { r = 40; g = 30; b = 30; k = 0; }
          if (Math.abs(nx - 0.5) < 0.08 && Math.abs(ny - 0.7) < 0.012) { r = 120; g = 50; b = 50; k = 0; }
          if (ny < 0.1) { r = 50; g = 36; b = 28; k = 0; } // hairline
        }
      } else {
        const d = Math.hypot(nx - 0.5, (ny - 0.5) * 0.75);
        const glow = Math.max(0.25, 1 - d * 1.4);
        r = 205 * glow; g = 46 * glow; b = 22 * glow; k = 1;
      }
      base[i * 3] = r; base[i * 3 + 1] = g; base[i * 3 + 2] = b;
      pulse[i] = k;
    }
  }
  return { base, pulse };
}

export function createDemoStream({ mode = 'fingertip', getBpm = () => 72, fps = 30, clock = () => performance.now(), live = true } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(W, H);
  const { base, pulse } = paintBase(mode);
  const rand = mulberry32(7);
  let phase = 0;
  let last = clock();
  let motionUntil = 0;

  const draw = () => {
    const now = clock();
    const dt = Math.min(0.2, (now - last) / 1000);
    last = now;
    // Slow natural drift of +/-2% around the chosen rate.
    const rate = getBpm() * (1 + 0.02 * Math.sin(now / 4000));
    phase = (phase + (dt * rate) / 60) % 1;
    const p = ppgShape(phase);
    const shake = now < motionUntil ? 1 + 0.25 * Math.sin(now / 40) : 1;
    const amp = mode === 'face' ? 0.018 : 0.025;
    const fr = mode === 'face' ? 1 + amp * SKIN_PULSE.r * p : 1 - amp * p;
    const fg = mode === 'face' ? 1 + amp * SKIN_PULSE.g * p : 1 - amp * 1.3 * p;
    const fb = mode === 'face' ? 1 + amp * SKIN_PULSE.b * p : 1 - amp * p;
    const d = img.data;
    for (let i = 0, j = 0; i < W * H; i++, j += 4) {
      const k = pulse[i];
      const n = (rand() - 0.5) * 6;
      d[j] = base[i * 3] * (k ? fr : 1) * shake + n;
      d[j + 1] = base[i * 3 + 1] * (k ? fg : 1) * shake + n;
      d[j + 2] = base[i * 3 + 2] * (k ? fb : 1) * shake + n;
      d[j + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  };

  draw();
  const timer = live ? setInterval(draw, 1000 / fps) : null;
  const stream = live ? canvas.captureStream(fps) : null;

  return {
    stream,
    canvas,
    shake(ms = 1200) { motionUntil = clock() + ms; },
    // Render one frame immediately (used to test the pixel path with a controlled clock).
    frame: draw,
    stop() {
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    },
  };
}
