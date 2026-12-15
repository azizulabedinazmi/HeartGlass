// Session storage API, shared by the Vercel Function, the Vite dev server and the tests.
//
//   POST   /api/sessions                 store one consented session (gzip or plain JSON body)
//   DELETE /api/sessions/:id             delete it (owner's delete token, or admin)
//   GET    /api/sessions                 list sessions (admin)
//   GET    /api/sessions/:id/:file       download meta.json / summary.csv / diagnostics.csv (admin)
//
// `store` is a small key-value interface: get(key, {type}), set, setJSON, delete, list({prefix}).
// server/dbStore.mjs implements it on Neon Postgres; createMemoryStore() below is for dev and tests.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const CONSENT_VERSION = '2026-12-15';
export const RETENTION_DAYS = 90;
export const MAX_BODY_BYTES = 4.4 * 1024 * 1024; // Vercel rejects request bodies over 4.5 MB
export const MAX_JSON_BYTES = 40 * 1024 * 1024;
export const UPLOADS_PER_HOUR = 30;
const FILES = { 'meta.json': 'application/json', 'summary.csv': 'text/csv', 'diagnostics.csv': 'text/csv' };

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function sameSecret(a, b) {
  const x = Buffer.from(sha256(String(a)));
  const y = Buffer.from(sha256(String(b)));
  return timingSafeEqual(x, y);
}

function isAdmin(req, env) {
  const token = env.ADMIN_TOKEN;
  if (!token || token.length < 16) return false;
  const auth = req.headers.get('authorization') ?? '';
  return auth.startsWith('Bearer ') && sameSecret(auth.slice(7), token);
}

async function readBody(req) {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) throw Object.assign(new Error('payload too large'), { status: 413 });
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length > MAX_BODY_BYTES) throw Object.assign(new Error('payload too large'), { status: 413 });
  const gz = raw[0] === 0x1f && raw[1] === 0x8b;
  const text = gz ? gunzipSync(raw, { maxOutputLength: MAX_JSON_BYTES }).toString('utf8') : raw.toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('body is not valid JSON'), { status: 400 });
  }
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

// Count uploads per IP per hour (stored as a hash, not the raw IP).
async function rateLimited(store, ip, now) {
  const bucket = `ratelimit/${sha256(ip || 'unknown').slice(0, 24)}/${Math.floor(now / 3_600_000)}`;
  const count = (await store.get(bucket, { type: 'json' }))?.count ?? 0;
  if (count >= UPLOADS_PER_HOUR) return true;
  await store.setJSON(bucket, { count: count + 1, expiresAt: new Date(now + 7_200_000).toISOString() });
  return false;
}

async function createSession(req, ctx) {
  const { store, now } = ctx;
  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    return json(err.status ?? 400, { error: err.message });
  }
  if (body?.consent?.given !== true) return json(400, { error: 'consent required' });
  if (typeof body.summaryCsv !== 'string' || !body.summaryCsv.startsWith('elapsed_s,')) return json(400, { error: 'summaryCsv missing' });
  if (body.diagnosticsCsv !== undefined && (typeof body.diagnosticsCsv !== 'string' || !body.diagnosticsCsv.startsWith('kind,'))) {
    return json(400, { error: 'diagnosticsCsv malformed' });
  }
  if (await rateLimited(store, ctx.ip, now)) return json(429, { error: 'too many uploads, try again later' });

  const id = `${new Date(now).toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
  const deleteToken = randomBytes(24).toString('base64url');
  const h = req.headers;
  const meta = {
    id,
    receivedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + RETENTION_DAYS * 86_400_000).toISOString(),
    network: {
      ip: ctx.ip ?? null,
      geo: ctx.geo ?? null,
      userAgent: str(h.get('user-agent'), 512),
      acceptLanguage: str(h.get('accept-language'), 256),
      secChUa: str(h.get('sec-ch-ua'), 256),
      secChUaPlatform: str(h.get('sec-ch-ua-platform'), 64),
      secChUaMobile: str(h.get('sec-ch-ua-mobile'), 8),
    },
    consent: { ...body.consent, serverVersion: CONSENT_VERSION },
    session: body.session ?? {},
    device: body.device ?? {},
    sizes: { summaryBytes: body.summaryCsv.length, diagnosticsBytes: body.diagnosticsCsv?.length ?? 0 },
    partial: Boolean(body.partial),
    deleteTokenHash: sha256(deleteToken),
  };

  await store.set(`sessions/${id}/summary.csv`, body.summaryCsv);
  if (body.diagnosticsCsv) await store.set(`sessions/${id}/diagnostics.csv`, body.diagnosticsCsv);
  await store.setJSON(`sessions/${id}/meta.json`, meta);
  return json(201, { id, deleteToken, expiresAt: meta.expiresAt });
}

async function deleteSession(store, id) {
  const { blobs } = await store.list({ prefix: `sessions/${id}/` });
  await Promise.all(blobs.map((b) => store.delete(b.key)));
  return blobs.length;
}

async function listSessions(store) {
  const { blobs } = await store.list({ prefix: 'sessions/' });
  const metas = await Promise.all(
    blobs.filter((b) => b.key.endsWith('/meta.json')).map((b) => store.get(b.key, { type: 'json' })),
  );
  return metas.filter(Boolean).map(({ deleteTokenHash, ...m }) => m).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}

export async function handleSessions(req, ctx) {
  const { store, env = {} } = ctx;
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/sessions\/?/, '').split('/').filter(Boolean);
  const id = parts[0];
  if (id && !/^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/.test(id)) return json(404, { error: 'not found' });

  try {
    if (req.method === 'POST' && !id) return await createSession(req, ctx);

    if (req.method === 'DELETE' && id && parts.length === 1) {
      const meta = await store.get(`sessions/${id}/meta.json`, { type: 'json' });
      if (!meta) return json(404, { error: 'not found' });
      const token = req.headers.get('x-delete-token');
      const owner = token && sameSecret(sha256(token), meta.deleteTokenHash);
      if (!owner && !isAdmin(req, env)) return json(403, { error: 'forbidden' });
      return json(200, { deleted: await deleteSession(store, id) });
    }

    if (req.method === 'GET') {
      if (!env.ADMIN_TOKEN) return json(503, { error: 'admin access is not configured (set ADMIN_TOKEN)' });
      if (!isAdmin(req, env)) return json(401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' });
      if (!id) return json(200, { sessions: await listSessions(store) });
      const file = parts[1];
      if (!FILES[file]) return json(404, { error: 'not found' });
      let data = await store.get(`sessions/${id}/${file}`, { type: 'text' });
      if (data === null) return json(404, { error: 'not found' });
      if (file === 'meta.json') {
        const { deleteTokenHash, ...rest } = JSON.parse(data);
        data = JSON.stringify(rest, null, 2);
      }
      return new Response(data, {
        headers: { 'content-type': FILES[file], 'content-disposition': `attachment; filename="heartglass-${id}-${file}"`, 'cache-control': 'no-store' },
      });
    }
  } catch (err) {
    return json(500, { error: 'server error', detail: String(err?.message ?? err).slice(0, 200) });
  }
  return json(405, { error: 'method not allowed' });
}

// Delete sessions past their retention date and stale rate-limit counters.
export async function cleanupExpired(store, now = Date.now()) {
  let removed = 0;
  const { blobs } = await store.list({ prefix: 'sessions/' });
  for (const b of blobs.filter((x) => x.key.endsWith('/meta.json'))) {
    const meta = await store.get(b.key, { type: 'json' });
    if (meta && Date.parse(meta.expiresAt) < now) {
      removed += await deleteSession(store, meta.id);
    }
  }
  const limits = await store.list({ prefix: 'ratelimit/' });
  for (const b of limits.blobs) {
    const v = await store.get(b.key, { type: 'json' });
    if (!v || Date.parse(v.expiresAt) < now) { await store.delete(b.key); removed++; }
  }
  return removed;
}

// In-memory store with the same API, for local development and tests.
export function createMemoryStore() {
  const m = new Map();
  return {
    async get(key, { type } = {}) {
      if (!m.has(key)) return null;
      const v = m.get(key);
      return type === 'json' ? JSON.parse(v) : v;
    },
    async set(key, value) { m.set(key, typeof value === 'string' ? value : String(value)); },
    async setJSON(key, value) { m.set(key, JSON.stringify(value)); },
    async delete(key) { m.delete(key); },
    async list({ prefix = '' } = {}) { return { blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
    get size() { return m.size; },
  };
}
