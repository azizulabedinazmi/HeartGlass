// Measurement sessions, rolling analysis, shutdown and export controls.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createEstimator, createLiveFilter, FIRST_WINDOW_S, mean } from './signal.js';
import {
  openCamera, findCameras, describeStream, setTorch, startSampling, stopStream,
  readSettings, describeExposure, requestSingleShot, tameExposure, CameraError,
} from './camera.js';
import { finalReading, displayReading } from './readings.js';
import { createDemoStream } from './demoStream.js';
import { createTorchGuard, openTorchChannel, TORCH_LIMIT_MS } from './torchSafety.js';
import { createDiagnostics, createSummaryLog, downloadText, stamp } from './diagnostics.js';
import { collectDeviceInfo } from './deviceInfo.js';
import { buildPayload, uploadSession, beaconSession, deleteSaved, savedSessions, CONSENT_VERSION } from './upload.js';

const CONSENT_KEY = 'heartglass-consent';
const readConsent = () => { try { return localStorage.getItem(CONSENT_KEY) === CONSENT_VERSION; } catch { return false; } };

const VIEW_S = 8.5;
const STALL_MS = 2000;
const CAMERA_KEY = 'heartglass-camera';


const idle = {
  running: false,
  starting: false,
  phase: 'standby', // standby | collecting | locked | withheld | stopped | error
  bpm: null,
  display: null, // { bpm, kind: 'live' | 'held' | 'final', ageS?, count? }
  selected: null,
  message: 'Awaiting measurement',
  detail: '',
  progress: 0,
  fps: null,
  torch: 'off', // off | on | unavailable | n/a
  torchLeftS: null,
  exposure: '---',
  elapsedS: 0,
  pulses: 0,
  rgb: null,
  source: null, // 'camera' | 'demo'
  error: null,
  hasSummary: false,
  hasDiagnostics: false,
  upload: { state: 'idle' }, // idle | uploading | saved | failed | local
};

function sessionPayload(r, reason) {
  const bpmValues = r.bpms.map((b) => b.bpm).sort((a, b) => a - b);
  return buildPayload({
    session: {
      mode: r.mode,
      source: r.demo ? 'demo stream' : 'camera',
      startedAt: r.startedWall,
      endedAt: new Date().toISOString(),
      durationS: +((performance.now() - r.startedAt) / 1000).toFixed(1),
      endReason: reason,
      torch: r.torchState ?? null,
      sampleClock: r.sampler?.clock ?? null,
      pulses: r.estimator.pulses,
      restarts: r.estimator.restarts,
      acceptedReadings: r.bpms.length,
      lastBpm: r.bpms.at(-1)?.bpm ?? null,
      medianBpm: bpmValues.length ? bpmValues[bpmValues.length >> 1] : null,
      readings: r.bpms.slice(-600),
      demoBpm: r.demo ? r.demoTarget?.() ?? null : null,
    },
    device: r.device ?? null,
    summaryCsv: r.summaryCsv(),
    diagnosticsCsv: r.diagCsv(),
  });
}

export function useMonitor() {
  const videoRef = useRef(null);
  const [mode, setMode] = useState('fingertip');
  // '' = automatic (rear camera for Fingertip, front camera for Face).
  const [cameraId, setCameraIdState] = useState(() => localStorage.getItem(CAMERA_KEY) ?? '');
  const [cameras, setCameras] = useState([]);
  const [cameraScan, setCameraScan] = useState({ state: 'idle' }); // idle | scanning | done | error
  // Live preview while choosing a camera: no flashlight, no measurement.
  const [preview, setPreview] = useState({ on: false, loading: false });
  const previewRef = useRef(null); // { cam, key }
  const previewSeq = useRef(0);
  const setCameraId = useCallback((id) => {
    setCameraIdState(id);
    if (id) localStorage.setItem(CAMERA_KEY, id); else localStorage.removeItem(CAMERA_KEY);
  }, []);
  const [demo, setDemo] = useState(false);
  const [demoBpm, setDemoBpm] = useState(72);
  const [consent, setConsentState] = useState(readConsent);
  const [saved, setSaved] = useState(savedSessions);
  const [ui, setUi] = useState(idle);

  const setConsent = useCallback((on) => {
    setConsentState(on);
    try { if (on) localStorage.setItem(CONSENT_KEY, CONSENT_VERSION); else localStorage.removeItem(CONSENT_KEY); } catch { /* private mode */ }
  }, []);

  const demoBpmRef = useRef(demoBpm);
  demoBpmRef.current = demoBpm;

  // Buffers read by the chart components on every animation frame.
  const live = useRef({ wave: [], rgb: [], peaks: [], now: 0 });
  const summary = useRef(createSummaryLog());
  const diag = useRef(createDiagnostics());
  const run = useRef(null);
  const torchChannel = useRef(null);

  const patch = useCallback((p) => setUi((u) => ({ ...u, ...p })), []);

  const stop = useCallback(async (reason = 'Measurement stopped', { error = null } = {}) => {
    const r = run.current;
    if (!r) return;
    run.current = null;
    r.sampler?.stop();
    if (r.diagOn) diag.current.event({ media_time_s: r.lastT, detail: `shutdown: ${reason}` });
    const pending = r.consent ? sessionPayload(r, reason) : null;
    const final = error ? null : finalReading(r.bpms);
    if (pending && reason === 'Page closed') beaconSession(pending);
    clearInterval(r.analysisTimer);
    clearInterval(r.uiTimer);
    if (r.torchOn) await setTorch(r.cam.track, false);
    r.guard.dispose();
    r.demo?.stop();
    stopStream(r.cam.stream);
    if (videoRef.current) videoRef.current.srcObject = null;
    setUi((u) => ({
      ...u,
      running: false,
      starting: false,
      phase: error ? 'error' : 'stopped',
      bpm: null,
      display: final ? { bpm: final.bpm, kind: 'final', count: final.count } : null,
      message: final ? 'Final reading' : 'Stopped',
      detail: final ? `${reason} · median of ${final.count} reading${final.count === 1 ? '' : 's'}` : reason,
      torch: u.torch === 'on' ? 'off' : u.torch,
      torchLeftS: null,
      error,
      upload: pending ? { state: 'uploading' } : { state: 'local' },
    }));
    if (pending && reason !== 'Page closed') {
      try {
        const out = await uploadSession(pending);
        setSaved(savedSessions());
        setUi((u) => ({ ...u, upload: { state: 'saved', id: out.id } }));
      } catch (err) {
        setUi((u) => ({ ...u, upload: { state: 'failed', error: err.message } }));
      }
    }
  }, []);

  const start = useCallback(async () => {
    if (run.current) return;
    setUi((u) => ({ ...u, starting: true, error: null, phase: 'collecting', message: 'Starting camera…', detail: '', bpm: null, display: null, selected: null, progress: 0 }));
    let cam;
    let demoStream = null;
    try {
      if (demo) {
        demoStream = createDemoStream({ mode, getBpm: () => demoBpmRef.current });
        cam = describeStream(demoStream.stream);
      } else {
        const p = previewRef.current;
        previewRef.current = null;
        previewSeq.current++;
        setPreview({ on: false, loading: false });
        if (p && p.key === `${mode}|${cameraId}` && p.cam.track?.readyState === 'live') cam = p.cam;
        else {
          if (p) stopStream(p.cam.stream);
          cam = await openCamera(mode, cameraId || null);
        }
      }
      const video = videoRef.current;
      video.srcObject = cam.stream;
      await video.play();
    } catch (err) {
      demoStream?.stop();
      stopStream(cam?.stream);
      const msg = err instanceof CameraError ? err.message : `Could not start: ${err?.message ?? err}`;
      setUi((u) => ({ ...u, starting: false, phase: 'error', message: 'Camera unavailable', detail: msg, error: msg }));
      return;
    }

    const diagOn = true; // the diagnostic log is always recorded
    const r = {
      consent,
      startedWall: new Date().toISOString(),
      diagFrom: diag.current.mark(),
      summaryFrom: summary.current.mark(),
      bpms: [],
      cam,
      demo: demoStream,
      mode,
      diagOn,
      estimator: createEstimator({ mode }),
      filter: createLiveFilter(),
      startedAt: performance.now(),
      t0: null,
      lastT: 0,
      lastSampleAt: performance.now(),
      dts: [],
      torchOn: false,
      stalled: false,
      lastFrame: null,
    };
    r.summaryCsv = () => summary.current.toCSV({ from: r.summaryFrom });
    r.diagCsv = () => diag.current.toCSV(mode, { from: r.diagFrom });
    r.demoTarget = () => demoBpmRef.current;
    run.current = r;
    if (diagOn) diag.current.event({ media_time_s: 0, detail: `start mode=${mode} source=${demo ? 'demo stream' : 'camera'}` });

    torchChannel.current ??= openTorchChannel();
    r.guard = createTorchGuard({
      channel: torchChannel.current,
      onCutoff: (why) => {
        const text = why === 'time limit'
          ? `Flashlight limit reached (${TORCH_LIMIT_MS / 1000} s). You can restart right away.`
          : why === 'too warm' ? 'Stopped because the phone felt too warm. Let it cool before using the flash again.'
            : `Flashlight stopped: ${why}.`;
        if (r.diagOn) diag.current.event({ media_time_s: r.lastT, detail: `torch cutoff: ${why}` });
        stop(text);
      },
    });

    let torch = 'n/a';
    if (mode === 'fingertip' && !demo) {
      if (cam.torchSupported && (await setTorch(cam.track, true))) {
        r.torchOn = true;
        r.guard.start();
        torch = 'on';
        const tamed = await tameExposure(cam.track);
        if (diagOn) diag.current.camera({ media_time_s: 0, detail: `exposure compensation with torch: ${JSON.stringify(tamed)}` });
      } else torch = 'unavailable';
    }
    if (diagOn) diag.current.camera({ media_time_s: 0, detail: `camera "${cam.track?.label ?? '?'}" (${cameraId ? 'chosen' : 'automatic'}); settings ${JSON.stringify(readSettings(cam.track))}; torch=${torch}` });
    r.torchState = torch;
    if (consent) collectDeviceInfo(demo ? null : cam.track).then((d) => { r.device = d; }).catch(() => {});

    // After the image settles, ask once for single-shot exposure / white balance and log the reply.
    setTimeout(async () => {
      if (run.current !== r || demo) return;
      const res = await requestSingleShot(cam.track);
      if (r.diagOn) diag.current.camera({ media_time_s: r.lastT, detail: `single-shot request ${JSON.stringify(res.requested)} -> ${JSON.stringify(res.settings)}${res.error ? ` error=${res.error}` : ''}` });
      patch({ exposure: describeExposure(res.settings) });
    }, 1500);

    r.sampler = startSampling(videoRef.current, mode, ({ t, sources }) => {
      if (run.current !== r) return;
      if (r.t0 === null) r.t0 = t;
      const rel = t - r.t0;
      const dt = rel - r.lastT;
      r.lastT = rel;
      r.lastSampleAt = performance.now();
      if (dt > 0) { r.dts.push(dt); if (r.dts.length > 60) r.dts.shift(); }

      const frame = { t: rel, sources };
      const q = r.estimator.push(frame);
      const avg = {
        r: mean(sources.map((s) => s.r)), g: mean(sources.map((s) => s.g)), b: mean(sources.map((s) => s.b)),
        dark: mean(sources.map((s) => s.dark)), bright: mean(sources.map((s) => s.bright)),
        satR: mean(sources.map((s) => s.satR ?? 0)), satG: mean(sources.map((s) => s.satG ?? 0)),
      };
      r.lastFrame = { ...avg, status: q.ok ? 'ok' : q.reason };

      const L = live.current;
      if (q.ok) {
        const v = r.filter.push(mode === 'face' ? -avg.g : avg.r);
        L.wave.push({ t: rel, v });
      } else {
        r.filter.reset();
      }
      L.rgb.push({ t: rel, ...avg });
      L.now = rel;
      while (L.wave.length && L.wave[0].t < rel - VIEW_S) L.wave.shift();
      while (L.rgb.length && L.rgb[0].t < rel - VIEW_S) L.rgb.shift();

      if (r.diagOn) {
        const fps = r.dts.length ? 1 / mean(r.dts) : null;
        diag.current.frame({
          media_time_s: rel, source: mode === 'face' ? 'mean of 3 face regions' : 'center patch',
          status: q.ok ? 'ok' : q.reason, fps, frame_dt_s: dt > 0 ? dt : null,
          r: avg.r, g: avg.g, b: avg.b, dark_frac: avg.dark, bright_frac: avg.bright, sat_r_frac: avg.satR, sat_g_frac: avg.satG,
        });
      }
    });

    r.analysisTimer = setInterval(() => {
      if (run.current !== r) return;
      const res = r.estimator.analyze();
      const accepted = res.state === 'accepted';
      const L = live.current;
      if (accepted) L.peaks = res.peaks;

      let phase = 'collecting';
      let message = `Collecting ${Math.floor(res.usableSeconds ?? 0)} / ${FIRST_WINDOW_S} s`;
      let detail = res.reason ? `Restarted: ${res.reason}` : mode === 'face' ? 'Hold still and keep all three guides on skin' : 'Keep the fingertip still over lens and flash';
      if (accepted) { phase = 'locked'; message = 'Pulse detected'; detail = `Source: ${res.selected}`; }
      else if (res.state === 'rejected') { phase = 'withheld'; message = 'Reading withheld'; detail = res.reason; }

      if (r.diagOn && res.state !== 'collecting') {
        diag.current.window({ media_time_s: r.lastT, status: res.state, bpm: res.bpm, detail: res.reason ?? `selected ${res.selected}` });
        for (const s of res.sources ?? []) {
          diag.current.source({
            media_time_s: r.lastT, source: s.name, status: s.accepted ? 'accepted' : 'rejected',
            bpm: s.bpm, spectral_bpm: s.spectralBpm, interval_bpm: s.intervalBpm, snr_db: s.snrDb,
            modulation: s.modulation, detail: s.reason ?? `regularity ${s.regularity.toFixed(2)}`,
          });
        }
        if (res.filtered) {
          const t0 = res.filtered.times[0];
          const best = (res.sources ?? []).find((s) => s.accepted) ?? res.sources?.[0];
          for (const p of best?.peaks ?? []) diag.current.peak({ media_time_s: t0 + p.index / 30, source: best.name, status: 'retained', prominence: p.prominence });
          for (const p of best?.rejectedPeaks ?? []) diag.current.peak({ media_time_s: t0 + p.index / 30, source: best.name, status: 'rejected', prominence: p.prominence, detail: p.reason });
        }
      }

      const fps = r.dts.length ? 1 / mean(r.dts) : null;
      const elapsed = (performance.now() - r.startedAt) / 1000;
      const bpm = accepted ? Math.round(res.bpm) : null;
      if (bpm !== null) {
        r.bpms.push({ t: +elapsed.toFixed(1), bpm, source: res.selected });
        r.lastGood = { bpm, at: elapsed };
      }
      const display = displayReading({ accepted, bpm, lastGood: r.lastGood, elapsed });
      if (display?.kind === 'held') {
        phase = 'holding';
        detail = `${res.state === 'collecting' ? `Re-collecting ${Math.floor(res.usableSeconds ?? 0)} / ${FIRST_WINDOW_S} s` : 'Rejected'}: ${res.reason ?? 'waiting for signal'}`;
        message = `Holding last reading · ${display.ageS} s ago`;
      }
      summary.current.log(elapsed, {
        mode, state: phase, bpm, selected: accepted ? res.selected : '', quality: res.reason ?? (accepted ? 'ok' : ''),
        fps: fps && +fps.toFixed(2), torch: r.torchOn ? 'on' : torch, exposure: demo ? 'demo stream' : describeExposure(readSettings(cam.track)),
        r: r.lastFrame?.r, g: r.lastFrame?.g, b: r.lastFrame?.b, pulses: r.estimator.pulses,
      });
      patch({
        phase, message, detail, bpm, display, selected: accepted ? res.selected : null,
        progress: Math.min(1, res.progress ?? 1), pulses: r.estimator.pulses,
        hasSummary: true, hasDiagnostics: r.diagOn || diag.current.size > 0,
      });
    }, 1000);

    r.uiTimer = setInterval(() => {
      if (run.current !== r) return;
      const since = performance.now() - r.lastSampleAt;
      if (since > STALL_MS && !r.stalled) {
        r.stalled = true;
        if (r.diagOn) diag.current.event({ media_time_s: r.lastT, detail: `camera stall ${Math.round(since)} ms` });
        patch({ detail: 'Camera frames stopped arriving' });
      } else if (since < STALL_MS) r.stalled = false;
      patch({
        fps: r.dts.length ? 1 / mean(r.dts) : null,
        elapsedS: (performance.now() - r.startedAt) / 1000,
        torch: r.torchOn ? (r.guard.active ? 'on' : 'off') : torch,
        torchLeftS: r.guard.active ? Math.ceil(r.guard.remainingMs() / 1000) : null,
        rgb: r.lastFrame,
      });
    }, 250);

    setUi((u) => ({
      ...u,
      running: true,
      starting: false,
      phase: 'collecting',
      message: `Collecting 0 / ${FIRST_WINDOW_S} s`,
      detail: '',
      torch,
      exposure: demo ? 'demo stream' : describeExposure(readSettings(cam.track)),
      source: demo ? 'demo' : 'camera',
      elapsedS: 0,
      pulses: 0,
    }));
  }, [demo, mode, cameraId, consent, patch, stop]);

  const reset = useCallback(async () => {
    await stop('Reset');
    summary.current.reset();
    diag.current.reset();
    live.current = { wave: [], rgb: [], peaks: [], now: 0 };
    setUi(idle);
  }, [stop]);

  const forgetSaved = useCallback(async (id, token) => {
    await deleteSaved(id, token);
    setSaved(savedSessions());
  }, []);

  const closePreview = useCallback(() => {
    previewSeq.current++;
    const p = previewRef.current;
    previewRef.current = null;
    if (p) {
      stopStream(p.cam.stream);
      if (!run.current && videoRef.current?.srcObject === p.cam.stream) videoRef.current.srcObject = null;
    }
    setPreview({ on: false, loading: false });
  }, []);

  // Show the chosen camera live so the user can see which lens it is. Never turns the flashlight on.
  const openPreview = useCallback(async (id = cameraId, forMode = mode) => {
    if (run.current) return;
    const seq = ++previewSeq.current;
    const old = previewRef.current;
    previewRef.current = null;
    if (old) stopStream(old.cam.stream);
    setPreview({ on: false, loading: true });
    let cam;
    try {
      cam = await openCamera(forMode, id || null);
    } catch (err) {
      if (seq === previewSeq.current) setPreview({ on: false, loading: false, error: err.message });
      return;
    }
    if (seq !== previewSeq.current || run.current) { stopStream(cam.stream); return; }
    previewRef.current = { cam, key: `${forMode}|${id || ''}` };
    const video = videoRef.current;
    if (video) {
      video.srcObject = cam.stream;
      video.play().catch(() => {});
    }
    const settings = cam.track?.getSettings?.() ?? {};
    setPreview({
      on: true, loading: false,
      label: cam.track?.label || 'Camera',
      facing: settings.facingMode ?? null,
      torch: cam.torchSupported,
      size: settings.width && settings.height ? `${settings.width}×${settings.height}` : null,
    });
  }, [cameraId, mode]);

  const scanCameras = useCallback(async () => {
    if (run.current) return;
    const wasPreviewing = Boolean(previewRef.current);
    closePreview();
    setCameraScan({ state: 'scanning' });
    try {
      const list = await findCameras();
      if (wasPreviewing) openPreview();
      setCameras(list);
      setCameraScan({ state: 'done' });
      if (cameraId && !list.some((c) => c.deviceId === cameraId)) setCameraId('');
    } catch (err) {
      setCameraScan({ state: 'error', error: err.message });
    }
  }, [cameraId, setCameraId, closePreview, openPreview]);

  const tooWarm = useCallback(() => run.current?.guard.tooWarm(), []);
  const shakeDemo = useCallback(() => run.current?.demo?.shake(), []);

  const downloadSummary = useCallback(() => {
    downloadText(`heart-rate-session-${stamp()}.csv`, summary.current.toCSV());
  }, []);
  const downloadDiagnostics = useCallback(() => {
    downloadText(`heart-rate-diagnostics-${stamp()}.csv`, diag.current.toCSV(mode));
  }, [mode]);

  // Hidden pages throttle or stop the camera; end the run instead of collecting bad timing.
  useEffect(() => {
    const onHide = () => {
      if (!document.hidden) return;
      if (run.current) stop('Page hidden, capture stopped');
      else closePreview();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [stop, closePreview]);

  // Demo mode has no camera; also release a preview when the page unmounts.
  useEffect(() => { if (demo) closePreview(); }, [demo, closePreview]);
  useEffect(() => () => closePreview(), [closePreview]);

  // Closing the tab: stop the camera and send a small record of the session if consented.
  useEffect(() => {
    const onPageHide = () => { if (run.current) stop('Page closed'); };
    window.addEventListener('pagehide', onPageHide);
    return () => { window.removeEventListener('pagehide', onPageHide); stop('Page closed'); };
  }, [stop]);

  return {
    videoRef, live, ui,
    mode, setMode, cameraId, setCameraId, cameras, cameraScan, scanCameras, preview, openPreview, closePreview, demo, setDemo, demoBpm, setDemoBpm, consent, setConsent, saved, forgetSaved,
    start, stop: () => stop('Stopped by user'), reset, tooWarm, shakeDemo, downloadSummary, downloadDiagnostics,
  };
}
