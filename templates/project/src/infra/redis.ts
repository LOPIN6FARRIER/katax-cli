import { createClient } from 'redis';
import { katax } from 'katax-service-manager';

export type RedisClient = ReturnType<typeof createClient>;

let client: RedisClient | null = null;

/**
 * Creates the Redis client, connects it and registers it with katax (closed
 * on shutdown, reported by /api/health). Call once at startup, after
 * katax.init().
 *
 * Use this client for regular commands. Blocking commands (XREAD/XREADGROUP
 * BLOCK, BLPOP...) need their own connection: client.duplicate().
 */
export async function connectRedis(): Promise<RedisClient> {
  if (client) return client;

  const password = katax.env('REDIS_PASSWORD', '');
  const created = createClient({
    socket: {
      host: katax.env('REDIS_HOST', 'localhost'),
      port: katax.env('REDIS_PORT', 6379),
      reconnectStrategy: (retries) => Math.min(retries * 100, 3000),
    },
    password: password || undefined,
    database: katax.env('REDIS_DB', 0),
  });

  // Without a listener, a lost connection crashes the process.
  created.on('error', (err) => katax.logger.error({ message: 'Redis client error', err }));

  await created.connect();

  katax.register('redis', {
    close: async () => {
      await created.quit();
    },
    health: async () => {
      await created.ping();
    },
  });

  client = created;
  katax.logger.info({ message: 'Redis connected' });
  return created;
}

/** The client created by connectRedis(). */
export function getRedis(): RedisClient {
  if (!client) {
    throw new Error('Redis is not connected: call connectRedis() at startup');
  }
  return client;
}
