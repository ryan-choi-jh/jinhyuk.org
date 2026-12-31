/** src/admin/whoop/db.ts: one Postgres pool per running function. */

import pg from 'pg';

export function openPool(databaseUrl: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 3,
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 10_000,
  });
  // Without a listener, a dropped idle connection would crash the function.
  pool.on('error', () => {});
  return pool;
}

/** Run `sql` once per pool, however many callers arrive together. */
export function once(pool: pg.Pool, sql: string): () => Promise<unknown> {
  let ready: Promise<unknown> | null = null;
  return () => {
    ready ??= pool.query(sql).catch((error: unknown) => {
      ready = null;
      throw error;
    });
    return ready;
  };
}
