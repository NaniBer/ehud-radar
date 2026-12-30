import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, createBufferAnalytics, type BufferReport, type BufferStore, createNotConnectedBuffer, formatOf, languageOf, median, totalsFor, type BufferPost } from './buffer.js';

const channels = [{ id: 'c1', name: 'studio', service: 'instagram' }, { id: 'c2', name: 'page', service: 'linkedin' }];
function post(overrides: Partial<BufferPost> & { reach?: number; reactions?: number }): BufferPost {
  const { reach = 100, reactions = 5, ...rest } = overrides;
  return { id: crypto.randomUUID(), channelId: 'c1', service: 'instagram', text: 'Hello world', sentAt: '2026-12-10T08:00:00.000Z',
    link: 'https://www.instagram.com/reel/abc/', metrics: { reach, reactions, engagementRate: 4 }, metricsUpdatedAt: null, ...rest };
}

test('median handles odd, even and empty lists', () => {
  assert.equal(median([]), null);
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([1, 2, 3, 10]), 2.5);
});

test('totals leave posts without reach out of the medians but still count them', () => {
  const totals = totalsFor([post({ reach: 100 }), post({ reach: 300 }), post({ reach: 0 })]);
  assert.equal(totals.posts, 3);
  assert.equal(totals.reach, 400);
  assert.equal(totals.medianReach, 200);
  assert.equal(totals.postsWithoutReach, 1);
});

test('language detection separates Amharic, English, mixed and empty captions', () => {
  assert.equal(languageOf('Launch day at the museum'), 'English');
  assert.equal(languageOf('እንኳን አደረሳችሁ! መልካም ፋሲካ!'), 'Amharic');
  assert.equal(languageOf('ወፌ ቆመች! There is no perfect time to start your film'), 'Amharic + English');
  assert.equal(languageOf('🎬'), 'No caption');
});

test('Instagram format comes from the post link', () => {
  assert.equal(formatOf(post({ link: 'https://www.instagram.com/stories/x/1' })), 'Story');
  assert.equal(formatOf(post({ link: 'https://www.instagram.com/reel/x/' })), 'Reel');
  assert.equal(formatOf(post({ link: 'https://www.instagram.com/p/x/' })), 'Photo or carousel');
});

test('analysis groups by month in Addis Ababa time and keeps networks apart', () => {
  // 22:00 UTC on 31 Dec is already 1 Jan 2027 in Addis Ababa.
  const posts = [
    post({ sentAt: '2026-12-31T22:00:00.000Z', reach: 50 }),
    post({ sentAt: '2026-12-10T08:00:00.000Z', reach: 500 }),
    post({ channelId: 'c2', service: 'linkedin', link: null, reach: 20 }),
  ];
  const result = analyze(posts, channels);
  assert.deepEqual(result.breakdowns.all!.monthly.map((row) => [row.month, row.posts]), [['2026-12', 2], ['2027-01', 1]]);
  assert.equal(result.breakdowns.all!.topPosts[0]!.reach, 500);
  assert.deepEqual(Object.keys(result.breakdowns).sort(), ['all', 'instagram', 'linkedin']);
  assert.equal(result.breakdowns.instagram!.byFormat[0]!.label, 'Reel');
  assert.match(result.breakdowns.all!.byFormat.map((row) => row.label).join(','), /Instagram Reel/);
  assert.equal(result.concentration.find((row) => row.service === 'instagram')!.topShare, 100);
});

test('not connected report asks for the key and shows no numbers', async () => {
  const report = await createNotConnectedBuffer().report();
  assert.equal(report.status, 'not_connected');
});

function fakeBuffer(options: { status?: number; errors?: string } = {}) {
  const calls: { query: string; auth: string | null }[] = [];
  const fetcher: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    calls.push({ query: body.query, auth: new Headers(init?.headers).get('authorization') });
    const reply = (data: unknown) => new Response(JSON.stringify(options.errors ? { errors: [{ message: options.errors }] } : { data }), { status: options.status ?? 200 });
    if (body.query.includes('account')) return reply({ account: { organizations: [{ id: 'o1', name: 'Org' }] } });
    if (body.query.includes('channels(')) return reply({ channels });
    if (body.query.includes('aggregatedPostMetrics')) return reply({ aggregatedPostMetrics: { metrics: [{ type: 'postCount', value: 2 }, { type: 'reactions', value: 9 }], metricsUpdatedAt: null } });
    return reply({ posts: { edges: [{ node: { id: 'p1', channelId: 'c1', channelService: 'instagram', text: 'Hi', sentAt: '2026-12-01T08:00:00.000Z',
      externalLink: 'https://www.instagram.com/reel/a/', metricsUpdatedAt: null, metrics: [{ type: 'reach', value: 70 }] } }], pageInfo: { hasNextPage: false, endCursor: null } } });
  };
  return { fetcher, calls };
}

test('connected report uses the key as a bearer token and caches the result', async () => {
  const { fetcher, calls } = fakeBuffer();
  const buffer = createBufferAnalytics({ apiKey: 'secret-key', fetcher });
  const first = await buffer.report();
  assert.equal(first.status, 'connected');
  if (first.status === 'connected') {
    assert.equal(first.totals.posts, 1);
    assert.equal(first.last30?.reactions, 9);
    assert.equal(first.channels.length, 2);
  }
  assert.ok(calls.every((call) => call.auth === 'Bearer secret-key'));
  const callCount = calls.length;
  await buffer.report();
  assert.equal(calls.length, callCount, 'second report should come from the cache');
});

test('errors never include the API key and are not cached', async () => {
  const rejected = await createBufferAnalytics({ apiKey: 'secret-key', fetcher: fakeBuffer({ status: 401 }).fetcher }).report();
  assert.deepEqual(rejected, { status: 'error', message: 'Buffer did not accept the API key.' });
  const failed = await createBufferAnalytics({ apiKey: 'secret-key', fetcher: async () => { throw new Error('connect ECONNREFUSED secret-key'); } }).report();
  assert.equal(failed.status, 'error');
  assert.ok(!JSON.stringify(failed).includes('secret-key'));
});

function memoryStore(initial?: Extract<BufferReport, { status: 'connected' }>) {
  let saved = initial ?? null; let saves = 0;
  const store: BufferStore = { async save(report) { saved = report; saves += 1; }, async latest() { return saved; } };
  return { store, saves: () => saves, saved: () => saved };
}

test('a successful refresh is saved, and a recent saved report is served without asking Buffer', async () => {
  const { fetcher, calls } = fakeBuffer();
  const memory = memoryStore();
  const first = await createBufferAnalytics({ apiKey: 'k', fetcher, store: memory.store }).report();
  assert.equal(first.status, 'connected');
  assert.equal(memory.saves(), 1);
  // A new instance, like after a server restart, finds the saved report and does not call Buffer again.
  const callCount = calls.length;
  const restarted = await createBufferAnalytics({ apiKey: 'k', fetcher, store: memory.store }).report();
  assert.equal(restarted.status, 'connected');
  assert.equal(calls.length, callCount);
});

test('refresh always asks Buffer and saves, even when the saved report is recent', async () => {
  const { fetcher, calls } = fakeBuffer();
  const memory = memoryStore();
  const buffer = createBufferAnalytics({ apiKey: 'k', fetcher, store: memory.store });
  await buffer.report();
  const callCount = calls.length;
  await buffer.refresh();
  assert.ok(calls.length > callCount);
  assert.equal(memory.saves(), 2);
});

test('when Buffer fails the last saved report is shown and marked as old', async () => {
  const good = await createBufferAnalytics({ apiKey: 'k', fetcher: fakeBuffer().fetcher, now: () => new Date('2026-01-01T00:00:00Z') }).report();
  assert.equal(good.status, 'connected');
  if (good.status !== 'connected') return;
  const memory = memoryStore(good);
  const down = await createBufferAnalytics({ apiKey: 'k', fetcher: fakeBuffer({ status: 401 }).fetcher, store: memory.store }).report();
  assert.equal(down.status, 'connected');
  if (down.status === 'connected') {
    assert.equal(down.stale?.reason, 'Buffer did not accept the API key.');
    assert.equal(down.totals.posts, good.totals.posts);
  }
  assert.equal(memory.saves(), 0, 'an old report must not be saved as new');
});

test('a failing store never hides fresh numbers', async () => {
  const store: BufferStore = { async save() { throw new Error('db down'); }, async latest() { throw new Error('db down'); } };
  const report = await createBufferAnalytics({ apiKey: 'k', fetcher: fakeBuffer().fetcher, store }).report();
  assert.equal(report.status, 'connected');
});

test('reconstruct builds one report per past Addis Ababa day from the posts sent by then', async () => {
  const sent = [
    { id: 'a', sentAt: '2026-12-23T08:00:00.000Z', reach: 100 },
    { id: 'b', sentAt: '2026-12-24T20:00:00.000Z', reach: 50 },   // 23:00 on 24 Dec in Addis
    { id: 'c', sentAt: '2026-12-24T21:30:00.000Z', reach: 25 },   // 00:30 on 25 Dec in Addis
    { id: 'd', sentAt: '2026-12-26T08:00:00.000Z', reach: 10 },
  ];
  const fetcher: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { query: string };
    const reply = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
    if (body.query.includes('account')) return reply({ account: { organizations: [{ id: 'o1', name: 'Org' }] } });
    if (body.query.includes('channels(')) return reply({ channels });
    return reply({ posts: { edges: sent.map((entry) => ({ node: { id: entry.id, channelId: 'c1', channelService: 'instagram', text: 'Hi', sentAt: entry.sentAt,
      externalLink: 'https://www.instagram.com/reel/a/', metricsUpdatedAt: null, metrics: [{ type: 'reach', value: entry.reach }] } })), pageInfo: { hasNextPage: false, endCursor: null } } });
  };
  const days = await createBufferAnalytics({ apiKey: 'test-key', fetcher }).reconstruct!(['2026-12-24', '2026-12-25', '2026-12-26']);
  assert.deepEqual(days.map((entry) => [entry.day, entry.report.totals.posts, entry.report.totals.reach]), [['2026-12-24', 2, 150], ['2026-12-25', 3, 175], ['2026-12-26', 4, 185]]);
  assert.equal(days[0]!.report.last30, null, 'the last-30-days block cannot be rebuilt, so it is left empty');
  assert.equal(days[0]!.report.fetchedAt, '2026-12-24T20:59:59.000Z');
  assert.match(days[0]!.report.notes[0]!, /Rebuilt afterwards as an estimate/);
});
