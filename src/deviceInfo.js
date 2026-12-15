// Device, browser and camera details attached to a consented upload.

export async function collectDeviceInfo(track) {
  const nav = navigator;
  const info = {
    collectedAt: new Date().toISOString(),
    userAgent: nav.userAgent,
    platform: nav.platform ?? null,
    languages: [...(nav.languages ?? [nav.language])],
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    timezoneOffsetMin: new Date().getTimezoneOffset(),
    hardwareConcurrency: nav.hardwareConcurrency ?? null,
    deviceMemoryGb: nav.deviceMemory ?? null,
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    screen: {
      width: screen.width,
      height: screen.height,
      availWidth: screen.availWidth,
      availHeight: screen.availHeight,
      pixelRatio: window.devicePixelRatio,
      colorDepth: screen.colorDepth,
      orientation: screen.orientation?.type ?? null,
    },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    connection: nav.connection
      ? { effectiveType: nav.connection.effectiveType, downlinkMbps: nav.connection.downlink, rttMs: nav.connection.rtt, saveData: nav.connection.saveData }
      : null,
    browserFeatures: {
      requestVideoFrameCallback: 'requestVideoFrameCallback' in HTMLVideoElement.prototype,
      broadcastChannel: typeof BroadcastChannel !== 'undefined',
      compressionStream: typeof CompressionStream !== 'undefined',
    },
    clientHints: null,
    camera: null,
  };

  // Chromium client hints: phone model, OS version, full browser versions.
  if (nav.userAgentData) {
    info.clientHints = { mobile: nav.userAgentData.mobile, platform: nav.userAgentData.platform, brands: nav.userAgentData.brands };
    try {
      Object.assign(info.clientHints, await nav.userAgentData.getHighEntropyValues(
        ['model', 'platformVersion', 'architecture', 'bitness', 'fullVersionList', 'formFactors'],
      ));
    } catch { /* not granted */ }
  }

  if (track) {
    info.camera = {
      label: track.label || null,
      settings: safe(() => track.getSettings()),
      capabilities: safe(() => serializable(track.getCapabilities?.())),
    };
  }
  return info;
}

const safe = (fn) => { try { return fn() ?? null; } catch { return null; } };
const serializable = (o) => (o ? JSON.parse(JSON.stringify(o)) : null);
