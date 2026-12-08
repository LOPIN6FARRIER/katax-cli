import type { PoolClient } from 'pg';
import { getPool } from '../infra/postgres.js';

/** Query surface shared by db() and the callback of withTransaction (returns rows). */
export interface Tx {
  query<T = unknown>(sql: string, params?: unknown[]): Promise<T>;
}

const pooled: Tx = {
  query: async <T>(sql: string, params?: unknown[]) =>
    (await getPool().query(sql, params)).rows as T,
};

/**
 * What every repository uses to run SQL: `db().query<Row[]>(sql, params)`
 * returns the rows. Backed by the pg Pool from src/infra/postgres.ts; use
 * getPool() directly for anything else (streams, LISTEN/NOTIFY, COPY).
 */
export function db(): Tx {
  return pooled;
}

/**
 * Runs `fn` inside a single transaction on a dedicated pooled client.
 * Commits on success, rolls back (and rethrows) on any error, and always
 * releases the client.
 */
export async function withTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client: PoolClient = await getPool().connect();
  try {
    await client.query('BEGIN');
    const tx: Tx = {
      query: async <R>(sql: string, params?: unknown[]) => (await client.query(sql, params)).rows as R,
    };
    const result = await fn(tx);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
