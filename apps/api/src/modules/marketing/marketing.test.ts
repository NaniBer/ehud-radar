import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import dotenv from 'dotenv';
import pg from 'pg';
import { createApp } from '../../app.js';
import { migrateDatabase } from '../../db/database.js';
import { checkpointShares, CHECKPOINT_GAIN, computeHealth, elapsedFraction, type ChannelTarget } from './health.js';
import { createDemoSignups, createNotConnectedSignups, type SignupsProvider } from './signups.js';
import { todayInAddisAbaba } from './marketing.js';
import { createBufferAnalytics, type BufferAnalytics } from './buffer.js';
import { createBufferStore, saveRebuiltSnapshot } from './bufferStore.js';
import type { UsageProvider } from './gtm.js';
import { recordStart, startHeartbeat } from './monitor.js';

const environment = dotenv.parse(readFileSync(new URL('../../../../../.env', import.meta.url)));
const connectionString = process.env.TEST_DATABASE_URL || environment.DATABASE_URL;
const origin = 'http://127.0.0.1:5174';
const today = '2026-12-08';

async function fixture(options: { today?: string; signups?: SignupsProvider; buffer?: BufferAnalytics; usage?: UsageProvider } = {}) {
  const schema = `marketing_test_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  await migrateDatabase(pool);
  const setupToken = randomBytes(32).toString('hex');
  const application = createApp({
    pool, schemaName: schema, origin, secret: randomBytes(32).toString('hex'), setupToken,
    marketing: { today: () => options.today ?? today, signups: options.signups ?? createNotConnectedSignups(), buffer: options.buffer, usage: options.usage },
  });
  const server = application.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  const base = `http://127.0.0.1:${address.port}/api`;
  let cookie = '';
  let csrf = '';

  async function call(path: string, method = 'GET', body?: unknown, overrides: { origin?: string; csrf?: string; cookie?: string } = {}) {
    const headers: Record<string, string> = { origin: overrides.origin ?? origin };
    if (overrides.cookie ?? cookie) headers.cookie = overrides.cookie ?? cookie;
    if (body !== undefined) { headers['content-type'] = 'application/json'; headers['x-csrf-token'] = overrides.csrf ?? csrf; }
    const result = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const setCookie = result.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = await result.json();
    if (data?.csrfToken) csrf = data.csrfToken;
    return { status: result.status, data };
  }
  return {
    pool, call,
    async signIn() {
      await call('/auth/state');
      assert.equal((await call('/auth/setup', 'POST', { setupToken, password: 'test-only-password-42' })).status, 201);
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      application.store.close();
      await pool.end();
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
    },
  };
}

const postBody = (overrides: Record<string, unknown> = {}) => ({
  date: '2026-12-20', platform: 'tiktok', piece: 'Studio day', status: 'planned',
  views: null, likes: null, comments: null, trackedLink: '', ...overrides,
});
const emailBody = (overrides: Record<string, unknown> = {}) => ({
  sendDate: '2027-02-02', audience: 'International', subject: 'February news', body: 'Hello',
  status: 'idea', sent: null, opens: null, clicks: null, signups: null, unsubscribes: null, trackedLink: '', ...overrides,
});

test('all marketing routes require sign-in and writes require origin and CSRF', async () => {
  const app = await fixture();
  try {
    for (const path of ['/marketing/overview', '/marketing/signups', '/marketing/buffer', '/marketing/usage', '/marketing/followers', '/marketing/posts', '/marketing/emails']) {
      assert.equal((await app.call(path)).status, 401, path);
    }
    assert.equal((await app.call('/marketing/posts', 'POST', postBody())).status, 401);
    assert.equal((await app.call('/marketing/followers', 'PUT', { platform: 'youtube', countedOn: today, followers: 1 })).status, 401);
    await app.signIn();
    for (const [path, method, body] of [
      ['/marketing/followers', 'PUT', { platform: 'youtube', countedOn: today, followers: 1 }],
      ['/marketing/posts', 'POST', postBody()],
      ['/marketing/emails', 'POST', emailBody()],
    ] as const) {
      assert.equal((await app.call(path, method, body, { origin: 'https://attacker.example' })).status, 403, path);
      assert.equal((await app.call(path, method, body, { csrf: '' })).status, 403, path);
    }
    assert.equal((await app.pool.query('SELECT COUNT(*) FROM marketing_posts')).rows[0].count, '11');
  } finally { await app.close(); }
});

test('seeds exist once, and migrating again does not duplicate or overwrite them', async () => {
  const app = await fixture();
  try {
    const counts = async () => (await app.pool.query(`SELECT
      (SELECT COUNT(*) FROM marketing_targets)::int AS targets,
      (SELECT COUNT(*) FROM marketing_follower_counts)::int AS counts,
      (SELECT COUNT(*) FROM marketing_posts)::int AS posts,
      (SELECT COUNT(*) FROM marketing_emails)::int AS emails`)).rows[0];
    assert.deepEqual(await counts(), { targets: 6, counts: 5, posts: 11, emails: 8 });
    await migrateDatabase(app.pool);
    assert.deepEqual(await counts(), { targets: 6, counts: 5, posts: 11, emails: 8 });
    const telegram = (await app.pool.query("SELECT baseline, target FROM marketing_targets WHERE platform = 'telegram'")).rows[0];
    assert.deepEqual(telegram, { baseline: 93, target: 1500 });
    const undated = (await app.pool.query("SELECT send_date, status FROM marketing_emails WHERE subject = 'Introduction with the Enterprise one-pager'")).rows[0];
    assert.deepEqual(undated, { send_date: null, status: 'idea' });
  } finally { await app.close(); }
});

test('follower counts upsert per platform and day and reject bad input', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    const first = await app.call('/marketing/followers', 'PUT', { platform: 'youtube', countedOn: '2026-12-01', followers: 18300 });
    assert.equal(first.status, 200);
    assert.equal(first.data.count.countedOn, '2026-12-01');
    const again = await app.call('/marketing/followers', 'PUT', { platform: 'youtube', countedOn: '2026-12-01', followers: 18350 });
    assert.equal(again.data.count.followers, 18350);
    assert.equal((await app.pool.query("SELECT COUNT(*) FROM marketing_follower_counts WHERE platform = 'youtube' AND counted_on = '2026-12-01'")).rows[0].count, '1');
    const listed = await app.call('/marketing/followers');
    assert.equal(listed.data.counts[0].countedOn, '2026-12-01');
    for (const body of [
      { platform: 'facebook', countedOn: today, followers: 1 },
      { platform: 'youtube', countedOn: today, followers: -1 },
      { platform: 'youtube', countedOn: '2026-02-30', followers: 1 },
      { platform: 'youtube', countedOn: 'yesterday', followers: 1 },
      { platform: 'youtube', countedOn: today, followers: 1, extra: true },
    ]) assert.equal((await app.call('/marketing/followers', 'PUT', body)).status, 400, JSON.stringify(body));
  } finally { await app.close(); }
});

test('posts create, edit, and reject duplicates, stale versions, bad IDs, missing rows, and unsafe links', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    const created = await app.call('/marketing/posts', 'POST', postBody());
    assert.equal(created.status, 201);
    assert.equal(created.data.post.version, 1);
    assert.equal(created.data.post.date, '2026-12-20');
    assert.equal((await app.call('/marketing/posts', 'POST', postBody())).status, 409);
    const id = created.data.post.id;
    const edited = await app.call(`/marketing/posts/${id}`, 'PUT', postBody({ status: 'posted', views: 120, likes: 4, comments: 1, version: 1 }));
    assert.equal(edited.status, 200);
    assert.equal(edited.data.post.version, 2);
    assert.equal(edited.data.post.views, 120);
    assert.equal((await app.call(`/marketing/posts/${id}`, 'PUT', postBody({ version: 1 }))).status, 409);
    assert.equal((await app.call('/marketing/posts/not-a-uuid', 'PUT', postBody({ version: 1 }))).status, 400);
    assert.equal((await app.call(`/marketing/posts/${randomUUID()}`, 'PUT', postBody({ version: 1 }))).status, 404);
    const seed = (await app.call('/marketing/posts')).data.posts.find((row: { piece: string; platform: string; date: string }) =>
      row.piece === 'Best-of reel' && row.platform === 'telegram');
    assert.equal((await app.call(`/marketing/posts/${id}`, 'PUT', { ...postBody({ version: 2 }), date: seed.date, platform: 'telegram', piece: 'Best-of reel' })).status, 409);
    for (const link of ['javascript:alert(1)', 'https://user:secret@example.com/x', 'ftp://example.com/file']) {
      assert.equal((await app.call('/marketing/posts', 'POST', postBody({ trackedLink: link, piece: link }))).status, 400, link);
    }
    assert.equal((await app.call('/marketing/posts', 'POST', postBody({ piece: 'Link post', trackedLink: 'https://ehudai.com/signup?src=tiktok-reel' }))).status, 201);
  } finally { await app.close(); }
});

test('emails create, edit, and reject duplicates, stale versions, missing rows, and unsafe links', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    const created = await app.call('/marketing/emails', 'POST', emailBody());
    assert.equal(created.status, 201);
    assert.equal(created.data.email.sendDate, '2027-02-02');
    assert.equal((await app.call('/marketing/emails', 'POST', emailBody())).status, 409);
    const undated = await app.call('/marketing/emails', 'POST', emailBody({ sendDate: null, subject: 'Undated' }));
    assert.equal(undated.data.email.sendDate, null);
    const id = created.data.email.id;
    const edited = await app.call(`/marketing/emails/${id}`, 'PUT', emailBody({ status: 'sent', sent: 500, version: 1 }));
    assert.equal(edited.status, 200);
    assert.equal(edited.data.email.version, 2);
    assert.equal((await app.call(`/marketing/emails/${id}`, 'PUT', emailBody({ version: 1 }))).status, 409);
    assert.equal((await app.call(`/marketing/emails/${randomUUID()}`, 'PUT', emailBody({ version: 1 }))).status, 404);
    assert.equal((await app.call(`/marketing/emails/${id}`, 'PUT', emailBody({ version: 2, body: 'x'.repeat(8001) }))).status, 400);
    assert.equal((await app.call('/marketing/emails', 'POST', emailBody({ subject: 'Bad link', trackedLink: 'javascript:void(0)' }))).status, 400);
    const seeded = (await app.call('/marketing/emails')).data.emails;
    assert.equal(seeded.length, 10);
  } finally { await app.close(); }
});

test('sign-ups are not connected by default, and demo numbers are always labelled', async () => {
  const offline = await fixture();
  try {
    await offline.signIn();
    const report = (await offline.call('/marketing/signups')).data.signups;
    assert.equal(report.status, 'not_connected');
    assert.equal(report.total, null);
    assert.deepEqual(report.sources, []);
  } finally { await offline.close(); }

  const demo = await fixture({ signups: createDemoSignups() });
  try {
    await demo.signIn();
    const report = (await demo.call('/marketing/signups')).data.signups;
    assert.equal(report.status, 'demo');
    assert.match(report.message, /^Demo data/);
    assert.equal(report.total, 2480);
    assert.equal(report.ethiopia + report.international, report.total);
    assert.equal(report.sources.reduce((sum: number, source: { count: number }) => sum + source.count, 0), 105);
    assert.equal(report.daily.length, 14);
    assert.equal(report.daily.at(-1).date, today);
    const overview = (await demo.call('/marketing/overview')).data;
    assert.equal(overview.signups.status, 'demo');
  } finally { await demo.close(); }
});

test('overview rejects unknown channels and extra parameters', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    assert.equal((await app.call('/marketing/overview?channel=facebook')).status, 400);
    assert.equal((await app.call('/marketing/overview?channel=all&extra=1')).status, 400);
    assert.equal((await app.call('/marketing/overview?channel=youtube')).status, 200);
  } finally { await app.close(); }
});

test('checkpoint shares add up to 4300 and elapsed time is clamped', () => {
  const targets: ChannelTarget[] = [
    { platform: 'youtube', name: 'YouTube', baseline: 18200, target: 22000 },
    { platform: 'tiktok', name: 'TikTok', baseline: 8284, target: 13000 },
    { platform: 'instagram', name: 'Instagram', baseline: 7936, target: 10000 },
    { platform: 'linkedin', name: 'LinkedIn', baseline: 2000, target: 3000 },
    { platform: 'telegram', name: 'Telegram', baseline: 93, target: 1500 },
  ];
  const shares = checkpointShares(targets);
  const sum = Object.values(shares).reduce((total, value) => total + value, 0);
  assert.ok(Math.abs(sum - CHECKPOINT_GAIN) < 1e-6);
  assert.ok(Math.abs(shares.youtube - 3800 / 12987 * 4300) < 1e-6);
  assert.equal(elapsedFraction('2026-11-01'), 0);
  assert.equal(elapsedFraction('2027-06-01'), 1);
  assert.ok(Math.abs(elapsedFraction(today) - 12 / 39) < 1e-9);
});

test('today is the calendar date in Addis Ababa', () => {
  assert.match(todayInAddisAbaba(), /^\d{4}-\d{2}-\d{2}$/);
});

const seedTargets: ChannelTarget[] = [
  { platform: 'youtube', name: 'YouTube', baseline: 18200, target: 22000 },
  { platform: 'tiktok', name: 'TikTok', baseline: 8284, target: 13000 },
  { platform: 'instagram', name: 'Instagram', baseline: 7936, target: 10000 },
  { platform: 'linkedin', name: 'LinkedIn', baseline: 2000, target: 3000 },
  { platform: 'telegram', name: 'Telegram', baseline: 93, target: 1500 },
];
const seedPosts = [
  { platform: 'tiktok' as const, postDate: '2026-12-14', status: 'planned' as const },
  { platform: 'instagram' as const, postDate: '2026-12-14', status: 'planned' as const },
  { platform: 'telegram' as const, postDate: '2026-12-14', status: 'planned' as const },
];
const notConnected = { status: 'not_connected' as const, message: '', total: null, paying: null, ethiopia: null, international: null, daily: [], sources: [] };

test('health is null with no counts and needs two measures with data', () => {
  const health = computeHealth({ channel: 'all', today, targets: seedTargets, counts: [], posts: [], emails: [], signups: notConnected });
  assert.equal(health.score, null);
  assert.equal(health.status, null);
  const oneCount = computeHealth({
    channel: 'all', today, targets: seedTargets, posts: [], emails: [], signups: notConnected,
    counts: [{ platform: 'youtube', countedOn: '2026-12-01', followers: 18500 }],
  });
  assert.equal(oneCount.measures.find((measure) => measure.key === 'followers')?.score !== null, true);
  assert.equal(oneCount.score, null);
});

test('health averages scored measures, names the weakest channel, and follows the channel filter', () => {
  const counts = [
    { platform: 'youtube' as const, countedOn: '2026-12-14', followers: 18446 },
    { platform: 'telegram' as const, countedOn: '2026-12-10', followers: 93 },
  ];
  const posts = [
    { ...seedPosts[0], status: 'posted' as const }, { ...seedPosts[1], status: 'posted' as const }, seedPosts[2],
  ];
  const all = computeHealth({ channel: 'all', today: '2026-12-14', targets: seedTargets, counts, posts, emails: [], signups: notConnected });
  assert.equal(all.measures.find((measure) => measure.key === 'posts')?.score, 67);
  assert.equal(all.weakest?.platform, 'telegram');
  assert.equal(all.weakest?.score, 0);
  // Follower pace across both counted channels is 31 (checkpoint 4 Jan) and posts published is 67: their average is 49.
  assert.equal(all.measures.find((measure) => measure.key === 'followers')?.score, 31);
  assert.equal(all.score, 49);
  assert.equal(all.status, 'behind');
  const youtube = computeHealth({ channel: 'youtube', today: '2026-12-14', targets: seedTargets, counts, posts, emails: [], signups: notConnected });
  assert.equal(youtube.measures.find((measure) => measure.key === 'followers')?.score, 42);
  assert.equal(youtube.weakest, null);
  assert.equal(youtube.measures.some((measure) => measure.key === 'signups_channel' && measure.score === null), true);
});

test('X is tracked without a target: it is never scored, and it is left out of totals and pace', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    assert.equal((await app.call('/marketing/followers', 'PUT', { platform: 'x', countedOn: today, followers: 120 })).status, 200);
    const overview = (await app.call('/marketing/overview?channel=x')).data;
    const x = overview.channels.find((row: { platform: string }) => row.platform === 'x');
    assert.equal(x.target, null);
    assert.equal(x.progress, null);
    assert.equal(x.current, 120);
    assert.equal(overview.totals.target, 49500);
    assert.equal(overview.totals.baseline, 36513);
    assert.equal(overview.health.score, null);
    assert.equal(overview.health.measures.find((measure: { key: string }) => measure.key === 'followers').score, null);
    assert.equal(overview.health.measures.find((measure: { key: string }) => measure.key === 'followers').detail,
      'X has no follower target yet, so it is tracked but not scored.');
  } finally { await app.close(); }
});

test('launch readiness starts open, toggles, and rejects unknown items and bad bodies', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    const readiness = (await app.call('/marketing/overview')).data.readiness;
    assert.equal(readiness.length, 7);
    assert.ok(readiness.every((item: { done: boolean }) => item.done === false));
    assert.equal((await app.call('/marketing/readiness/bios', 'PUT', { done: true })).status, 200);
    assert.equal((await app.call('/marketing/readiness/no-such-item', 'PUT', { done: true })).status, 404);
    assert.equal((await app.call('/marketing/readiness/bios', 'PUT', { done: 'yes' })).status, 400);
    const after = (await app.call('/marketing/overview')).data.readiness.find((item: { key: string }) => item.key === 'bios');
    assert.equal(after.done, true);
  } finally { await app.close(); }
});

test('posts accept a content type and language from the plan, and reject others', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    const created = await app.call('/marketing/posts', 'POST', postBody({ piece: 'Typed post', contentType: 'Your turn', language: 'Amharic' }));
    assert.equal(created.status, 201);
    assert.equal(created.data.post.contentType, 'Your turn');
    assert.equal(created.data.post.language, 'Amharic');
    assert.equal((await app.call('/marketing/posts', 'POST', postBody({ piece: 'Bad type', contentType: 'Memes' }))).status, 400);
    assert.equal((await app.call('/marketing/posts', 'POST', postBody({ piece: 'Bad language', language: 'French' }))).status, 400);
    const seeded = (await app.call('/marketing/posts')).data.posts.find((row: { piece: string; platform: string }) =>
      row.piece === 'Best-of reel' && row.platform === 'telegram');
    assert.equal(seeded.contentType, 'The work');
    assert.equal(seeded.language, 'Amharic');
  } finally { await app.close(); }
});

test('the Genna email no longer promises birr payment, and the four planned sends are present as ideas', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    const emails = (await app.call('/marketing/emails')).data.emails;
    const genna = emails.find((row: { subject: string }) => row.subject === 'Melkam Genna from EHUDAI');
    assert.equal(genna.body.includes('birr'), false);
    for (const subject of ['Office announcement', 'Masterclass registration', 'Build it yourself challenge', 'Short film release']) {
      const row = emails.find((item: { subject: string }) => item.subject === subject);
      assert.equal(row.status, 'idea', subject);
      assert.equal(row.sendDate, null, subject);
    }
  } finally { await app.close(); }
});

test('Buffer analytics say not connected by default and pass the provider report through when connected', async () => {
  const offline = await fixture();
  try {
    await offline.signIn();
    assert.equal((await offline.call('/marketing/buffer')).data.status, 'not_connected');
  } finally { await offline.close(); }
  const online = await fixture({ buffer: { async report() { return { status: 'error', message: 'Buffer did not accept the API key.' }; }, async refresh() { return { status: 'error', message: 'x' }; } } });
  try {
    await online.signIn();
    assert.deepEqual((await online.call('/marketing/buffer')).data, { status: 'error', message: 'Buffer did not accept the API key.' });
  } finally { await online.close(); }
});

test('Buffer reports are saved one per day and the history endpoint lists them newest first', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    assert.deepEqual((await app.call('/marketing/buffer/history')).data, { history: [] });
    const buffer = createBufferAnalytics({
      apiKey: 'k', store: createBufferStore(app.pool),
      fetcher: async (_url, init) => {
        const query = (JSON.parse(String(init?.body)) as { query: string }).query;
        const data = query.includes('account') ? { account: { organizations: [{ id: 'o', name: 'Org' }] } }
          : query.includes('channels(') ? { channels: [{ id: 'c1', name: 'studio', service: 'instagram' }] }
          : query.includes('aggregatedPostMetrics') ? { aggregatedPostMetrics: { metrics: [{ type: 'postCount', value: 1 }], metricsUpdatedAt: null } }
          : { posts: { edges: [{ node: { id: 'p', channelId: 'c1', channelService: 'instagram', text: 'Hi', sentAt: '2026-12-01T08:00:00.000Z', externalLink: null, metricsUpdatedAt: null, metrics: [{ type: 'reach', value: 70 }] } }], pageInfo: { hasNextPage: false, endCursor: null } } };
        return new Response(JSON.stringify({ data }));
      },
    });
    await buffer.refresh();
    await buffer.refresh(); // Same day: replaces the row instead of adding a second one.
    const history = (await app.call('/marketing/buffer/history')).data.history;
    assert.equal(history.length, 1);
    assert.equal(history[0].posts, 1);
    assert.equal(history[0].reach, 70);
    assert.match(history[0].takenOn, /^\d{4}-\d{2}-\d{2}$/);
  } finally { await app.close(); }
});

test('usage is not connected by default, validates the day range, and passes the provider report through', async () => {
  const offline = await fixture();
  try {
    await offline.signIn();
    assert.equal((await offline.call('/marketing/usage')).data.status, 'not_connected');
    assert.equal((await offline.call('/marketing/usage?days=500')).status, 400);
    assert.equal((await offline.call('/marketing/usage?days=7&extra=1')).status, 400);
  } finally { await offline.close(); }
  const asked: number[] = [];
  const online = await fixture({ usage: { async report(days) { asked.push(days); return { status: 'error', message: 'x' }; } } });
  try {
    await online.signIn();
    await online.call('/marketing/usage');
    await online.call('/marketing/usage?days=90');
    assert.deepEqual(asked, [30, 90], 'defaults to 30 days');
  } finally { await online.close(); }
});

test('live sign-ups show as connected without payment, country or source details, and the overview survives a failing service', async () => {
  const live: SignupsProvider = { async report() {
    return { status: 'connected', message: '', total: 60, paying: null, ethiopia: null, international: null, sources: [],
      allTime: { total: 4074, since: '2025-12-17', through: '2026-12-07', monthly: [{ month: '2025-12', count: 30 }] },
      daily: [{ date: '2026-12-07', count: 2 }], window: { from: '2026-11-08', to: '2026-12-07', previousFrom: '2026-10-09', previousTo: '2026-11-07', days: 30,
        change: { value: 60, previous: 40, changePct: 50 }, todaySoFar: { date: '2026-12-08', count: 1 } } };
  } };
  const app = await fixture({ signups: live });
  try {
    await app.signIn();
    const overview = (await app.call('/marketing/overview')).data;
    assert.equal(overview.signups.status, 'connected');
    assert.equal(overview.signups.total, 60);
    assert.equal(overview.signups.allTime.total, 4074);
    const tags = overview.health.measures.find((measure: { key: string }) => measure.key === 'signup_tags');
    assert.equal(tags.score, null, 'no source details means this measure is not scored');
    const youtube = (await app.call('/marketing/overview?channel=youtube')).data.health.measures.find((measure: { key: string }) => measure.key === 'signups_channel');
    assert.match(youtube.detail, /not connected yet/);
  } finally { await app.close(); }
  const failing: SignupsProvider = { async report() {
    return { status: 'error', message: 'The sign-ups and usage service had a problem. Try again later.', total: null, paying: null, ethiopia: null, international: null, daily: [], sources: [] };
  } };
  const down = await fixture({ signups: failing });
  try {
    await down.signIn();
    const result = await down.call('/marketing/overview');
    assert.equal(result.status, 200);
    assert.equal(result.data.signups.status, 'error');
  } finally { await down.close(); }
});

test('the activity log records follower changes with the old and new number and who made them', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    await app.call('/marketing/followers', 'PUT', { platform: 'instagram', countedOn: '2026-12-30', followers: 9542 });
    await app.call('/marketing/followers', 'PUT', { platform: 'instagram', countedOn: '2026-12-30', followers: 9542 });
    await app.call('/marketing/followers', 'PUT', { platform: 'instagram', countedOn: '2026-12-30', followers: 9600 });
    const listed = await app.call('/marketing/events?kind=follower_changed');
    assert.equal(listed.status, 200);
    assert.equal(listed.data.events.length, 1);
    assert.deepEqual(
      { kind: listed.data.events[0].kind, subject: listed.data.events[0].subject, oldValue: listed.data.events[0].oldValue, newValue: listed.data.events[0].newValue },
      { kind: 'follower_changed', subject: 'instagram 2026-12-30', oldValue: '9542', newValue: '9600' });
    const added = (await app.call('/marketing/events?kind=follower_added')).data.events;
    assert.equal(added.filter((event: { subject: string }) => event.subject === 'instagram 2026-12-30').length, 1, 'saving the same number again adds nothing');
    // A change made straight in the database is logged too, under the name of the connection that made it.
    const direct = new pg.Pool({ connectionString, options: `-c search_path=${(await app.pool.query('SHOW search_path')).rows[0].search_path.split(',')[0]}`, application_name: 'psql' });
    try { await direct.query("DELETE FROM marketing_follower_counts WHERE platform = 'instagram' AND counted_on = '2026-12-30'"); } finally { await direct.end(); }
    const removed = (await app.call('/marketing/events?kind=follower_removed')).data.events;
    assert.deepEqual([removed[0].oldValue, removed[0].actor], ['9600', 'psql']);
    assert.equal((await app.call('/marketing/events?kind=nonsense')).status, 400);
  } finally { await app.close(); }
});

test('the activity log records saved and failed Buffer snapshots and flags an overdue one', async () => {
  const failing = createBufferAnalytics({ apiKey: 'test-key', fetcher: async () => new Response('{}', { status: 500 }) });
  const app = await fixture({ buffer: failing });
  try {
    await app.signIn();
    assert.equal((await app.call('/marketing/events')).data.snapshot.overdue, true, 'no snapshot at all counts as overdue');
    const store = createBufferStore(app.pool);
    const broken = createBufferAnalytics({ apiKey: 'test-key', store, fetcher: async () => new Response('{}', { status: 500 }) });
    await broken.refresh();
    const failed = (await app.call('/marketing/events?kind=snapshot_failed')).data.events;
    assert.equal(failed.length, 1);
    assert.match(failed[0].detail, /Buffer is not responding/);
    assert.doesNotMatch(JSON.stringify(failed), /test-key/);
    const report = {
      status: 'connected' as const, fetchedAt: new Date().toISOString(), organization: 'Test', coveredFrom: null, coveredTo: null, channels: [],
      totals: { posts: 3, reach: 120, impressions: 0, views: 0, reactions: 0, comments: 0, shares: 0, saves: 0, follows: 0, medianReach: null, medianEngagementRate: null, postsWithoutReach: 0 },
      last30: null, breakdowns: {}, concentration: [], notes: [],
    };
    await store.save(report);
    await store.save(report);
    const saved = (await app.call('/marketing/events?kind=snapshot_saved')).data.events;
    assert.equal(saved.length, 2);
    assert.match(saved[1].detail, /First snapshot of the day: 3 posts, reach 120/);
    assert.match(saved[0].detail, /Replaced the earlier snapshot/);
    const status = (await app.call('/marketing/events')).data.snapshot;
    assert.equal(status.overdue, false);
    await app.pool.query("UPDATE buffer_report_snapshots SET fetched_at = NOW() - INTERVAL '31 hours'");
    assert.equal((await app.call('/marketing/events')).data.snapshot.overdue, true);
  } finally { await app.close(); }
});

test('the monitor logs a start, and an outage when the last heartbeat is old', async () => {
  const app = await fixture();
  try {
    await recordStart(app.pool);
    assert.equal((await app.pool.query("SELECT COUNT(*) FROM radar_events WHERE kind = 'api_started'")).rows[0].count, '1');
    assert.equal((await app.pool.query("SELECT COUNT(*) FROM radar_events WHERE kind = 'outage'")).rows[0].count, '0', 'the first start has no earlier heartbeat');
    await recordStart(app.pool);
    assert.equal((await app.pool.query("SELECT COUNT(*) FROM radar_events WHERE kind = 'outage'")).rows[0].count, '0', 'a quick restart is not an outage');
    await app.pool.query("UPDATE radar_heartbeat SET beat_at = NOW() - INTERVAL '20 minutes'");
    await recordStart(app.pool);
    const outage = (await app.pool.query("SELECT subject, detail FROM radar_events WHERE kind = 'outage'")).rows;
    assert.equal(outage.length, 1);
    assert.match(outage[0].detail, /about 20 minutes/);
  } finally { await app.close(); }
});

test('the heartbeat logs a database outage once the database answers again, and health/db reports it', async () => {
  const app = await fixture();
  try {
    let down = true;
    const flaky = { query: (...args: Parameters<pg.Pool['query']>) => down ? Promise.reject(new Error('connection refused')) : app.pool.query(...args) } as unknown as pg.Pool;
    let clock = new Date('2026-12-30T10:00:00Z');
    const heartbeat = startHeartbeat(flaky, { intervalMs: 3_600_000, now: () => clock });
    try {
      await heartbeat.tick();
      clock = new Date('2026-12-30T10:12:00Z');
      down = false;
      await heartbeat.tick();
      await heartbeat.tick();
    } finally { heartbeat.stop(); }
    const rows = (await app.pool.query("SELECT detail FROM radar_events WHERE kind = 'database_outage'")).rows;
    assert.equal(rows.length, 1, 'one outage, logged once');
    assert.match(rows[0].detail, /about 12 minutes/);
  } finally { await app.close(); }
});

test('rebuilt snapshots are marked, never replace a real one, and are ignored as the latest report', async () => {
  const app = await fixture();
  try {
    await app.signIn();
    const store = createBufferStore(app.pool);
    const report = (fetchedAt: string, posts: number) => ({
      status: 'connected' as const, fetchedAt, organization: 'Test', coveredFrom: null, coveredTo: null, channels: [],
      totals: { posts, reach: posts * 10, impressions: 0, views: 0, reactions: 0, comments: 0, shares: 0, saves: 0, follows: 0, medianReach: null, medianEngagementRate: null, postsWithoutReach: 0 },
      last30: null, breakdowns: {}, concentration: [], notes: [],
    });
    await store.save(report('2026-12-23T07:00:00.000Z', 100));
    assert.equal(await saveRebuiltSnapshot(app.pool, report('2026-12-24T20:59:59.000Z', 110)), 'saved');
    assert.equal(await saveRebuiltSnapshot(app.pool, report('2026-12-24T20:59:59.000Z', 999)), 'exists', 'a second rebuild of the same day changes nothing');
    assert.equal(await saveRebuiltSnapshot(app.pool, report('2026-12-23T20:59:59.000Z', 999)), 'exists', 'a day with a real snapshot is never replaced');
    const rows = (await app.pool.query("SELECT TO_CHAR(taken_on, 'YYYY-MM-DD') AS d, source, (report->'totals'->>'posts')::int AS posts FROM buffer_report_snapshots ORDER BY taken_on")).rows;
    assert.deepEqual(rows, [{ d: '2026-12-23', source: 'live', posts: 100 }, { d: '2026-12-24', source: 'rebuilt', posts: 110 }]);
    assert.equal((await store.latest())?.totals.posts, 100, 'the latest report is the newest real snapshot, not the rebuilt one');
    const history = (await app.call('/marketing/buffer/history')).data.history;
    assert.deepEqual(history.map((row: { takenOn: string; source: string }) => [row.takenOn, row.source]), [['2026-12-24', 'rebuilt'], ['2026-12-23', 'live']]);
    const note = (await app.call('/marketing/events?kind=note')).data.events;
    assert.equal(note.length, 1);
    assert.equal(note[0].actor, 'rebuild-script');
    // The overdue check looks only at real snapshots.
    await app.pool.query("UPDATE buffer_report_snapshots SET fetched_at = NOW() - INTERVAL '40 hours' WHERE source = 'live'");
    assert.equal((await app.call('/marketing/events')).data.snapshot.overdue, true);
    // A real snapshot for a rebuilt day replaces it and turns it into a live row.
    await store.save(report('2026-12-24T09:00:00.000Z', 120));
    const replaced = (await app.pool.query("SELECT source, rebuilt_at FROM buffer_report_snapshots WHERE taken_on = '2026-12-24'")).rows[0];
    assert.deepEqual(replaced, { source: 'live', rebuilt_at: null });
  } finally { await app.close(); }
});
