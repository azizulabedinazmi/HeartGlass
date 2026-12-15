// Flashlight (torch) safety: a hard time limit per run, a manual "too warm" stop,
// and coordination so only one tab at a time keeps the torch on.

export const TORCH_LIMIT_MS = 25_000;
export const TORCH_CHANNEL = 'ihrm-torch';

export function openTorchChannel() {
  return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(TORCH_CHANNEL);
}

export function createTorchGuard({
  limitMs = TORCH_LIMIT_MS,
  onCutoff = () => {},
  now = () => Date.now(),
  timers = globalThis,
  channel = null,
  tabId = Math.random().toString(36).slice(2),
} = {}) {
  let active = false;
  let startedAt = 0;
  let timer = null;
  let lastStop = null;

  const clear = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };

  const cut = (reason) => {
    if (!active) return;
    clear();
    active = false;
    lastStop = reason;
    onCutoff(reason);
  };

  const onMessage = (event) => {
    const msg = event?.data ?? event;
    if (msg?.type === 'torch-claim' && msg.tabId !== tabId) cut('another tab started the flashlight');
  };
  if (channel) channel.addEventListener?.('message', onMessage);

  return {
    get active() { return active; },
    get lastStop() { return lastStop; },
    // Starting again right after a cutoff is allowed: each run gets a fresh time limit.
    start() {
      clear();
      active = true;
      startedAt = now();
      lastStop = null;
      timer = timers.setTimeout(() => cut('time limit'), limitMs);
      channel?.postMessage({ type: 'torch-claim', tabId });
    },
    stop(reason = 'stopped') {
      if (!active) return;
      clear();
      active = false;
      lastStop = reason;
    },
    tooWarm() { cut('too warm'); },
    remainingMs() {
      return active ? Math.max(0, limitMs - (now() - startedAt)) : 0;
    },
    dispose() {
      clear();
      active = false;
      channel?.removeEventListener?.('message', onMessage);
    },
  };
}
