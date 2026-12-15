import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCameras, openCamera, describeCamera } from '../src/camera.js';

// A fake phone: main rear camera with flashlight, ultra-wide rear without, front camera.
function fakeDevices() {
  const cams = [
    { deviceId: 'rear-main', label: 'camera2 0, facing back', facing: 'environment', torch: true },
    { deviceId: 'rear-wide', label: 'camera2 2, facing back', facing: 'environment', torch: false },
    { deviceId: 'front', label: 'camera2 1, facing front', facing: 'user', torch: false },
  ];
  const log = { granted: false, opened: [], stopped: 0, constraints: [] };
  const track = (cam) => ({
    getCapabilities: () => ({ ...(cam.torch ? { torch: true } : {}), facingMode: [cam.facing] }),
    getSettings: () => ({ facingMode: cam.facing }),
    stop: () => { log.stopped++; },
    label: cam.label,
  });
  const stream = (cam) => { const t = track(cam); return { getVideoTracks: () => [t], getTracks: () => [t] }; };
  const mediaDevices = {
    async enumerateDevices() {
      return cams.map((c) => ({ kind: 'videoinput', deviceId: log.granted ? c.deviceId : '', label: log.granted ? c.label : '' }));
    },
    async getUserMedia({ video }) {
      log.constraints.push(video);
      log.granted = true;
      const id = video?.deviceId?.exact;
      const cam = id ? cams.find((c) => c.deviceId === id) : cams[0];
      if (!cam) throw Object.assign(new Error('gone'), { name: 'OverconstrainedError' });
      log.opened.push(cam.deviceId);
      return stream(cam);
    },
  };
  return { mediaDevices, log };
}

function withFakeBrowser(fake, fn) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: fake.mediaDevices }, configurable: true });
  globalThis.window = { isSecureContext: true };
  return fn().finally(() => {
    if (had) Object.defineProperty(globalThis, 'navigator', had); else delete globalThis.navigator;
    delete globalThis.window;
  });
}

test('findCameras asks permission once, then lists every camera with flashlight and facing', async () => {
  const fake = fakeDevices();
  await withFakeBrowser(fake, async () => {
    const cams = await findCameras();
    assert.deepEqual(cams.map((c) => [c.deviceId, c.facing, c.torch]), [
      ['rear-main', 'environment', true],
      ['rear-wide', 'environment', false],
      ['front', 'user', false],
    ]);
    assert.equal(fake.log.stopped, fake.log.opened.length, 'every probe stream is closed again');
    assert.ok(fake.log.constraints.every((v) => !('advanced' in (v === true ? {} : v))), 'the flashlight is never requested');
  });
});

test('openCamera uses the chosen camera, or facing mode when automatic', async () => {
  const fake = fakeDevices();
  await withFakeBrowser(fake, async () => {
    await openCamera('fingertip', 'rear-wide');
    assert.deepEqual(fake.log.constraints.at(-1).deviceId, { exact: 'rear-wide' });
    await openCamera('face');
    assert.deepEqual(fake.log.constraints.at(-1).facingMode, { ideal: 'user' });
    await assert.rejects(openCamera('fingertip', 'unplugged'), /no longer available/);
  });
});

test('describeCamera names direction and flashlight', () => {
  assert.equal(describeCamera({ label: 'Back', facing: 'environment', torch: true, probed: true }), 'Back · rear · flashlight');
  assert.equal(describeCamera({ label: 'Front', facing: 'user', torch: false, probed: true }), 'Front · front · no flashlight');
  assert.equal(describeCamera({ label: 'USB', facing: null, torch: false, probed: false }), 'USB · could not check');
});
