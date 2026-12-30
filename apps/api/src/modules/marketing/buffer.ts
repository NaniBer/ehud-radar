// Buffer analytics. Buffer's API is GraphQL at https://api.buffer.com. The key stays on the server.
// Buffer's own aggregate endpoint only reaches back 31 days on the Free plan, but per-post metrics reach back
// about two years, so the long view is computed here from per-post numbers.
export type BufferMetrics = Partial<Record<string, number>>;
export type BufferPost = {
  id: string; channelId: string; service: string; text: string; sentAt: string; link: string | null;
  metrics: BufferMetrics; metricsUpdatedAt: string | null;
};
export type BufferChannel = { id: string; name: string; service: string };

export type Totals = {
  posts: number; reach: number; impressions: number; views: number; reactions: number; comments: number;
  shares: number; saves: number; follows: number;
  medianReach: number | null; medianEngagementRate: number | null; postsWithoutReach: number;
};
export type PostSummary = {
  id: string; channel: string; service: string; sentAt: string; excerpt: string; link: string | null; format: string;
  reach: number; views: number; reactions: number; comments: number; shares: number; saves: number; engagementRate: number | null;
};
export type Slice = { label: string; posts: number; medianReach: number | null; medianEngagementRate: number | null };

export type BufferReport =
  | { status: 'not_connected'; message: string }
  | { status: 'error'; message: string }
  | {
    status: 'connected'; fetchedAt: string;
    // Set when Buffer could not be reached and this is the last report saved on the server.
    stale?: { reason: string };
    organization: string; coveredFrom: string | null; coveredTo: string | null;
    channels: { id: string; name: string; service: string; totals: Totals; last30: Last30 | null }[];
    totals: Totals; last30: Last30 | null;
    // Keyed by 'all' or a network name. Reach differs a lot between networks, so compare within one network.
    breakdowns: Record<string, Breakdown>;
    concentration: { service: string; topShare: number; topCount: number; posts: number }[];
    notes: string[];
  };
export type Last30 = { posts: number; reactions: number; comments: number; engagementRate: number | null;
  reach: number | null; impressions: number | null; views: number | null; shares: number | null; updatedAt: string | null };

export type Month = { month: string; posts: number; reach: number; reactions: number; shares: number };
export type Breakdown = { monthly: Month[]; topPosts: PostSummary[]; recentPosts: PostSummary[]; byWeekday: Slice[]; byHour: Slice[]; byLanguage: Slice[]; byFormat: Slice[]; byLength: Slice[] };

export type BufferStore = {
  save(report: Extract<BufferReport, { status: 'connected' }>): Promise<void>;
  latest(): Promise<Extract<BufferReport, { status: 'connected' }> | null>;
  // Optional: lets the activity log record a sync that did not produce a snapshot. The reason never contains the key.
  failed?(reason: string): Promise<void>;
};
// report() serves saved or cached numbers when they are fresh. refresh() always asks Buffer and saves the result.
export type BufferAnalytics = {
  report(): Promise<BufferReport>; refresh(): Promise<BufferReport>;
  // Rebuilds past days from the posts Buffer holds now. Estimates only: each post carries today's numbers, not that day's.
  reconstruct?(days: string[]): Promise<{ day: string; report: Extract<BufferReport, { status: 'connected' }> }[]>;
};

export function createNotConnectedBuffer(): BufferAnalytics {
  const report = async (): Promise<BufferReport> => ({ status: 'not_connected', message: 'Buffer is not connected yet. Add BUFFER_API_KEY to the server settings.' });
  return { report, refresh: report };
}

const num = (value: number | undefined) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
const round = (value: number | null, places = 1) => value === null ? null : Math.round(value * 10 ** places) / 10 ** places;

// Instagram posts report views for video and reach for everything; LinkedIn reports impressions and reach.
function reachOf(post: BufferPost) { return num(post.metrics.reach); }

export function totalsFor(posts: BufferPost[]): Totals {
  const sum = (key: string) => posts.reduce((total, post) => total + num(post.metrics[key]), 0);
  // A reach of 0 usually means the network did not report it, so those posts are left out of the medians.
  const reported = posts.filter((post) => reachOf(post) > 0);
  return {
    posts: posts.length, reach: sum('reach'), impressions: sum('impressions'), views: sum('views'),
    reactions: sum('reactions'), comments: sum('comments'), shares: sum('shares'), saves: sum('saves'), follows: sum('follows'),
    medianReach: round(median(reported.map(reachOf)), 0),
    medianEngagementRate: round(median(reported.filter((post) => post.metrics.engagementRate !== undefined).map((post) => num(post.metrics.engagementRate))), 2),
    postsWithoutReach: posts.length - reported.length,
  };
}

// Instagram's link says what kind of post it was. Other networks do not.
export function formatOf(post: BufferPost) {
  if (post.service !== 'instagram') return post.service === 'linkedin' && post.metrics.viewers !== undefined ? 'Video' : 'Post';
  const link = post.link ?? '';
  if (link.includes('/stories/')) return 'Story';
  if (link.includes('/reel/') || link.includes('/reels/')) return 'Reel';
  if (link.includes('/p/')) return 'Photo or carousel';
  return 'Post';
}

export function languageOf(text: string) {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length < 3) return 'No caption';
  const ethiopic = letters.filter((letter) => /[ሀ-᎟ⶀ-⷟]/u.test(letter)).length / letters.length;
  if (ethiopic > 0.6) return 'Amharic';
  if (ethiopic > 0.05) return 'Amharic + English';
  return 'English';
}

function lengthBucket(text: string) {
  const length = text.trim().length;
  if (length === 0) return 'No caption';
  if (length < 100) return 'Short (under 100)';
  if (length < 400) return 'Medium (100 to 400)';
  return 'Long (400+)';
}

// The team works in Addis Ababa (UTC+3, no daylight saving).
const addis = (iso: string) => new Date(new Date(iso).getTime() + 3 * 3600_000);
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function slices(posts: BufferPost[], label: (post: BufferPost) => string, order?: string[]): Slice[] {
  const groups = new Map<string, BufferPost[]>();
  for (const post of posts) groups.set(label(post), [...(groups.get(label(post)) ?? []), post]);
  const rows = [...groups.entries()].map(([name, group]) => {
    const reported = group.filter((post) => reachOf(post) > 0);
    return {
      label: name, posts: group.length, medianReach: round(median(reported.map(reachOf)), 0),
      medianEngagementRate: round(median(reported.filter((post) => post.metrics.engagementRate !== undefined).map((post) => num(post.metrics.engagementRate))), 2),
    };
  });
  return order ? order.map((name) => rows.find((row) => row.label === name)).filter((row): row is Slice => !!row)
    : rows.sort((a, b) => b.posts - a.posts);
}

function summarize(post: BufferPost, channelName: string): PostSummary {
  const text = post.text.replace(/\s+/g, ' ').trim();
  return {
    id: post.id, channel: channelName, service: post.service, sentAt: post.sentAt, link: post.link, format: formatOf(post),
    excerpt: text.length > 140 ? `${text.slice(0, 137)}…` : text || '(no caption)',
    reach: reachOf(post), views: num(post.metrics.views), reactions: num(post.metrics.reactions), comments: num(post.metrics.comments),
    shares: num(post.metrics.shares), saves: num(post.metrics.saves),
    engagementRate: post.metrics.engagementRate === undefined ? null : round(post.metrics.engagementRate, 2),
  };
}

function breakdownOf(sent: BufferPost[], withNetwork: boolean, name: (id: string) => string): Breakdown {
  const network = (service: string) => service === 'linkedin' ? 'LinkedIn' : service === 'instagram' ? 'Instagram' : service === 'twitter' ? 'X' : service;
  const months = new Map<string, Month>();
  for (const post of sent) {
    const month = addis(post.sentAt).toISOString().slice(0, 7);
    const row = months.get(month) ?? { month, posts: 0, reach: 0, reactions: 0, shares: 0 };
    row.posts += 1; row.reach += reachOf(post); row.reactions += num(post.metrics.reactions); row.shares += num(post.metrics.shares);
    months.set(month, row);
  }
  return {
    monthly: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
    topPosts: [...sent].sort((a, b) => reachOf(b) - reachOf(a)).slice(0, 10).map((post) => summarize(post, name(post.channelId))),
    recentPosts: sent.slice(0, 10).map((post) => summarize(post, name(post.channelId))),
    byWeekday: slices(sent, (post) => weekdays[addis(post.sentAt).getUTCDay()]!, weekdays),
    byHour: slices(sent, (post) => {
      const hour = addis(post.sentAt).getUTCHours();
      return hour < 6 ? 'Night (00 to 06)' : hour < 12 ? 'Morning (06 to 12)' : hour < 18 ? 'Afternoon (12 to 18)' : 'Evening (18 to 24)';
    }, ['Night (00 to 06)', 'Morning (06 to 12)', 'Afternoon (12 to 18)', 'Evening (18 to 24)']),
    byLanguage: slices(sent, (post) => languageOf(post.text)),
    byFormat: slices(sent, (post) => withNetwork ? `${network(post.service)} ${formatOf(post)}` : formatOf(post)),
    byLength: slices(sent, (post) => lengthBucket(post.text), ['No caption', 'Short (under 100)', 'Medium (100 to 400)', 'Long (400+)']),
  };
}

export function analyze(posts: BufferPost[], channels: BufferChannel[]) {
  const name = (id: string) => channels.find((channel) => channel.id === id)?.name ?? 'Unknown channel';
  const sent = [...posts].sort((a, b) => b.sentAt.localeCompare(a.sentAt));
  const services = [...new Set(sent.map((post) => post.service))];
  const concentration = services.map((service) => {
    const own = sent.filter((post) => post.service === service);
    const total = own.reduce((sum, post) => sum + reachOf(post), 0);
    const top = [...own].sort((a, b) => reachOf(b) - reachOf(a)).slice(0, 3);
    return { service, posts: own.length, topCount: top.length,
      topShare: total > 0 ? Math.round(top.reduce((sum, post) => sum + reachOf(post), 0) / total * 100) : 0 };
  });
  return {
    totals: totalsFor(sent),
    perChannel: channels.map((channel) => ({ ...channel, totals: totalsFor(sent.filter((post) => post.channelId === channel.id)) })),
    breakdowns: Object.fromEntries([['all', breakdownOf(sent, true, name)], ...services.map((service) => [service, breakdownOf(sent.filter((post) => post.service === service), false, name)])]) as Record<string, Breakdown>,
    concentration,
  };
}

type Graph<T> = { data?: T; errors?: { message?: string }[] };
const POSTS_QUERY = `query($org: OrganizationId!, $after: String) { posts(first: 100, after: $after, input: {
  organizationId: $org, filter: { status: [sent] }, sort: [{ field: createdAt, direction: desc }] }) {
  edges { node { id channelId channelService text sentAt externalLink metricsUpdatedAt metrics { type value } } }
  pageInfo { hasNextPage endCursor } } }`;
const AGGREGATE_QUERY = `query($org: OrganizationId!, $start: DateTime!, $end: DateTime!, $channels: [ChannelId!]) {
  aggregatedPostMetrics(input: { organizationId: $org, startDateTime: $start, endDateTime: $end, channelIds: $channels }) {
    metrics { type value } metricsUpdatedAt } }`;

export function createBufferAnalytics(options: {
  apiKey: string; endpoint?: string; fetcher?: typeof fetch; now?: () => Date; cacheMs?: number; maxPosts?: number; store?: BufferStore;
}): BufferAnalytics {
  const endpoint = options.endpoint ?? 'https://api.buffer.com';
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? (() => new Date());
  const cacheMs = options.cacheMs ?? 15 * 60_000;
  const maxPosts = options.maxPosts ?? 1000;
  let cached: { at: number; report: BufferReport } | null = null;
  let inflight: Promise<BufferReport> | null = null;

  async function call<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await fetcher(endpoint, {
      method: 'POST', signal: AbortSignal.timeout(20_000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
      body: JSON.stringify({ query, variables }),
    });
    if (response.status === 401 || response.status === 403) throw new Error('Buffer did not accept the API key.');
    if (!response.ok) throw new Error(`Buffer is not responding (HTTP ${response.status}).`);
    const body = await response.json() as Graph<T>;
    if (body.errors?.length || !body.data) throw new Error(`Buffer said: ${body.errors?.[0]?.message ?? 'no data returned'}`);
    return body.data;
  }

  const metricMap = (list: { type: string; value: number }[]) => Object.fromEntries(list.map((entry) => [entry.type, entry.value])) as BufferMetrics;

  async function last30(org: string, channelIds: string[] | null): Promise<Last30 | null> {
    const end = now(); const start = new Date(end.getTime() - 30 * 86_400_000);
    try {
      const data = await call<{ aggregatedPostMetrics: { metrics: { type: string; value: number }[]; metricsUpdatedAt: string | null } }>(
        AGGREGATE_QUERY, { org, start: start.toISOString().slice(0, 10) + 'T00:00:00Z', end: end.toISOString().slice(0, 10) + 'T00:00:00Z', channels: channelIds });
      const m = metricMap(data.aggregatedPostMetrics.metrics);
      const optional = (key: string) => m[key] === undefined ? null : m[key]!;
      return { posts: num(m.postCount), reactions: num(m.reactions), comments: num(m.comments), engagementRate: optional('engagementRate'),
        reach: optional('reach'), impressions: optional('impressions'), views: optional('views'), shares: optional('shares'),
        updatedAt: data.aggregatedPostMetrics.metricsUpdatedAt };
    } catch { return null; }
  }

  type Loaded = { error: string } | { organization: { id: string; name: string }; channels: BufferChannel[]; posts: BufferPost[] };
  async function loadPosts(): Promise<Loaded> {
    const account = await call<{ account: { organizations: { id: string; name: string }[] } }>(
      'query { account { organizations { id name } } }', {});
    const organization = account.account.organizations[0];
    if (!organization) return { error: 'This Buffer key has no organization.' };
    const channelData = await call<{ channels: BufferChannel[] }>(
      'query($org: OrganizationId!) { channels(input: { organizationId: $org }) { id name service } }', { org: organization.id });
    const posts: BufferPost[] = [];
    let after: string | null = null;
    while (posts.length < maxPosts) {
      const page: { posts: { edges: { node: { id: string; channelId: string; channelService: string; text: string | null; sentAt: string | null;
        externalLink: string | null; metricsUpdatedAt: string | null; metrics: { type: string; value: number }[] | null } }[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await call(POSTS_QUERY, { org: organization.id, after });
      for (const { node } of page.posts.edges) {
        if (!node.sentAt) continue;
        posts.push({ id: node.id, channelId: node.channelId, service: node.channelService, text: node.text ?? '', sentAt: node.sentAt,
          link: node.externalLink, metrics: metricMap(node.metrics ?? []), metricsUpdatedAt: node.metricsUpdatedAt });
      }
      if (!page.posts.pageInfo.hasNextPage || !page.posts.pageInfo.endCursor) break;
      after = page.posts.pageInfo.endCursor;
    }
    return { organization, channels: channelData.channels, posts };
  }

  async function build(): Promise<BufferReport> {
    try {
      const loaded = await loadPosts();
      if ('error' in loaded) return { status: 'error', message: loaded.error };
      const { organization, posts } = loaded;
      const channelData = { channels: loaded.channels };
      const analysis = analyze(posts, channelData.channels);
      const [overall, ...each] = await Promise.all([
        last30(organization.id, null), ...channelData.channels.map((channel) => last30(organization.id, [channel.id])),
      ]);
      const notes = [
        'Reach is the number of different people who saw a post. Views and impressions count every view, so they are always higher.',
        'Buffer refreshes post numbers once a day for about 30 days after posting (20 days on X). Older posts keep their last numbers.',
        'Posts that show no reach are left out of the medians, because the network usually did not report it rather than reaching nobody.',
        'Instagram does not show reach on every post type. Times are in Addis Ababa time.',
      ];
      if (analysis.totals.postsWithoutReach > 0) notes.push(`${analysis.totals.postsWithoutReach} posts have no reach reported.`);
      const days = posts.map((post) => post.sentAt).sort();
      return {
        status: 'connected', fetchedAt: now().toISOString(), organization: organization.name,
        coveredFrom: days[0] ?? null, coveredTo: days.at(-1) ?? null,
        channels: analysis.perChannel.map((channel, index) => ({ id: channel.id, name: channel.name, service: channel.service, totals: channel.totals, last30: each[index] ?? null })),
        totals: analysis.totals, last30: overall ?? null,
        breakdowns: analysis.breakdowns,
        concentration: analysis.concentration, notes,
      };
    } catch (error) {
      // Never include the key or request details in the message.
      return { status: 'error', message: error instanceof Error && /^Buffer/.test(error.message) ? error.message : 'Could not reach Buffer. Try again in a moment.' };
    }
  }

  // Asks Buffer, then saves the result so history survives restarts and Buffer outages.
  async function refresh(): Promise<BufferReport> {
    inflight ??= build().then(async (report) => {
      if (report.status === 'connected') {
        cached = { at: Date.now(), report };
        try { await options.store?.save(report); } catch { await options.store?.failed?.('Buffer answered, but the snapshot could not be saved.').catch(() => undefined); }
        return report;
      }
      await options.store?.failed?.(report.message).catch(() => undefined);
      // Buffer failed: show the last saved report instead of nothing, and say plainly that it is old.
      const saved = await options.store?.latest().catch(() => null);
      return saved ? { ...saved, stale: { reason: report.message } } : report;
    }).finally(() => { inflight = null; });
    return inflight;
  }

  // One report per past Addis Ababa day: the posts sent by the end of that day, measured with the numbers Buffer shows now.
  async function reconstruct(days: string[]) {
    const loaded = await loadPosts();
    if ('error' in loaded) throw new Error(loaded.error);
    return days.map((day) => {
      const endOfDay = new Date(`${day}T23:59:59+03:00`).toISOString();
      const upTo = loaded.posts.filter((post) => post.sentAt <= endOfDay);
      const analysis = analyze(upTo, loaded.channels);
      const sentDays = upTo.map((post) => post.sentAt).sort();
      const report: Extract<BufferReport, { status: 'connected' }> = {
        status: 'connected', fetchedAt: endOfDay, organization: loaded.organization.name,
        coveredFrom: sentDays[0] ?? null, coveredTo: sentDays.at(-1) ?? null,
        channels: analysis.perChannel.map((channel) => ({ id: channel.id, name: channel.name, service: channel.service, totals: channel.totals, last30: null })),
        totals: analysis.totals, last30: null, breakdowns: analysis.breakdowns, concentration: analysis.concentration,
        notes: [`Rebuilt afterwards as an estimate: posts sent by the end of ${day}, with the numbers Buffer shows now, not the numbers it showed that day.`],
      };
      return { day, report };
    });
  }

  return {
    refresh,
    reconstruct,
    async report() {
      if (cached && Date.now() - cached.at < cacheMs) return cached.report;
      // After a restart the memory cache is empty, but a recent saved report is just as good.
      const saved = await options.store?.latest().catch(() => null);
      if (saved && Date.now() - new Date(saved.fetchedAt).getTime() < cacheMs) {
        cached = { at: new Date(saved.fetchedAt).getTime(), report: saved };
        return saved;
      }
      return refresh();
    },
  };
}
