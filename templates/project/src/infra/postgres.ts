import pg from 'pg';
import { katax } from 'katax-service-manager';

let pool: pg.Pool | null = null;

/**
 * Creates the PostgreSQL pool, checks it with `SELECT 1` and registers it with
 * katax (closed on shutdown, reported by /api/health). Call once at startup,
 * after katax.init().
 */
export async function connectPostgres(): Promise<pg.Pool> {
  if (pool) return pool;

  const created = new pg.Pool({
    host: katax.envRequired('DB_HOST'),
    port: katax.env('DB_PORT', 5432),
    database: katax.envRequired('DB_NAME'),
    user: katax.envRequired('DB_USER'),
    password: katax.envRequired('DB_PASSWORD'),
    max: katax.env('DB_POOL_MAX', 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  // Without a listener, an idle client dropped by the server crashes the process.
  created.on('error', (err) => katax.logger.error({ message: 'PostgreSQL pool error', err }));

  await created.query('SELECT 1');

  katax.register('postgres', {
    close: () => created.end(),
    health: async () => {
      await created.query('SELECT 1');
    },
  });

  pool = created;
  katax.logger.info({ message: 'PostgreSQL connected' });
  return created;
}

/** The pool created by connectPostgres(). Repositories use db() from shared/db.ts. */
export function getPool(): pg.Pool {
  if (!pool) {
    throw new Error('PostgreSQL is not connected: call connectPostgres() at startup');
  }
  return pool;
}
