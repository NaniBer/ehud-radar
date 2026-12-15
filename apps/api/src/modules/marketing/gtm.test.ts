import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addUtcDays, createGtmClient, createGtmSignups, createGtmUsage, createNotConnectedUsage, GtmError } from './gtm.js';

const KEY = 'gtm_secret_value';
const metric = (value: number, previous: number, change_pct: number | null) => ({ value, previous, change_pct });

// Answers shaped like the real service. `signups` for one day returns that day; for a range, a summary and one entry per day.
function fakeService(options: { status?: number; body?: unknown; launch?: string } = {}) {
  const launch = options.launch ?? '2025-12-17';
  const calls: { url: string; auth: string | null }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input); calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
    if (options.status && options.status !== 200) return new Response('{}', { status: options.status });
    if (options.body !== undefined) return new Response(JSON.stringify(options.body));
    const [, path, from, to] = /gtm\/(signups|usage)\?from=([\d-]+)&to=([\d-]+)/.exec(url)!;
    const days: string[] = []; for (let d = from!; d <= to!; d = addUtcDays(d, 1)) days.push(d);
    const previousTo = addUtcDays(from!, -1), previousFrom = addUtcDays(from!, -days.length);
    const base = { from, to, previous_from: previousFrom, previous_to: previousTo, includes_partial_day: false };
    // Two sign-ups a day from the launch date on, none before it.
    const count = (date: string) => date >= launch ? 2 : 0;
    if (path === 'signups') return new Response(JSON.stringify({ status: 'success', data: { ...base, report: 'signups',
      summary: { signups: metric(days.reduce((sum, date) => sum + count(date), 0), days.length, 100) },
      days: days.map((date) => ({ date, partial: false, signups: metric(count(date), 1, 100) })) } }));
    return new Response(JSON.stringify({ status: 'success', data: { ...base, report: 'usage',
      summary: { active_users: metric(9, 8, 12.5), generations: metric(53, 223, -76.2), credits_used: metric(38125, 114134, -66.6),
        actions_by_type: { chat_message: metric(21, 40, -47.5), image_generation: metric(38, 100, -62), video_generation: metric(11, 50, -78) } },
      days: days.map((date) => ({ date, partial: false, active_users: metric(9, 8, 12.5), generations: metric(53, 223, -76.2),
        credits_used: metric(38125, 114134, -66.6), actions_by_type: { chat_message: 21, image_generation: 38 } })) } }));
  };
  return { fetcher, calls };
}
const now = () => new Date('2026-12-15T10:00:00Z');

test('the client sends the key only as a Bearer header and reads signups and usage', async () => {
  const { fetcher, calls } = fakeService();
  const client = createGtmClient({ apiKey: KEY, fetcher });
  const signups = await client.signups('2026-12-08', '2026-12-14');
  assert.equal(signups.summary.value, 14);
  assert.equal(signups.days.length, 7);
  const usage = await client.usage('2026-12-08', '2026-12-14');
  assert.deepEqual(usage.summary.actionsByType.map((row) => row.action), ['image_generation', 'chat_message', 'video_generation'], 'busiest action first');
  assert.equal(usage.summary.generations.changePct, -76.2);
  for (const call of calls) {
    assert.equal(call.auth, `Bearer ${KEY}`);
    assert.ok(!call.url.includes(KEY), 'the key must never be in the URL');
  }
});

test('answers are cached for five minutes and concurrent identical requests share one call', async () => {
  const { fetcher, calls } = fakeService();
  const client = createGtmClient({ apiKey: KEY, fetcher });
  await Promise.all([client.signups('2026-12-01', '2026-12-07'), client.signups('2026-12-01', '2026-12-07')]);
  await client.signups('2026-12-01', '2026-12-07');
  assert.equal(calls.length, 1);
  await client.signups('2026-12-02', '2026-12-07');
  assert.equal(calls.length, 2, 'a different range is a different request');
});

test('errors are plain messages that never contain the key', async () => {
  for (const [status, text] of [[401, /did not accept the API key/], [429, /busy/], [400, /dates/], [500, /problem/]] as const) {
    const client = createGtmClient({ apiKey: KEY, fetcher: fakeService({ status }).fetcher });
    await assert.rejects(client.signups('2026-12-01', '2026-12-07'), (error: Error) => error instanceof GtmError && text.test(error.message) && !error.message.includes(KEY));
  }
  const offline = createGtmClient({ apiKey: KEY, fetcher: async () => { throw new Error(`connect failed ${KEY}`); } });
  await assert.rejects(offline.usage('2026-12-01', '2026-12-07'), (error: Error) => /Could not reach/.test(error.message) && !error.message.includes(KEY));
  const odd = createGtmClient({ apiKey: KEY, fetcher: fakeService({ body: { status: 'success', data: { nonsense: true } } }).fetcher });
  await assert.rejects(odd.signups('2026-12-01', '2026-12-07'), /does not understand/);
});

test('the signups report covers 30 finished UTC days, adds today so far, and does not invent payment, country or source numbers', async () => {
  const { fetcher, calls } = fakeService();
  const report = await createGtmSignups(createGtmClient({ apiKey: KEY, fetcher }), { now }).report();
  assert.equal(report.status, 'connected');
  assert.equal(report.window?.from, '2026-11-15');
  assert.equal(report.window?.to, '2026-12-14', 'ends yesterday so a day still growing is never mixed in');
  assert.equal(report.window?.previousTo, '2026-11-14');
  assert.equal(report.window?.todaySoFar.date, '2026-12-15');
  assert.equal(report.total, 60);
  assert.equal(report.daily.length, 30);
  assert.equal(report.paying, null); assert.equal(report.ethiopia, null); assert.equal(report.international, null);
  assert.deepEqual(report.sources, []);
  assert.ok(report.allTime, 'the history is added');
  assert.equal(calls.filter((call) => /from=2026-11-15&to=2026-12-14|from=2026-12-15&to=2026-12-15/.test(call.url)).length, 2);
});

test('when the service fails the last good sign-ups are kept and marked old; with none saved the report says error', async () => {
  let fail = false; const healthy = fakeService().fetcher;
  const fetcher: typeof fetch = async (input, init) => fail ? new Response('{}', { status: 500 }) : healthy(input, init);
  const provider = createGtmSignups(createGtmClient({ apiKey: KEY, fetcher, cacheMs: 0 }), { now });
  fail = true;
  const first = await provider.report();
  assert.equal(first.status, 'error'); assert.equal(first.total, null);
  fail = false;
  assert.equal((await provider.report()).status, 'connected');
  fail = true;
  const kept = await provider.report();
  assert.equal(kept.status, 'connected'); assert.equal(kept.total, 60); assert.match(kept.stale ?? '', /problem/);
});

test('usage report asks for finished days only and falls back to the last good copy', async () => {
  const { fetcher, calls } = fakeService();
  const provider = createGtmUsage(createGtmClient({ apiKey: KEY, fetcher, cacheMs: 0 }), { now });
  const week = await provider.report(7);
  assert.equal(week.status, 'connected');
  if (week.status === 'connected') {
    assert.equal(week.to, '2026-12-14'); assert.equal(week.from, '2026-12-08'); assert.equal(week.windowDays, 7);
    assert.equal(week.summary.activeUsers.value, 9);
  }
  assert.match(calls.at(-1)!.url, /from=2026-12-08&to=2026-12-14/);
  const broken = createGtmUsage(createGtmClient({ apiKey: KEY, fetcher: fakeService({ status: 401 }).fetcher }), { now });
  assert.deepEqual(await broken.report(7), { status: 'error', message: 'The sign-ups and usage service did not accept the API key.' });
  assert.equal((await createNotConnectedUsage().report(7)).status, 'not_connected');
});

test('the all-time total adds up every finished day since the first sign-up, with a month-by-month history', async () => {
  const { fetcher, calls } = fakeService({ launch: '2025-12-17' });
  const report = await createGtmSignups(createGtmClient({ apiKey: KEY, fetcher }), { now }).report();
  const days = (Date.UTC(2026, 11, 14) - Date.UTC(2025, 11, 17)) / 86_400_000 + 1;
  assert.equal(report.allTime?.total, days * 2);
  assert.equal(report.allTime?.since, '2025-12-17');
  assert.equal(report.allTime?.through, '2026-12-14', 'today is not counted because it is still growing');
  assert.deepEqual(report.allTime?.monthly[0], { month: '2025-12', count: 30 });
  assert.deepEqual(report.allTime?.monthly.at(-1), { month: '2026-12', count: 28 });
  assert.equal(report.allTime?.monthly.reduce((sum, row) => sum + row.count, 0), report.allTime?.total);
  // One busy year, then one quiet year to prove nothing came before. No endless walking back.
  assert.ok(calls.length <= 5, `expected few calls, made ${calls.length}`);
  assert.ok(calls.every((call) => !/from=(19|200[0-9]|2019)/.test(call.url)), 'never asks for dates before the service starts');
});

test('a quiet history gives a zero total, and a failing history never breaks the 30-day numbers', async () => {
  const none = await createGtmSignups(createGtmClient({ apiKey: KEY, fetcher: fakeService({ launch: '2030-01-01' }).fetcher }), { now }).report();
  assert.equal(none.allTime?.total, 0);
  const healthy = fakeService().fetcher;
  const longRangesFail: typeof fetch = async (input, init) => {
    const [, from, to] = /from=([\d-]+)&to=([\d-]+)/.exec(String(input))!;
    return (Date.parse(to!) - Date.parse(from!)) / 86_400_000 > 100 ? new Response('{}', { status: 500 }) : healthy(input, init);
  };
  const report = await createGtmSignups(createGtmClient({ apiKey: KEY, fetcher: longRangesFail }), { now }).report();
  assert.equal(report.status, 'connected');
  assert.equal(report.total, 60);
  assert.equal(report.allTime, undefined);
});
