import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { handleSessions, createMemoryStore } from './server/sessions.mjs';

// Local stand-in for the Vercel Function: same handler, in-memory store.
// Sessions vanish when the dev server restarts. Admin token: DEV_ADMIN_TOKEN or the default below.
function localSessionsApi() {
  const store = createMemoryStore();
  const env = { ADMIN_TOKEN: process.env.DEV_ADMIN_TOKEN || 'local-dev-admin-token' };
  return {
    name: 'heartglass-local-sessions-api',
    configureServer(server) {
      server.middlewares.use('/api/sessions', async (req, res) => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        const request = new Request(`http://localhost${req.originalUrl}`, {
          method: req.method,
          headers: req.headers,
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
        });
        const response = await handleSessions(request, {
          store, env, now: Date.now(),
          ip: req.socket.remoteAddress,
          geo: { city: 'Localhost', country: 'Development', countryCode: 'XX', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        });
        res.statusCode = response.status;
        response.headers.forEach((v, k) => res.setHeader(k, v));
        res.end(Buffer.from(await response.arrayBuffer()));
      });
    },
  };
}

export default defineConfig({
  base: process.env.BASE_PATH || '/',
  plugins: [react(), localSessionsApi()],
});
