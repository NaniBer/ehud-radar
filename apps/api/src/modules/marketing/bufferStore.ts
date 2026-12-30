import type { Pool } from 'pg';
import type { BufferReport, BufferStore } from './buffer.js';
import { recordEvent } from './events.js';

type Connected = Extract<BufferReport, { status: 'connected' }>;

// The team works in Addis Ababa, so a "day" is an Addis Ababa calendar day. Syncing again the same day replaces that day's row.
const addisDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date(iso));

export function createBufferStore(pool: Pool): BufferStore {
  return {
    async save(report) {
      const takenOn = addisDay(report.fetchedAt);
      const result = await pool.query<{ inserted: boolean }>(
        `INSERT INTO buffer_report_snapshots (taken_on, fetched_at, report) VALUES ($1, $2, $3)
         ON CONFLICT (taken_on) DO UPDATE SET fetched_at = EXCLUDED.fetched_at, report = EXCLUDED.report, source = 'live', rebuilt_at = NULL
         RETURNING (xmax = 0) AS inserted`,
        [takenOn, report.fetchedAt, JSON.stringify(report)]);
      await recordEvent(pool, { kind: 'snapshot_saved', subject: takenOn,
        detail: `${result.rows[0]?.inserted ? 'First snapshot of the day' : 'Replaced the earlier snapshot of the day'}: ${report.totals.posts} posts, reach ${report.totals.reach}.` });
    },
    async failed(reason) {
      await recordEvent(pool, { kind: 'snapshot_failed', subject: addisDay(new Date().toISOString()), detail: reason });
    },
    async latest() {
      const result = await pool.query<{ report: Connected }>("SELECT report FROM buffer_report_snapshots WHERE source = 'live' ORDER BY taken_on DESC LIMIT 1");
      return result.rows[0]?.report ?? null;
    },
  };
}

export type BufferHistoryRow = {
  takenOn: string; source: 'live' | 'rebuilt'; posts: number; reach: number; reactions: number; comments: number; shares: number;
  medianReach: number | null; medianEngagementRate: number | null;
  last30: { posts: number; reactions: number; comments: number; engagementRate: number | null } | null;
};

// One small row per saved day, so the page never has to download whole reports.
export async function readBufferHistory(pool: Pool, limit = 365): Promise<BufferHistoryRow[]> {
  const result = await pool.query<{ taken_on: string; source: 'live' | 'rebuilt'; report: Connected }>(
    `SELECT TO_CHAR(taken_on, 'YYYY-MM-DD') AS taken_on, source, report FROM buffer_report_snapshots ORDER BY taken_on DESC LIMIT $1`, [limit]);
  return result.rows.map(({ taken_on, source, report }) => ({
    takenOn: taken_on, source, posts: report.totals.posts, reach: report.totals.reach, reactions: report.totals.reactions,
    comments: report.totals.comments, shares: report.totals.shares,
    medianReach: report.totals.medianReach, medianEngagementRate: report.totals.medianEngagementRate,
    last30: report.last30 ? { posts: report.last30.posts, reactions: report.last30.reactions, comments: report.last30.comments, engagementRate: report.last30.engagementRate } : null,
  }));
}

// Saves a rebuilt day only if that day has no snapshot at all, so a real snapshot is never replaced. Rebuilt rows are marked.
export async function saveRebuiltSnapshot(pool: Pool, report: Connected): Promise<'saved' | 'exists'> {
  const takenOn = addisDay(report.fetchedAt);
  const result = await pool.query(
    `INSERT INTO buffer_report_snapshots (taken_on, fetched_at, report, source, rebuilt_at) VALUES ($1, $2, $3, 'rebuilt', NOW())
     ON CONFLICT (taken_on) DO NOTHING`, [takenOn, report.fetchedAt, JSON.stringify(report)]);
  if (!result.rowCount) return 'exists';
  await recordEvent(pool, { kind: 'note', subject: takenOn, actor: 'rebuild-script',
    detail: `Rebuilt Buffer snapshot (an estimate, not a real daily snapshot): ${report.totals.posts} posts, reach ${report.totals.reach}.` });
  return 'saved';
}
