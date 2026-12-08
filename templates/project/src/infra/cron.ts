// @katax:if redis
import { randomUUID } from 'crypto';
// @katax:endif
import cron, { type ScheduledTask } from 'node-cron';
import { katax } from 'katax-service-manager';
// @katax:if redis
import { getRedis } from './redis.js';
// @katax:endif

export interface CronJob {
  /** Unique name, used in logs (and in the Redis lock key) */
  name: string;
  /** Cron expression, e.g. '0 3 * * *' (03:00 every day) */
  schedule: string;
  task: () => Promise<unknown> | unknown;
  /** IANA time zone, e.g. 'America/Mexico_City' (default: the server's) */
  timezone?: string;
  /** Also run once right after scheduling */
  runOnStart?: boolean;
  // @katax:if redis
  /**
   * Hold a Redis lock while the job runs so it runs once across PM2
   * instances. `ttlMs` must be longer than the job takes.
   * @default { ttlMs: 300_000 }
   */
  lock?: false | { ttlMs: number };
  // @katax:endif
}

const tasks = new Map<string, ScheduledTask>();
const running = new Set<Promise<void>>();
let registered = false;

/**
 * Schedules a job. A run never overlaps the previous one, errors are logged,
 * and on shutdown katax stops the schedule and waits for running jobs.
 */
export function schedule(job: CronJob): void {
  if (tasks.has(job.name)) {
    throw new Error(`Cron job '${job.name}' is already scheduled`);
  }
  if (!cron.validate(job.schedule)) {
    throw new Error(`Cron job '${job.name}': invalid schedule '${job.schedule}'`);
  }
  registerWithKatax();

  const task = cron.schedule(job.schedule, () => track(job), {
    name: job.name,
    timezone: job.timezone,
    noOverlap: true,
  });
  tasks.set(job.name, task);
  katax.logger.info({ message: `Cron job '${job.name}' scheduled (${job.schedule})` });

  if (job.runOnStart) void track(job);
}

function track(job: CronJob): Promise<void> {
  const run = execute(job).finally(() => running.delete(run));
  running.add(run);
  return run;
}

async function execute(job: CronJob): Promise<void> {
  const started = Date.now();
  try {
    const ran = await withLock(job, () => job.task());
    if (ran) {
      katax.logger.debug({ message: `Cron job '${job.name}' done`, ms: Date.now() - started });
    }
  } catch (err) {
    katax.logger.error({ message: `Cron job '${job.name}' failed`, err });
  }
}

// @katax:if redis
const RELEASE_LOCK = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

/** Runs fn only if this instance gets the lock; returns false when another instance holds it. */
async function withLock(job: CronJob, fn: () => unknown): Promise<boolean> {
  if (job.lock === false) {
    await fn();
    return true;
  }
  const redis = getRedis();
  const key = `cron:lock:${katax.appName}:${job.name}`;
  const token = randomUUID();
  const acquired = await redis.set(key, token, { NX: true, PX: job.lock?.ttlMs ?? 300_000 });
  if (acquired !== 'OK') {
    katax.logger.debug({ message: `Cron job '${job.name}' skipped: running on another instance` });
    return false;
  }
  try {
    await fn();
    return true;
  } finally {
    await redis.eval(RELEASE_LOCK, { keys: [key], arguments: [token] }).catch((err) =>
      katax.logger.warn({ message: `Cron job '${job.name}': failed to release lock`, err })
    );
  }
}
// @katax:endif
// @katax:if !redis
/**
 * Without Redis there is no cross-instance lock: keep the API on a single
 * PM2 instance, or add Redis (katax add infra redis) and regenerate this file.
 */
async function withLock(_job: CronJob, fn: () => unknown): Promise<boolean> {
  await fn();
  return true;
}
// @katax:endif

function registerWithKatax(): void {
  if (registered) return;
  registered = true;
  katax.register('cron', {
    close: async () => {
      for (const task of tasks.values()) await task.stop();
      tasks.clear();
      await Promise.allSettled([...running]);
    },
    timeoutMs: 30_000,
  });
}
