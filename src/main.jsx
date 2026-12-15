import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useMonitor } from './useMonitor.js';
import { drawWaveform, drawStrip } from './charts.js';
import { FACE_BOXES, FINGER_BOX, describeCamera } from './camera.js';
import { TORCH_LIMIT_MS } from './torchSafety.js';
import { CONSENT_TEXT } from './upload.js';
import './style.css';

const REPO_URL = 'https://github.com/azizulabedinazmi/HeartGlass';

function useAnimationLoop(draw, active) {
  const ref = useRef(draw);
  ref.current = draw;
  useEffect(() => {
    let id;
    const loop = () => { ref.current(); id = requestAnimationFrame(loop); };
    if (active) loop(); else ref.current();
    const onResize = () => ref.current();
    window.addEventListener('resize', onResize);
    return () => { cancelAnimationFrame(id); window.removeEventListener('resize', onResize); };
  }, [active]);
}

function Waveform({ live, running }) {
  const canvas = useRef(null);
  useAnimationLoop(() => {
    if (!canvas.current) return;
    const L = live.current;
    drawWaveform(canvas.current, { points: L.wave, peaks: L.peaks, now: L.now, message: running ? 'acquiring signal…' : 'waiting for camera input' });
  }, running);
  return <canvas ref={canvas} className="wave" aria-label="Filtered pulse waveform, last 8 seconds" />;
}

const CHANNELS = [
  { key: 'r', label: 'Red', color: '#ff4a5e' },
  { key: 'g', label: 'Green', color: '#5dffb0' },
  { key: 'b', label: 'Blue', color: '#64a8ff' },
];

function RgbStrips({ live, running, rgb }) {
  const refs = useRef([]);
  useAnimationLoop(() => {
    const L = live.current;
    CHANNELS.forEach((c, i) => {
      if (refs.current[i]) drawStrip(refs.current[i], { values: L.rgb.map((p) => p[c.key]), color: c.color });
    });
  }, running);
  return (
    <div className="strips">
      {rgb && (rgb.satR > 0.05 || rgb.satG > 0.05) && (
        <p className="sat-note">
          Saturated pixels: red {Math.round(rgb.satR * 100)}% · green {Math.round(rgb.satG * 100)}%
          {rgb.satG > 0.5 ? ' (too bright: press lighter)' : rgb.satR > 0.5 ? ' (red ignored, using green)' : ''}
        </p>
      )}
      {CHANNELS.map((c, i) => (
        <div className="strip-row" key={c.key} style={{ '--ch': c.color }}>
          <div className="strip-label">
            <span>{c.label}</span>
            <b>{rgb ? rgb[c.key].toFixed(1) : '—'}</b>
          </div>
          <canvas ref={(el) => (refs.current[i] = el)} className="strip" aria-label={`${c.label} channel brightness`} />
        </div>
      ))}
    </div>
  );
}

function Toggle({ checked, onChange, disabled, children }) {
  return (
    <label className={`toggle ${disabled ? 'is-disabled' : ''}`}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="knob" aria-hidden="true" />
      <span>{children}</span>
    </label>
  );
}

// Short click on each beat, only when the user turns it on.
function useBeep(enabled, bpm) {
  const ctxRef = useRef(null);
  useEffect(() => {
    if (!enabled || !bpm) return undefined;
    ctxRef.current ??= new AudioContext();
    const ctx = ctxRef.current;
    ctx.resume();
    const id = setInterval(() => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.08, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.08);
      o.connect(g).connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.09);
    }, 60_000 / bpm);
    return () => clearInterval(id);
  }, [enabled, bpm]);
}

const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const PHASE_LABEL = {
  standby: 'Standby', collecting: 'Collecting', locked: 'Locked', holding: 'Holding', withheld: 'Withheld', stopped: 'Stopped', error: 'Error',
};

function UploadStatus({ upload }) {
  if (upload.state === 'uploading') return <span className="up up-busy">Saving session…</span>;
  if (upload.state === 'saved') return <span className="up up-ok">Saved as {upload.id}</span>;
  if (upload.state === 'failed') return <span className="up up-bad">Not saved: {upload.error}</span>;
  return null;
}

function SavedList({ saved, onDelete }) {
  const [busy, setBusy] = useState(null);
  if (!saved.length) return null;
  return (
    <details className="saved">
      <summary>Your saved sessions ({saved.length})</summary>
      <ul>
        {saved.map((s) => (
          <li key={s.id}>
            <span className="mono">{s.id}</span>
            <span>{s.mode ?? ''}{s.bpm ? ` · ${s.bpm} bpm` : ''}</span>
            <button type="button" className="ghost tiny danger" disabled={busy === s.id}
              onClick={async () => { setBusy(s.id); try { await onDelete(s.id, s.deleteToken); } finally { setBusy(null); } }}>
              {busy === s.id ? 'Deleting…' : 'Delete'}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function App() {
  const m = useMonitor();
  const { ui } = m;
  const [beep, setBeep] = useState(false);
  useBeep(beep, ui.bpm);

  const busy = ui.running || ui.starting;
  const scanning = m.cameraScan.state === 'scanning';
  const pv = m.preview;
  // Mirror front-facing cameras (like a selfie view); in a run with Automatic, face mode means front.
  const mirror = !m.demo && (pv.on ? pv.facing === 'user' : m.mode === 'face' && !m.cameraId);
  const lensTag = m.demo
    ? 'demo stream'
    : pv.on && !ui.running
      ? `${pv.label} · ${pv.torch ? 'has flashlight · off' : 'no flashlight'}`
      : m.mode === 'face' ? 'front lens' : 'rear lens + flash';
  const chosenCam = m.cameras.find((c) => c.deviceId === m.cameraId);
  const camWarn = Boolean(pv.error || m.cameraScan.state === 'error' || (m.mode === 'fingertip' && chosenCam && !chosenCam.torch));
  const camHint = pv.error
    ? pv.error
    : m.cameraScan.state === 'error'
    ? m.cameraScan.error
    : pv.on && !ui.running
      ? `Showing ${pv.label}${pv.size ? ` (${pv.size})` : ''}. The flashlight stays off until you press Start.`
    : m.mode === 'fingertip' && chosenCam && !chosenCam.torch
      ? 'This camera has no flashlight. Hold your fingertip against a bright lamp, or pick a camera marked "flashlight".'
      : !m.cameras.length
        ? 'Find cameras lists every camera and checks which has a flashlight. Nothing turns on.'
        : null;
  const boxes = m.mode === 'face' ? FACE_BOXES : [FINGER_BOX];
  const ring = ui.phase === 'locked' ? 1 : ui.phase === 'collecting' ? ui.progress : 0;
  const shown = ui.display;
  const beatStyle = ui.bpm ? { '--beat': `${60 / ui.bpm}s` } : undefined;

  return (
    <div className={`app phase-${ui.phase} ${ui.bpm ? 'has-beat' : ''}`} style={beatStyle}>
      <div className="glow" aria-hidden="true" />

      <header className="top reveal" style={{ '--d': 0 }}>
        <div className="brand">
          <svg viewBox="0 0 48 24" className="mark" aria-hidden="true">
            <path d="M1 13 H12 L15 6 L20 20 L25 2 L29 16 L32 13 H47" />
          </svg>
          <span className="name">HeartGlass</span>
          <span className="ver">v1.0</span>
          <span className="tagline">internet heart rate monitor</span>
        </div>
        <div className="top-meta">
          <span className={`chip chip-${ui.phase}`}><i />{PHASE_LABEL[ui.phase]}{ui.source === 'demo' && ui.running ? ' · demo' : ''}</span>
          <a className="chip link" href={REPO_URL} target="_blank" rel="noreferrer">Source ↗</a>
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="readout reveal" style={{ '--d': 1 }}>
            <p className="kicker">Heart rate · optical</p>
            <div className="bpm" aria-live="polite">
              <span key={shown ? `${shown.kind}-${shown.bpm}` : 'none'} className={`num ${shown ? shown.kind : 'empty'}`}>{shown?.bpm ?? '– –'}</span>
              <span className="unit">
                beats per<br />minute
                {shown?.kind === 'held' && <em className="tag">held · {shown.ageS} s ago</em>}
                {shown?.kind === 'final' && <em className="tag">final · {shown.count} reading{shown.count === 1 ? '' : 's'}</em>}
              </span>
            </div>
            <div className="status">
              <strong>{ui.message}</strong>
              <span>{ui.detail || (ui.phase === 'standby' ? 'Pick a mode and start, or turn on the demo signal.' : '')}</span>
            </div>
            <dl className="stats">
              <div><dt>Frame rate</dt><dd>{ui.fps ? ui.fps.toFixed(1) : '—'}<small>fps</small></dd></div>
              <div><dt>Duration</dt><dd>{fmtTime(ui.elapsedS)}</dd></div>
              <div><dt>Pulses</dt><dd>{ui.pulses}</dd></div>
              <div>
                <dt>Flashlight</dt>
                <dd className={ui.torch === 'on' ? 'hot' : ''}>
                  {ui.torch === 'on' ? <>{ui.torchLeftS}<small>s left</small></> : ui.torch === 'unavailable' ? 'n/a' : ui.torch === 'n/a' ? 'unused' : 'off'}
                </dd>
              </div>
              <div className="wide"><dt>Exposure / color</dt><dd className="small">{ui.exposure}</dd></div>
            </dl>
          </div>

          <div className="lens-col reveal" style={{ '--d': 2 }}>
            <div className="lens" style={{ '--p': ring }}>
              <div className="lens-ring" aria-hidden="true" />
              <div className={`lens-glass ${mirror ? 'mirror' : ''}`}>
                <video ref={m.videoRef} muted playsInline aria-label="Camera preview" />
                {!ui.running && !pv.on && (
                  <div className="lens-off">
                    <span>{ui.starting ? 'starting…' : pv.loading ? 'opening camera…' : 'camera off'}</span>
                  </div>
                )}
                {pv.on && !ui.running && <span className="live-badge"><i />live preview</span>}
                {boxes.map((b) => (
                  <span key={b.name} className="guide" title={b.name}
                    style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }} />
                ))}
              </div>
              <span className="lens-tag">{lensTag}</span>
            </div>

            <div className="seg" role="radiogroup" aria-label="Measurement mode">
              {[['fingertip', 'Fingertip'], ['face', 'Face camera']].map(([v, label]) => (
                <label key={v} className={m.mode === v ? 'on' : ''}>
                  <input type="radio" name="mode" value={v} checked={m.mode === v} disabled={busy} onChange={() => { m.setMode(v); if (pv.on && !m.cameraId) m.openPreview('', v); }} />
                  {label}
                </label>
              ))}
            </div>

            {!m.demo && (
              <div className="cam-pick">
                <label htmlFor="camera-select">Camera</label>
                <div className="cam-row">
                  <select id="camera-select" value={m.cameraId} disabled={busy || scanning} onChange={(e) => { m.setCameraId(e.target.value); m.openPreview(e.target.value); }}>
                    <option value="">Automatic ({m.mode === 'face' ? 'front' : 'rear'} camera)</option>
                    {m.cameras.map((c) => <option key={c.deviceId} value={c.deviceId}>{describeCamera(c)}</option>)}
                    {m.cameraId && !m.cameras.some((c) => c.deviceId === m.cameraId) && <option value={m.cameraId}>Camera chosen last time</option>}
                  </select>
                  <button type="button" className={`ghost small ${pv.on ? 'on' : ''}`} onClick={() => (pv.on ? m.closePreview() : m.openPreview())} disabled={busy || scanning || pv.loading} aria-pressed={pv.on}>
                    {pv.loading ? 'Opening…' : pv.on ? 'Close preview' : 'Preview'}
                  </button>
                  <button type="button" className="ghost small" onClick={m.scanCameras} disabled={busy || scanning}>
                    {scanning ? 'Checking…' : m.cameras.length ? 'Check again' : 'Find cameras'}
                  </button>
                </div>
                {camHint && <p className={`cam-hint ${camWarn ? 'warn' : ''}`}>{camHint}</p>}
              </div>
            )}

            <div className="transport">
              {!ui.running ? (
                <button type="button" className="go" onClick={m.start} disabled={busy || scanning}>
                  <i aria-hidden="true" />{ui.starting ? 'Starting…' : 'Start measurement'}
                </button>
              ) : (
                <button type="button" className="go stop" onClick={m.stop}>
                  <i aria-hidden="true" />Stop measurement
                </button>
              )}
              {ui.torch === 'on' && <button type="button" className="ghost warm" onClick={m.tooWarm}>Too warm? Stop now</button>}
            </div>
            <p className="fine">
              {m.mode === 'face'
                ? 'Face a steady light, keep still, and line up forehead and cheeks with the three guides.'
                : `Rest a fingertip lightly over the rear lens and flash. The flashlight switches off after ${TORCH_LIMIT_MS / 1000} s.`}
            </p>
          </div>
        </section>

        <section className="ribbon reveal" style={{ '--d': 3 }}>
          <header className="sec-head">
            <h2>Pulse waveform</h2>
            <span>filtered optical signal · last 8 s · relative amplitude</span>
            <span className="legend"><i className="lg-line" /> signal <i className="lg-peak" /> detected beats</span>
          </header>
          <Waveform live={m.live} running={ui.running} />
        </section>

        <section className="lower">
          <div className="card reveal" style={{ '--d': 4 }}>
            <header className="sec-head">
              <h2>Raw RGB</h2>
              <span>{m.mode === 'face' ? 'mean of three face regions' : 'central patch'} · 0–255 · auto-scaled</span>
            </header>
            <RgbStrips live={m.live} running={ui.running} rgb={ui.rgb} />
          </div>

          <div className="card console reveal" style={{ '--d': 5 }}>
            <header className="sec-head"><h2>Console</h2><span>session &amp; exports</span></header>

            <div className="demo-box">
              <Toggle checked={m.demo} disabled={busy} onChange={m.setDemo}>Demo signal <em>— synthetic video, no camera</em></Toggle>
              {m.demo && (
                <div className="demo-controls">
                  <label className="range">
                    <span>Demo heart rate</span>
                    <b>{m.demoBpm}<small> bpm</small></b>
                    <input type="range" min="48" max="180" value={m.demoBpm} onChange={(e) => m.setDemoBpm(+e.target.value)} style={{ '--v': (m.demoBpm - 48) / 132 }} />
                  </label>
                  <button type="button" className="ghost" disabled={!ui.running} onClick={m.shakeDemo}>Simulate motion</button>
                </div>
              )}
            </div>

            <div className={`consent ${m.consent ? 'on' : ''}`}>
              <Toggle checked={m.consent} disabled={busy} onChange={m.setConsent}>Save my sessions</Toggle>
              <p>{CONSENT_TEXT} Leave this off and everything stays on this device. <a href="./privacy.html" target="_blank" rel="noreferrer">Privacy details</a></p>
              <UploadStatus upload={ui.upload} />
            </div>
            <Toggle checked={beep} onChange={setBeep}>Beep on each beat</Toggle>

            <SavedList saved={m.saved} onDelete={m.forgetSaved} />

            <div className="actions">
              <button type="button" className="ghost" onClick={m.downloadSummary} disabled={!ui.hasSummary}>↓ Session CSV</button>
              <button type="button" className="ghost" onClick={m.downloadDiagnostics} disabled={!ui.hasDiagnostics || ui.running}>↓ Diagnostics CSV</button>
              <button type="button" className="ghost danger" onClick={m.reset} disabled={ui.starting}>Reset</button>
            </div>
          </div>
        </section>
      </main>

      <footer className="foot reveal" style={{ '--d': 6 }}>
        <p><strong>Experimental.</strong> An optical pulse monitor for exploring camera-based pulse detection, not a certified medical device. Video never leaves this device. Readings and logs stay in page memory unless you turn on <em>Save my sessions</em>; then each finished session is stored with your IP address and device details for 90 days. <a href="./privacy.html">Privacy</a></p>
        <p className="mono">42–210 BPM · first estimate after 15 s · 20 s rolling window · peak &amp; spectral estimates must agree</p>
      </footer>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
