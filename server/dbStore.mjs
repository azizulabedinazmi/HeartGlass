// The session store on Neon Postgres (connected through the Vercel Marketplace, which sets
// DATABASE_URL). Values live in one key-value table, so the API handler stays storage-agnostic.
import { neon } from '@neondatabase/serverless';

const TABLE = 'heartglass_store';
let ready = null;

export function createDbStore(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('DATABASE_URL is not set');
  const sql = neon(url);
  ready ??= sql.query(
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
       key text PRIMARY KEY,
       value text NOT NULL,
       updated_at timestamptz NOT NULL DEFAULT now()
     )`,
  ).catch((err) => { ready = null; throw err; });

  const store = {
    async get(key, { type } = {}) {
      await ready;
      const rows = await sql.query(`SELECT value FROM ${TABLE} WHERE key = $1`, [key]);
      if (!rows.length) return null;
      return type === 'json' ? JSON.parse(rows[0].value) : rows[0].value;
    },
    async set(key, value) {
      await ready;
      await sql.query(
        `INSERT INTO ${TABLE} (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [key, String(value)],
      );
    },
    setJSON(key, value) {
      return store.set(key, JSON.stringify(value));
    },
    async list({ prefix = '' } = {}) {
      await ready;
      const rows = await sql.query(`SELECT key FROM ${TABLE} WHERE starts_with(key, $1) ORDER BY key`, [prefix]);
      return { blobs: rows.map((r) => ({ key: r.key })) };
    },
    async delete(key) {
      await ready;
      await sql.query(`DELETE FROM ${TABLE} WHERE key = $1`, [key]);
    },
  };
  return store;
}
