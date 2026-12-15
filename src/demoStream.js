// A controlled video stream for trying the monitor without a camera.
// It paints a synthetic flash-lit fingertip onto a canvas and exposes it through
// captureStream(), so the samples go through the same frame callback, Canvas read
// and signal pipeline as a real camera.
import { ppgShape, mulberry32 } from './synthetic.js';

const W = 320;
const H = 240;

function paintBase() {
  const base = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const nx = x / W;
      const ny = y / H;
      const d = Math.hypot(nx - 0.5, (ny - 0.5) * 0.75);
      const glow = Math.max(0.25, 1 - d * 1.4);
      base[i * 3] = 205 * glow; base[i * 3 + 1] = 46 * glow; base[i * 3 + 2] = 22 * glow;
    }
  }
  return base;
}

export function createDemoStream({ getBpm = () => 72, fps = 30, clock = () => performance.now(), live = true } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(W, H);
  const base = paintBase();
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
    const amp = 0.025;
    const fr = 1 - amp * p;
    const fg = 1 - amp * 1.3 * p;
    const fb = 1 - amp * p;
    const d = img.data;
    for (let i = 0, j = 0; i < W * H; i++, j += 4) {
      const n = (rand() - 0.5) * 6;
      d[j] = base[i * 3] * fr * shake + n;
      d[j + 1] = base[i * 3 + 1] * fg * shake + n;
      d[j + 2] = base[i * 3 + 2] * fb * shake + n;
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
