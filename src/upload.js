// Sends a consented session to /api/sessions and remembers the delete tokens locally.

export const CONSENT_VERSION = '2026-12-15';
export const CONSENT_TEXT =
  'Save this session to HeartGlass storage: heart-rate readings, the session and diagnostics CSV logs, ' +
  'my IP address and approximate location, and my device, browser and camera details. Deleted after 90 days.';
const SAVED_KEY = 'heartglass-saved-sessions';
const BEACON_LIMIT = 60 * 1024;

async function gzip(text) {
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).blob();
}

export function buildPayload({ session, device, summaryCsv, diagnosticsCsv, partial = false }) {
  return {
    consent: { given: true, version: CONSENT_VERSION, text: CONSENT_TEXT, at: new Date().toISOString() },
    session,
    device,
    summaryCsv,
    diagnosticsCsv,
    partial,
  };
}

// Full upload (gzip-compressed). Returns { id, deleteToken, expiresAt }.
export async function uploadSession(payload) {
  const text = JSON.stringify(payload);
  const body = (await gzip(text)) ?? text;
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'content-type': body instanceof Blob ? 'application/gzip' : 'application/json' },
    body,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? `upload failed (${res.status})`);
  remember(out, payload.session);
  return out;
}

// Best effort while the page is closing: a small payload without the diagnostics log.
export function beaconSession(payload) {
  const small = JSON.stringify({ ...payload, diagnosticsCsv: undefined, partial: true });
  if (small.length > BEACON_LIMIT || !navigator.sendBeacon) return false;
  return navigator.sendBeacon('/api/sessions', new Blob([small], { type: 'application/json' }));
}

export async function deleteSaved(id, deleteToken) {
  const res = await fetch(`/api/sessions/${id}`, { method: 'DELETE', headers: { 'x-delete-token': deleteToken } });
  if (!res.ok && res.status !== 404) throw new Error(`delete failed (${res.status})`);
  forget(id);
}

export function savedSessions() {
  try { return JSON.parse(localStorage.getItem(SAVED_KEY)) ?? []; } catch { return []; }
}

function remember({ id, deleteToken, expiresAt }, session) {
  const list = savedSessions().filter((s) => new Date(s.expiresAt) > new Date());
  list.unshift({ id, deleteToken, expiresAt, savedAt: new Date().toISOString(), mode: session?.mode, bpm: session?.lastBpm ?? null });
  localStorage.setItem(SAVED_KEY, JSON.stringify(list.slice(0, 50)));
}

function forget(id) {
  localStorage.setItem(SAVED_KEY, JSON.stringify(savedSessions().filter((s) => s.id !== id)));
}
