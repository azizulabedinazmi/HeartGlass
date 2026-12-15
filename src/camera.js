// Camera access, flashlight requests, frame callbacks and Canvas pixel capture.
import { summarizePixels } from './signal.js';

export const SAMPLE_SIZE = 48;
export const FINGER_BOX = { name: 'center', x: 0.35, y: 0.35, w: 0.3, h: 0.3 };
export const FACE_BOXES = [
  { name: 'forehead', x: 0.4, y: 0.16, w: 0.2, h: 0.1 },
  { name: 'left cheek', x: 0.27, y: 0.47, w: 0.13, h: 0.12 },
  { name: 'right cheek', x: 0.6, y: 0.47, w: 0.13, h: 0.12 },
];

export class CameraError extends Error {}

function checkCameraSupport() {
  if (!window.isSecureContext) throw new CameraError('Camera access needs HTTPS (or localhost). Open the monitor over a secure address.');
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraError('This browser does not expose camera capture (getUserMedia).');
}

// Open the camera for a measurement. With `deviceId` that exact camera is used; otherwise the
// browser picks the rear camera for Fingertip and the front camera for Face.
export async function openCamera(mode, deviceId = null) {
  checkCameraSupport();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: mode === 'face' ? 'user' : 'environment' } }),
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 30, max: 30 },
      },
    });
    return describeStream(stream);
  } catch (err) {
    const name = err?.name ?? '';
    if (deviceId && (name === 'NotFoundError' || name === 'OverconstrainedError')) {
      throw new CameraError('The chosen camera is no longer available. Pick another camera or choose Automatic.');
    }
    if (name === 'NotAllowedError') throw new CameraError('Camera permission was denied. Allow camera access for this site and try again.');
    if (name === 'NotReadableError') throw new CameraError('The camera is busy. Close other apps or tabs using it.');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new CameraError('No suitable camera was found on this device.');
    throw new CameraError(`Camera failed to start: ${err?.message ?? err}`);
  }
}

// List the cameras with what each can do, before any measurement starts. Browsers hide camera
// names until camera permission is granted, so this asks for it once, then opens each camera
// briefly (flashlight never turned on) to read its capabilities.
export async function findCameras() {
  checkCameraSupport();
  const videoInputs = async () => (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  let devices = await videoInputs();
  if (!devices.length || devices.some((d) => !d.label || !d.deviceId)) {
    let grant;
    try {
      grant = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    } catch (err) {
      if (err?.name === 'NotAllowedError') throw new CameraError('Camera permission was denied. Allow camera access for this site and try again.');
      if (err?.name === 'NotFoundError') throw new CameraError('No camera was found on this device. Turn on the demo signal to try the app without one.');
      if (err?.name === 'NotReadableError') throw new CameraError('A camera is busy. Close other apps or tabs using it and try again.');
      throw new CameraError(`Could not list cameras: ${err?.message ?? err}`);
    }
    stopStream(grant);
    devices = await videoInputs();
  }
  const cameras = [];
  for (const [i, d] of devices.entries()) {
    cameras.push({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}`, ...(await probeCamera(d.deviceId)) });
  }
  return cameras;
}

// Open one camera at low resolution just long enough to read whether it has a flashlight
// and which way it faces.
export async function probeCamera(deviceId) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: deviceId }, width: { ideal: 320 } } });
    const track = stream.getVideoTracks()[0];
    const caps = track?.getCapabilities?.() ?? {};
    const facing = track?.getSettings?.().facingMode ?? caps.facingMode?.[0] ?? null;
    return { torch: Boolean(caps.torch), facing, exposureControl: Boolean(caps.exposureCompensation), probed: true };
  } catch (err) {
    return { torch: false, facing: null, exposureControl: false, probed: false, error: err?.name ?? String(err) };
  } finally {
    if (stream) stopStream(stream);
  }
}

// Short description of a camera for the picker.
export function describeCamera(cam) {
  const where = cam.facing === 'environment' ? 'rear' : cam.facing === 'user' ? 'front' : null;
  const flash = !cam.probed ? 'could not check' : cam.torch ? 'flashlight' : 'no flashlight';
  return [cam.label, where, flash].filter(Boolean).join(' · ');
}

export function describeStream(stream) {
  const track = stream.getVideoTracks()[0];
  const caps = track?.getCapabilities?.() ?? {};
  return { stream, track, caps, torchSupported: Boolean(caps.torch) };
}

export async function setTorch(track, on) {
  if (!track?.getCapabilities?.().torch) return false;
  try {
    await track.applyConstraints({ advanced: [{ torch: on }] });
    return true;
  } catch {
    return false;
  }
}

export function readSettings(track) {
  const s = track?.getSettings?.() ?? {};
  const pick = ['exposureMode', 'exposureTime', 'exposureCompensation', 'whiteBalanceMode', 'colorTemperature', 'iso', 'torch', 'frameRate', 'width', 'height'];
  return Object.fromEntries(pick.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));
}

export function describeExposure(settings) {
  if (!settings || !Object.keys(settings).length) return '---';
  const exp = settings.exposureMode ?? 'n/a';
  const wb = settings.whiteBalanceMode ?? (settings.colorTemperature ? `${settings.colorTemperature}K` : 'n/a');
  return `${exp} / ${wb}`;
}

// With the flash on, a fingertip easily saturates the red channel. Where the camera allows it,
// lower exposure compensation partway toward its minimum (at most 1.5 EV) and report the result.
export async function tameExposure(track) {
  const range = track?.getCapabilities?.().exposureCompensation;
  if (!range || !(range.min < 0)) return { applied: null };
  const step = range.step || 0.1;
  const target = Math.max(range.min, -1.5, Math.round(range.min / 2 / step) * step);
  try {
    await track.applyConstraints({ advanced: [{ exposureCompensation: target }] });
    return { applied: target, settings: readSettings(track) };
  } catch (err) {
    return { applied: null, error: err?.message ?? String(err) };
  }
}

// Ask for a one-time exposure and white-balance adjustment where the track supports it,
// then report what the browser says it actually applied.
export async function requestSingleShot(track) {
  const caps = track?.getCapabilities?.() ?? {};
  const advanced = {};
  if (caps.exposureMode?.includes('single-shot')) advanced.exposureMode = 'single-shot';
  if (caps.whiteBalanceMode?.includes('single-shot')) advanced.whiteBalanceMode = 'single-shot';
  if (!Object.keys(advanced).length) return { requested: null, settings: readSettings(track) };
  try {
    await track.applyConstraints({ advanced: [advanced] });
  } catch (err) {
    return { requested: advanced, error: err?.message ?? String(err), settings: readSettings(track) };
  }
  return { requested: advanced, settings: readSettings(track) };
}

// Sample every presented video frame. Uses the media timestamp from
// requestVideoFrameCallback when it advances, otherwise the performance clock.
export function startSampling(video, mode, onSample) {
  const size = SAMPLE_SIZE;
  const regions = mode === 'face' ? FACE_BOXES : [FINGER_BOX];
  const canvas = document.createElement('canvas');
  canvas.width = size * regions.length;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });

  const drawRegion = (box, index) => {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    context.drawImage(video, box.x * vw, box.y * vh, box.w * vw, box.h * vh, index * size, 0, size, size);
  };

  const hasRvfc = typeof video.requestVideoFrameCallback === 'function';
  let stopped = false;
  let handle = null;
  let clock = hasRvfc ? 'media' : 'performance';
  let lastT = -Infinity;
  let lastVideoTime = -1;

  const sample = (now, meta) => {
    if (stopped) return;
    schedule();
    if (!video.videoWidth) return;
    if (!hasRvfc) {
      if (video.currentTime === lastVideoTime) return; // no new frame yet
      lastVideoTime = video.currentTime;
    }
    let t = clock === 'media' ? meta?.mediaTime : now / 1000;
    if (clock === 'media' && !(t > lastT)) {
      clock = 'performance';
      t = now / 1000;
    }
    if (!(t > lastT)) return;
    lastT = t;

    let sources;
    if (mode === 'fingertip') {
      const contact = regions[0];
      drawRegion(contact, 0);
      const data = summarizePixels(context.getImageData(0, 0, size, size).data, size);
      sources = [data];
    } else {
      regions.forEach(drawRegion);
      sources = regions.map((_, i) => summarizePixels(context.getImageData(i * size, 0, size, size).data, size));
    }
    onSample({ t, sources, clock });
  };

  const schedule = () => {
    handle = hasRvfc ? video.requestVideoFrameCallback(sample) : requestAnimationFrame((now) => sample(now));
  };
  schedule();

  return {
    get clock() { return clock; },
    stop() {
      stopped = true;
      if (handle === null) return;
      if (hasRvfc) video.cancelVideoFrameCallback?.(handle);
      else cancelAnimationFrame(handle);
    },
  };
}

export function stopStream(stream) {
  stream?.getTracks().forEach((t) => t.stop());
}
