// Rebuilds missing daily Buffer snapshots from the posts Buffer holds now. Run on the server:
//   docker compose exec -T api node dist/scripts/rebuildSnapshots.js --from 2026-12-24 --to 2026-12-29          (dry run)
//   docker compose exec -T api node dist/scripts/rebuildSnapshots.js --from 2026-12-24 --to 2026-12-29 --save   (writes)
// Only days with no snapshot are written. A day that already has a snapshot is skipped and never replaced.
import { openDatabase, migrateDatabase } from '../db/database.js';
import { createBufferAnalytics } from '../modules/marketing/buffer.js';
import { saveRebuiltSnapshot } from '../modules/marketing/bufferStore.js';

const addisToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date());
const isDay = (value: string | undefined): value is string => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

function daysBetween(from: string, to: string) {
  const days: string[] = [];
  for (let date = new Date(`${from}T00:00:00Z`); date <= new Date(`${to}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + 1)) days.push(date.toISOString().slice(0, 10));
  return days;
}

async function main() {
  const args = process.argv.slice(2);
  const value = (name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
  const from = value('--from'); const to = value('--to'); const save = args.includes('--save');
  if (!isDay(from) || !isDay(to) || from > to) throw new Error('Use --from YYYY-MM-DD and --to YYYY-MM-DD, with from on or before to.');
  if (to >= addisToday()) throw new Error('Only finished days can be rebuilt. Today is still being saved normally.');
  const days = daysBetween(from, to);
  if (days.length > 31) throw new Error('Rebuild at most 31 days at a time.');
  const apiKey = process.env.BUFFER_API_KEY; const databaseUrl = process.env.DATABASE_URL;
  if (!apiKey || !databaseUrl) throw new Error('BUFFER_API_KEY and DATABASE_URL must be set.');
  const pool = openDatabase(databaseUrl);
  try {
    await migrateDatabase(pool);
    const existing = new Set((await pool.query<{ d: string }>("SELECT TO_CHAR(taken_on, 'YYYY-MM-DD') AS d FROM buffer_report_snapshots WHERE taken_on = ANY($1::date[])", [days])).rows.map((row) => row.d));
    const missing = days.filter((day) => !existing.has(day));
    for (const day of days.filter((day) => existing.has(day))) console.log(`${day}: already has a snapshot, skipped`);
    if (!missing.length) { console.log('Nothing to rebuild.'); return; }
    const buffer = createBufferAnalytics({ apiKey });
    const rebuilt = await buffer.reconstruct!(missing);
    for (const { day, report } of rebuilt) {
      if (!save) { console.log(`${day}: would save a rebuilt estimate (${report.totals.posts} posts, reach ${report.totals.reach})`); continue; }
      const outcome = await saveRebuiltSnapshot(pool, report);
      console.log(`${day}: ${outcome === 'saved' ? `saved as a rebuilt estimate (${report.totals.posts} posts, reach ${report.totals.reach})` : 'a snapshot appeared meanwhile, skipped'}`);
    }
    if (!save) console.log('Dry run only. Add --save to write these rows.');
  } finally { await pool.end(); }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : 'Rebuild failed.'); process.exitCode = 1; });
