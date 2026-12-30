import type { Pool } from 'pg';

// The activity log. Radar writes to it itself, and a database trigger records follower count changes, so a change
// made straight in the database is logged too. Writing a log line must never break the work it describes.
export const eventKinds = [
  'snapshot_saved', 'snapshot_failed', 'follower_added', 'follower_changed', 'follower_removed',
  'api_started', 'outage', 'database_outage', 'note',
] as const;
export type EventKind = typeof eventKinds[number];

export type RadarEvent = {
  id: number; at: string; kind: string; subject: string; oldValue: string | null; newValue: string | null; actor: string; detail: string;
};

export async function recordEvent(pool: Pool, event: { kind: EventKind; subject?: string; oldValue?: string | null; newValue?: string | null; actor?: string; detail?: string }) {
  try {
    await pool.query(
      `INSERT INTO radar_events (kind, subject, old_value, new_value, actor, detail) VALUES ($1, $2, $3, $4, $5, $6)`,
      [event.kind, event.subject ?? '', event.oldValue ?? null, event.newValue ?? null, event.actor ?? 'radar-api', (event.detail ?? '').slice(0, 500)]);
  } catch { /* A log line is never worth failing for. */ }
}

export async function readEvents(pool: Pool, options: { limit: number; kind?: EventKind }): Promise<RadarEvent[]> {
  const result = await pool.query<{ id: string; at: Date; kind: string; subject: string; old_value: string | null; new_value: string | null; actor: string; detail: string }>(
    `SELECT id, at, kind, subject, old_value, new_value, actor, detail FROM radar_events
      WHERE ($1::text IS NULL OR kind = $1) ORDER BY at DESC, id DESC LIMIT $2`, [options.kind ?? null, options.limit]);
  return result.rows.map((row) => ({
    id: Number(row.id), at: new Date(row.at).toISOString(), kind: row.kind, subject: row.subject,
    oldValue: row.old_value, newValue: row.new_value, actor: row.actor, detail: row.detail,
  }));
}

// A snapshot is overdue when the newest one is older than this. The sync runs every 6 hours, so 30 hours means several misses.
export const SNAPSHOT_OVERDUE_HOURS = 30;

export async function snapshotStatus(pool: Pool, now = new Date()) {
  const result = await pool.query<{ taken_on: string; fetched_at: Date }>(
    `SELECT TO_CHAR(taken_on, 'YYYY-MM-DD') AS taken_on, fetched_at FROM buffer_report_snapshots WHERE source = 'live' ORDER BY fetched_at DESC LIMIT 1`);
  const row = result.rows[0];
  if (!row) return { takenOn: null, fetchedAt: null, hoursAgo: null, overdue: true };
  const hoursAgo = Math.round((now.getTime() - new Date(row.fetched_at).getTime()) / 360_000) / 10;
  return { takenOn: row.taken_on, fetchedAt: new Date(row.fetched_at).toISOString(), hoursAgo, overdue: hoursAgo > SNAPSHOT_OVERDUE_HOURS };
}
