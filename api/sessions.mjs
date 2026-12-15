// /api/sessions and /api/sessions/* (vercel.json rewrites sub-paths here as ?path=...).
import { handleSessions } from '../server/sessions.mjs';
import { createDbStore } from '../server/dbStore.mjs';

const header = (req, name) => {
  const v = req.headers.get(name);
  if (!v) return null;
  try { return decodeURIComponent(v); } catch { return v; }
};

function geoFrom(req) {
  const countryCode = header(req, 'x-vercel-ip-country');
  if (!countryCode) return null;
  const lat = Number(header(req, 'x-vercel-ip-latitude'));
  const lon = Number(header(req, 'x-vercel-ip-longitude'));
  return {
    city: header(req, 'x-vercel-ip-city'),
    subdivision: header(req, 'x-vercel-ip-country-region'),
    country: null,
    countryCode,
    timezone: header(req, 'x-vercel-ip-timezone'),
    latitude: Number.isFinite(lat) ? lat : null,
    longitude: Number.isFinite(lon) ? lon : null,
  };
}

// Restore the original /api/sessions/<id>/<file> path from the rewrite's query parameter.
function originalRequest(req) {
  const url = new URL(req.url);
  const sub = url.searchParams.get('path');
  if (!sub || url.pathname !== '/api/sessions') return req;
  url.pathname = `/api/sessions/${sub}`;
  url.searchParams.delete('path');
  return new Request(url, { method: req.method, headers: req.headers });
}

export default {
  async fetch(req) {
    return handleSessions(originalRequest(req), {
      store: createDbStore(),
      ip: req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? null,
      geo: geoFrom(req),
      env: { ADMIN_TOKEN: process.env.ADMIN_TOKEN },
      now: Date.now(),
    });
  },
};
