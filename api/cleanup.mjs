// Daily cron (see vercel.json): deletes sessions past their 90-day retention.
// Vercel sends `Authorization: Bearer $CRON_SECRET` with cron requests; anything else is refused.
import { cleanupExpired } from '../server/sessions.mjs';
import { createDbStore } from '../server/dbStore.mjs';

export default {
  async fetch(req) {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
      return new Response('unauthorized', { status: 401 });
    }
    const removed = await cleanupExpired(createDbStore());
    return Response.json({ removed });
  },
};
