<p align="center">
  <img src="docs/banner.svg" alt="HeartGlass — your pulse, read through a camera lens" width="100%">
</p>

<p align="center">
  <a href="https://heartglass.vercel.app"><img alt="Live demo" src="https://img.shields.io/badge/live-heartglass.vercel.app-ff3b5c?style=for-the-badge&labelColor=0c0708"></a>
  <img alt="Tests" src="https://img.shields.io/badge/tests-36%20passing-6fdc8c?style=for-the-badge&labelColor=0c0708">
  <img alt="Not a medical device" src="https://img.shields.io/badge/not%20a-medical%20device-ffb547?style=for-the-badge&labelColor=0c0708">
  <img alt="License: all rights reserved" src="https://img.shields.io/badge/license-all%20rights%20reserved-f3e9e2?style=for-the-badge&labelColor=0c0708">
</p>

<p align="center">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=white&labelColor=1a1416">
  <img alt="Vite 8" src="https://img.shields.io/badge/Vite-8-646cff?logo=vite&logoColor=white&labelColor=1a1416">
  <img alt="Vercel" src="https://img.shields.io/badge/hosted%20on-Vercel-black?logo=vercel&logoColor=white&labelColor=1a1416">
  <img alt="Neon Postgres" src="https://img.shields.io/badge/storage-Neon%20Postgres-00e599?logo=postgresql&logoColor=white&labelColor=1a1416">
  <img alt="Node 22.12+" src="https://img.shields.io/badge/node-%E2%89%A522.12-5fa04e?logo=nodedotjs&logoColor=white&labelColor=1a1416">
</p>

---

**HeartGlass** is an experimental web app that estimates your pulse from a phone camera. Rest a fingertip on the rear lens and flash, or look into the front camera. Each heartbeat changes how much light your skin absorbs by a fraction of a percent. HeartGlass picks up that flicker, filters it and turns it into beats per minute. It shows a number only when two independent methods agree.

> [!WARNING]
> **Not a medical device.** HeartGlass is a learning project for exploring camera photoplethysmography (PPG). Its accuracy has not been checked against a reference device. Don't use it for health decisions.

<table>
<tr>
<td width="33%" valign="top">

### ☝️ Fingertip
Rear camera + flashlight. Light passes through your fingertip, and each beat dims it slightly. HeartGlass reads both the red and green channels and uses whichever is cleaner.

</td>
<td width="33%" valign="top">

### 🙂 Face
Front camera, three skin patches (forehead and both cheeks), using the **POS** method. POS cancels lighting changes that affect all colours equally. At least two patches must agree.

</td>
<td width="33%" valign="top">

### 🧪 Demo
No phone handy? A synthetic finger or face is painted onto a canvas and streamed through the **same camera path**. Set any heart rate, or press *Simulate motion* to watch collection restart.

</td>
</tr>
</table>

## ✨ Highlights

- **Two estimates must agree.** Peak-to-peak intervals and the strongest frequency in the 42–210 BPM band must agree to within max(5 BPM, 6%), or no number is shown.
- **Quality gates.** Dropped frames, low frame rate, clipping, low light, lost contact, motion and sudden exposure changes restart collection instead of producing a wrong number.
- **Flash-safe fingertip mode.** With the torch on, the red channel often saturates at 255. HeartGlass tracks saturation per channel and ignores a pinned channel (reading the pulse from green). Where the phone allows it, it also lowers exposure compensation. If green saturates too, it asks you to press lighter.
- **Choose your camera.** Before starting, *Find cameras* lists every camera on the device and checks which ones have a flashlight, without turning anything on. Phones often have several rear cameras, and usually only the main one has a flash. Picking a camera shows it **live in the lens** (flashlight off), so you can see which lens you've switched to; *Start* then uses that camera. Your choice is remembered.
- **Flashlight safety.** The torch switches off after 25 s, a **Too warm? Stop now** button cuts it instantly, and starting it in one tab turns it off in any other tab.
- **Rolling reading.** The first estimate needs 15 s of clean signal. After that it updates every second over the last 20 s.
- **Full logs.** *Session CSV* has about one row per second. *Diagnostics CSV* has one row per frame, window, source, peak, camera and event record, with `media_time_s` timestamps and saturation fractions, capped at 36,000 frames.
- **Opt-in cloud saving.** *Save my sessions* is off by default. When you turn it on, each run is stored with its IP address, approximate location and device details, deleted after 90 days, and you can delete it yourself at any time.

## 🔬 How it works

```mermaid
flowchart LR
    A[Camera frame<br/><sub>rVFC media time</sub>] --> B[Sample patch<br/><sub>Canvas, RGB means,<br/>per-channel saturation</sub>]
    B --> C{Quality check}
    C -- fail --> R[Restart collection]
    C -- ok --> D[Rolling buffer<br/><sub>≤ 20 s</sub>]
    D --> E[Resample to 30 Hz<br/><sub>on real timestamps</sub>]
    E --> F[Normalise / POS<br/>band-pass 0.7–3.5 Hz]
    F --> G[Spectral peak<br/><sub>+ SNR</sub>]
    F --> H[Peak intervals<br/><sub>+ regularity</sub>]
    G --> I{Agree?}
    H --> I
    I -- yes --> J((BPM))
    I -- no --> K[Withhold]
```

1. **Sample.** Each presented frame is drawn into a small canvas: one central patch for Fingertip, three patches for Face. HeartGlass averages red, green and blue and counts the near-black, near-white and per-channel saturated pixels.
2. **Check the frame.** Clipping, low light, lost contact, brightness jumps and gaps over 0.25 s restart collection.
3. **Keep real timing.** Frames arrive unevenly, so the window is interpolated onto an even 30 Hz grid from the real timestamps. Timing checks run *before* interpolation, so interpolation can't hide dropped frames.
4. **Extract the pulse.** Fingertip: change relative to a 1 s moving baseline, inverted so beats point up. Face: POS over 1.6 s windows. Both are then zero-phase band-passed.
5. **Estimate twice.** A Hann-windowed spectral scan gives the dominant frequency and a signal-to-noise ratio. A prominence-based peak finder gives the median beat interval. The reading appears only if both estimates agree, the beats are regular and the SNR passes.

> **Worked example:** peaks 0.8 s apart → 60 ÷ 0.8 = **75 BPM**. A 1.25 Hz spectral peak → 1.25 × 60 = **75 BPM**. They agree, so 75 is shown.

## 🚀 Quick start

Requires **Node.js 22.12+**.

```bash
# for the copyright holder and people with written permission (see LICENSE)
git clone https://github.com/azizulabedinazmi/HeartGlass.git
cd HeartGlass
npm ci
npm run dev          # http://localhost:5173
```

The dev server also serves `/api/sessions` from the production handler, backed by an in-memory store that empties on restart. The local admin token is `local-dev-admin-token` (override it with `DEV_ADMIN_TOKEN`). The camera works on `localhost`. A phone needs **HTTPS**, so test phones against a deployment.

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server with hot reload |
| `npm test` | 41 automated tests (`node --test`) |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve `dist/` locally |

## ☁️ Deploying to Vercel

The live site runs on Vercel, with session storage in a Neon Postgres database.

```mermaid
flowchart LR
    U[Browser] -- static app --> V[Vercel CDN]
    U -- "POST /api/sessions<br/>(gzip, opt-in only)" --> F[Vercel Function<br/>api/sessions.mjs]
    F --> N[(Neon Postgres<br/>heartglass_store)]
    C[Daily cron 03:00 UTC] --> X[api/cleanup.mjs] --> N
    A[/admin.html/] -- Bearer ADMIN_TOKEN --> F
```

1. **Import** the repo in Vercel (*Add New → Project*). `vercel.json` sets the build (`npm test && npm run build`), the security headers, the `/api/sessions/*` rewrite and the daily cleanup cron.
2. **Add storage:** *Storage → Create → Neon* (free plan), connected to the project. This sets `DATABASE_URL`. The table is created on first use.
3. **Add environment variables** (mark them *Sensitive*):
   - `ADMIN_TOKEN`: a long random string, for `/admin.html` and the admin API.
   - `CRON_SECRET`: a long random string. Vercel sends it with cron calls, and the cleanup endpoint refuses any call without it.
4. **Deploy.** Every push to `main` then deploys automatically, and pull requests get preview URLs. To deploy from the CLI: `vercel deploy --prod`.

<details>
<summary><b>🔐 Data handling checklist</b></summary>

- Saving is opt-in, and the app works fully without it. The consent text and version are stored with each session.
- `/privacy.html` states what is stored, why, for how long, and how to delete it. **Add your contact details there.**
- Raw IPs are kept in session records. The rate-limit counters only keep a hash of the IP.
- Uploads are capped at 4.4 MB and 30 per IP per hour. The admin endpoints need `ADMIN_TOKEN`, and the admin page is `noindex`.
- Each upload returns a private delete key that stays in the browser (*Your saved sessions → Delete*). Only its SHA-256 hash is stored.
- Heart-rate data linked to an IP can count as health-related personal data (for example under the EU GDPR). Check the rules where your users are.

</details>

## 🗂️ Project structure

| Path | Responsibility |
| --- | --- |
| `src/camera.js` | Camera permission and errors, torch, exposure compensation, frame callbacks, Canvas pixel capture |
| `src/signal.js` | RGB and saturation summaries, normalisation, POS, filtering, peaks, spectrum, quality checks, rolling estimator |
| `src/useMonitor.js` | React hook: sessions, 1 s rolling analysis, stall and hidden-page shutdown, exports, uploads |
| `src/diagnostics.js` | Diagnostics CSV and session summary CSV |
| `src/torchSafety.js` | 25 s torch limit, manual stop, cross-tab coordination (`BroadcastChannel`) |
| `src/deviceInfo.js` · `src/upload.js` | Device details and consented gzip uploads, page-close beacon, local delete keys |
| `src/demoStream.js` · `src/synthetic.js` | Synthetic camera stream and seeded pulse signals |
| `src/main.jsx` · `src/charts.js` · `src/style.css` | Dashboard, canvas waveform, styling |
| `server/sessions.mjs` | Storage API: validation, consent, rate limit, IP/geo capture, admin auth, owner delete, retention |
| `server/dbStore.mjs` | Key-value store on Neon Postgres |
| `api/sessions.mjs` · `api/cleanup.mjs` | Vercel Functions: the `/api/sessions` endpoint and the daily cleanup |
| `public/` | `privacy.html`, `admin.html`, icon |
| `test/` | Signal, safety, export and storage-API tests |

## 🧪 Testing

`npm test` runs 41 tests covering:

- **Rates and signal conditions:** known rates (48–180 BPM, fingertip and face), uneven frame timing, a 0.3% pulse, noise, pure-noise rejection, a flash-saturated red channel.
- **Things that should restart collection:** motion, exposure steps, clipping, missing contact.
- **Face mode:** shared-lighting flicker under POS and regions that disagree.
- **Windowing:** the 15 s / 20 s windows.
- **Exports:** diagnostics export and the frame cap, the summary log.
- **Torch:** cutoff, restart, manual stop and cross-tab behaviour.
- **Camera picker:** listing and probing cameras, opening the chosen one, and handling a camera that has gone.
- **Storage API:** consent, stored fields, gzip bodies, limits, admin auth, owner delete and 90-day cleanup.

These are **software** checks on synthetic signals. Real-world accuracy needs a comparison against a reference device, which hasn't been done.

## ⚠️ Limitations

- Torch and exposure controls depend on the phone and browser. Many desktop and iOS browsers expose neither.
- The browser can't read the phone's temperature. The 25 s limit and the manual stop are the only heat protections.
- Face mode is sensitive to motion, moving shadows, backlight and makeup, so expect it to withhold readings often.
- Hidden or backgrounded pages throttle frames, so a run stops when the page is hidden.

## 📚 References

- Scully et al., *Physiological parameter monitoring from optical recordings with a mobile phone*, IEEE TBME (2012), [PubMed 21803676](https://pubmed.ncbi.nlm.nih.gov/21803676/)
- Wang, den Brinker, Stuijk & de Haan, *Algorithmic Principles of Remote PPG* (2017), [doi:10.1109/TBME.2016.2609282](https://doi.org/10.1109/TBME.2016.2609282)
- *A calibration method for smartphone camera photoplethysmography* (2023), [Frontiers in Digital Health](https://www.frontiersin.org/journals/digital-health/articles/10.3389/fdgth.2023.1301019/full)
- [W3C MediaStream Image Capture](https://w3c.github.io/mediacapture-image/) · [MDN getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia) · [MDN requestVideoFrameCallback](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback)

## © License

**All rights reserved.** This repository is public so it can be viewed. It is not open source. Copying, modifying, redistributing, hosting, or using any part of it to train or feed AI/ML systems requires written permission. See [LICENSE](LICENSE).

<p align="center"><sub>Built from the spec in the <a href="https://illustrious-hamster-8b0969.netlify.app/">Internet Heart Rate Monitor project guide</a>, with a restyled interface and a demo mode.</sub></p>
