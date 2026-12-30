import type { Pool } from 'pg';
import { recordEvent } from './events.js';

// Radar cannot log its own death, so it writes a heartbeat every minute. The next start (or the next successful
// heartbeat after the database was unreachable) reads the gap and logs when it was down and for how long.
export const HEARTBEAT_MS = 60_000;
export const OUTAGE_AFTER_MS = 5 * 60_000;

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
const beat = (pool: Pool) => pool.query(
  `INSERT INTO radar_heartbeat (id, beat_at) VALUES (1, NOW()) ON CONFLICT (id) DO UPDATE SET beat_at = NOW()`);

export async function recordStart(pool: Pool, now: () => Date = () => new Date()) {
  const previous = await pool.query<{ beat_at: Date }>('SELECT beat_at FROM radar_heartbeat WHERE id = 1').then((r) => r.rows[0]?.beat_at, () => undefined);
  const at = now();
  if (previous) {
    const gap = at.getTime() - new Date(previous).getTime();
    if (gap > OUTAGE_AFTER_MS) {
      await recordEvent(pool, { kind: 'outage', subject: 'Radar API', oldValue: new Date(previous).toISOString(), newValue: at.toISOString(),
        detail: `Radar was not running, or could not reach its database, for about ${minutes(gap)} minutes (from the last heartbeat to this start).` });
    }
  }
  await recordEvent(pool, { kind: 'api_started', subject: 'Radar API', detail: previous
    ? `Last heartbeat was ${minutes(at.getTime() - new Date(previous).getTime())} minutes before this start.` : 'First start with the activity log.' });
  await beat(pool).catch(() => undefined);
}

export function startHeartbeat(pool: Pool, options: { intervalMs?: number; now?: () => Date } = {}) {
  const now = options.now ?? (() => new Date());
  let downSince: Date | null = null;
  async function tick() {
    try {
      await beat(pool);
      if (downSince) {
        const back = now();
        await recordEvent(pool, { kind: 'database_outage', subject: 'Radar database', oldValue: downSince.toISOString(), newValue: back.toISOString(),
          detail: `The database could not be reached for about ${minutes(back.getTime() - downSince.getTime())} minutes while Radar kept running.` });
        downSince = null;
      }
    } catch { downSince ??= now(); }
  }
  const timer = setInterval(() => void tick(), options.intervalMs ?? HEARTBEAT_MS);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}
