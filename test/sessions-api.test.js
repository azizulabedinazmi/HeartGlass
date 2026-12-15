import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { handleSessions, cleanupExpired, createMemoryStore, UPLOADS_PER_HOUR, MAX_BODY_BYTES } from '../server/sessions.mjs';

const ADMIN = 'test-admin-token-0123456789';
const NOW = Date.parse('2026-12-15T12:00:00Z');

const payload = (over = {}) => ({
  consent: { given: true, version: '2026-12-15', text: 'ok' },
  session: { mode: 'fingertip', medianBpm: 74 },
  device: { userAgent: 'test', clientHints: { model: 'CMF Phone 1' } },
  summaryCsv: 'elapsed_s,wall_clock\n1,x\n',
  diagnosticsCsv: 'kind,media_time_s\nframe,0.033\n',
  ...over,
});

function ctx(store, over = {}) {
  return { store, env: { ADMIN_TOKEN: ADMIN }, now: NOW, ip: '203.0.113.7', geo: { city: 'Dhaka', countryCode: 'BD' }, ...over };
}

const post = (body, headers = {}) => new Request('https://x.test/api/sessions', {
  method: 'POST',
  headers: { 'user-agent': 'Mozilla/5.0 test', 'accept-language': 'en', ...headers },
  body,
});
const get = (path, token = ADMIN) => new Request(`https://x.test${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

test('stores a consented session with IP, location, headers and device info', async () => {
  const store = createMemoryStore();
  const res = await handleSessions(post(JSON.stringify(payload())), ctx(store));
  assert.equal(res.status, 201);
  const { id, deleteToken, expiresAt } = await res.json();
  assert.match(id, /^2026-12-15-[0-9a-f]{8}$/);
  assert.ok(deleteToken.length > 20);
  assert.equal(expiresAt, '2027-03-15T12:00:00.000Z');

  const meta = await store.get(`sessions/${id}/meta.json`, { type: 'json' });
  assert.equal(meta.network.ip, '203.0.113.7');
  assert.equal(meta.network.geo.city, 'Dhaka');
  assert.equal(meta.network.userAgent, 'Mozilla/5.0 test');
  assert.equal(meta.device.clientHints.model, 'CMF Phone 1');
  assert.equal(meta.consent.given, true);
  assert.notEqual(meta.deleteTokenHash, deleteToken, 'only a hash of the delete token is stored');
  assert.equal(await store.get(`sessions/${id}/diagnostics.csv`, { type: 'text' }), payload().diagnosticsCsv);
});

test('accepts gzip-compressed uploads', async () => {
  const store = createMemoryStore();
  const res = await handleSessions(post(gzipSync(JSON.stringify(payload())), { 'content-type': 'application/gzip' }), ctx(store));
  assert.equal(res.status, 201);
});

test('refuses uploads without consent, malformed CSVs and oversized bodies', async () => {
  const store = createMemoryStore();
  assert.equal((await handleSessions(post(JSON.stringify(payload({ consent: { given: false } }))), ctx(store))).status, 400);
  assert.equal((await handleSessions(post(JSON.stringify(payload({ summaryCsv: 'nope' }))), ctx(store))).status, 400);
  assert.equal((await handleSessions(post('not json'), ctx(store))).status, 400);
  const big = 'x'.repeat(MAX_BODY_BYTES + 10);
  assert.equal((await handleSessions(post(big), ctx(store))).status, 413);
  assert.equal(store.size, 0);
});

test('limits uploads per IP per hour', async () => {
  const store = createMemoryStore();
  for (let i = 0; i < UPLOADS_PER_HOUR; i++) {
    assert.equal((await handleSessions(post(JSON.stringify(payload())), ctx(store))).status, 201);
  }
  assert.equal((await handleSessions(post(JSON.stringify(payload())), ctx(store))).status, 429);
  assert.equal((await handleSessions(post(JSON.stringify(payload())), ctx(store, { ip: '198.51.100.1' }))).status, 201);
});

test('listing and downloads need the admin token, and hide the delete hash', async () => {
  const store = createMemoryStore();
  const { id } = await (await handleSessions(post(JSON.stringify(payload())), ctx(store))).json();
  assert.equal((await handleSessions(get('/api/sessions', null), ctx(store))).status, 401);
  assert.equal((await handleSessions(get('/api/sessions', 'wrong-token-wrong-token'), ctx(store))).status, 401);
  assert.equal((await handleSessions(get('/api/sessions'), ctx(store, { env: {} }))).status, 503);

  const list = await (await handleSessions(get('/api/sessions'), ctx(store))).json();
  assert.equal(list.sessions.length, 1);
  assert.equal(list.sessions[0].deleteTokenHash, undefined);

  const csv = await handleSessions(get(`/api/sessions/${id}/summary.csv`), ctx(store));
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /attachment/);
  assert.equal(await csv.text(), payload().summaryCsv);
  assert.equal((await handleSessions(get(`/api/sessions/${id}/../secret`), ctx(store))).status, 404);
});

test('the owner can delete a session with its token; others cannot', async () => {
  const store = createMemoryStore();
  const { id, deleteToken } = await (await handleSessions(post(JSON.stringify(payload())), ctx(store))).json();
  const del = (token) => handleSessions(new Request(`https://x.test/api/sessions/${id}`, { method: 'DELETE', headers: { 'x-delete-token': token } }), ctx(store));
  assert.equal((await del('guess')).status, 403);
  const ok = await del(deleteToken);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).deleted, 3);
  assert.equal(await store.get(`sessions/${id}/meta.json`), null);
});

test('cleanup removes sessions past the 90-day retention', async () => {
  const store = createMemoryStore();
  await handleSessions(post(JSON.stringify(payload())), ctx(store));
  assert.equal(await cleanupExpired(store, NOW + 89 * 86_400_000), 1, 'only the stale rate-limit counter goes');
  const removed = await cleanupExpired(store, NOW + 91 * 86_400_000);
  assert.equal(removed, 3);
  assert.equal(store.size, 0);
});
