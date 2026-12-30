import { useCallback, useEffect, useRef, useState } from 'react';

export const platforms = [
  { value: 'youtube', label: 'YouTube' }, { value: 'tiktok', label: 'TikTok' },
  { value: 'instagram', label: 'Instagram' }, { value: 'linkedin', label: 'LinkedIn' },
  { value: 'telegram', label: 'Telegram' },
  { value: 'x', label: 'X' },
] as const;
export const contentTypes = ['Getting ready', 'The work', 'The people', "How it's made", 'Your turn'] as const;
export type ContentType = typeof contentTypes[number];
export const postLanguages = ['English', 'English + Amharic subtitles', 'Amharic'] as const;
export type PostLanguage = typeof postLanguages[number];
export type Platform = typeof platforms[number]['value'];
export type Channel = 'all' | Platform;
export const audiences = ['International', 'Ethiopia', 'Enterprise warm', 'Enterprise cold'] as const;
export type Audience = typeof audiences[number];
export type PostStatus = 'planned' | 'posted';
export type EmailStatus = 'idea' | 'planned' | 'sent';

export type Measure = { key: 'followers' | 'posts' | 'emails' | 'signup_tags' | 'signups_channel'; label: string; score: number | null; detail: string };
export type Change = { value: number; previous: number; changePct: number | null };
export type SignupsReport = {
  status: 'connected' | 'demo' | 'not_connected' | 'error'; message: string;
  // Set when the live service could not be reached and these are the last numbers it gave.
  stale?: string;
  // Everything since the first sign-up in the feed, added up from whole finished days. Missing if the history could not be loaded.
  allTime?: { total: number; since: string; through: string; monthly: { month: string; count: number }[] };
  // Present for live numbers: whole finished UTC days, compared with the same number of days before.
  window?: { from: string; to: string; previousFrom: string; previousTo: string; days: number; change: Change; todaySoFar: { date: string; count: number } };
  total: number | null; paying: number | null; ethiopia: number | null; international: number | null;
  daily: { date: string; count: number }[];
  sources: { name: string; where: string; platform: Platform | 'email' | 'none'; count: number }[];
};
export type Overview = {
  asOf: string; channel: Channel;
  // X has no target yet, so its baseline, target, gained, progress and share are null.
  channels: { platform: Platform; name: string; baseline: number | null; target: number | null; current: number | null;
    gained: number | null; progress: number | null; lastCountedOn: string | null; checkpointShare: number | null }[];
  keyDates: { date: string; label: string }[];
  readiness: { key: string; label: string; done: boolean }[];
  totals: { baseline: number; target: number; current: number; gained: number };
  health: {
    score: number | null; status: 'on_track' | 'watch' | 'behind' | null; measures: Measure[];
    weakest: { platform: Platform; name: string; score: number } | null;
    checkpoint: { date: string; gain: number; elapsed: number };
  };
  signups: SignupsReport;
};
export type Post = {
  id: string; date: string; platform: Platform; piece: string; contentType: ContentType | null;
  language: PostLanguage | null; status: PostStatus;
  views: number | null; likes: number | null; comments: number | null; trackedLink: string; version: number;
};
export type PostFields = Omit<Post, 'id' | 'version'>;
export type Email = {
  id: string; sendDate: string | null; audience: Audience; subject: string; body: string; status: EmailStatus;
  sent: number | null; opens: number | null; clicks: number | null; signups: number | null; unsubscribes: number | null;
  trackedLink: string; version: number;
};
export type EmailFields = Omit<Email, 'id' | 'version'>;
export type FollowerCount = { id: string; platform: Platform; countedOn: string; followers: number };

export type BufferTotals = {
  posts: number; reach: number; impressions: number; views: number; reactions: number; comments: number; shares: number; saves: number;
  follows: number; medianReach: number | null; medianEngagementRate: number | null; postsWithoutReach: number;
};
export type BufferLast30 = { posts: number; reactions: number; comments: number; engagementRate: number | null; reach: number | null;
  impressions: number | null; views: number | null; shares: number | null; updatedAt: string | null };
export type BufferPostSummary = { id: string; channel: string; service: string; sentAt: string; excerpt: string; link: string | null; format: string;
  reach: number; views: number; reactions: number; comments: number; shares: number; saves: number; engagementRate: number | null };
export type BufferSlice = { label: string; posts: number; medianReach: number | null; medianEngagementRate: number | null };
export type BufferBreakdown = {
  monthly: { month: string; posts: number; reach: number; reactions: number; shares: number }[];
  topPosts: BufferPostSummary[]; recentPosts: BufferPostSummary[];
  byWeekday: BufferSlice[]; byHour: BufferSlice[]; byLanguage: BufferSlice[]; byFormat: BufferSlice[]; byLength: BufferSlice[];
};
export type BufferReport =
  | { status: 'not_connected'; message: string }
  | { status: 'error'; message: string }
  | {
    status: 'connected'; fetchedAt: string; stale?: { reason: string }; organization: string; coveredFrom: string | null; coveredTo: string | null;
    channels: { id: string; name: string; service: string; totals: BufferTotals; last30: BufferLast30 | null }[];
    totals: BufferTotals; last30: BufferLast30 | null;
    breakdowns: Record<string, BufferBreakdown>;
    concentration: { service: string; topShare: number; topCount: number; posts: number }[];
    notes: string[];
  };
export type BufferHistoryRow = {
  takenOn: string; source: 'live' | 'rebuilt'; posts: number; reach: number; reactions: number; comments: number; shares: number;
  medianReach: number | null; medianEngagementRate: number | null;
  last30: { posts: number; reactions: number; comments: number; engagementRate: number | null } | null;
};

export type UsageDay = { date: string; partial: boolean; activeUsers: Change; generations: Change; creditsUsed: Change; actionsByType: Record<string, number> };
export type UsageReport =
  | { status: 'not_connected'; message: string }
  | { status: 'error'; message: string }
  | {
    status: 'connected'; stale?: string; windowDays: number; from: string; to: string; previousFrom: string; previousTo: string; includesPartialDay: boolean;
    summary: { activeUsers: Change; generations: Change; creditsUsed: Change; actionsByType: (Change & { action: string })[] };
    days: UsageDay[];
  };

export class MarketingError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export async function marketingRequest<T>(path: string, options: {
  method?: 'GET' | 'POST' | 'PUT'; body?: object; csrfToken?: string; signal?: AbortSignal;
} = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/marketing${path}`, {
      method: options.method || 'GET', credentials: 'same-origin',
      headers: options.body ? { 'Content-Type': 'application/json', 'X-CSRF-Token': options.csrfToken || '' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    });
  } catch (cause) {
    if (options.signal?.aborted) throw cause;
    throw new MarketingError('Could not connect. Check your connection and try again.', 0);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new MarketingError(data?.error || 'Could not complete the request. Try again.', response.status);
  return data as T;
}

// Loads one resource and reloads it on demand. Changing the path aborts the previous request.
export function useMarketingResource<T>(path: string, onSessionExpired: () => void) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const expired = useRef(onSessionExpired);
  useEffect(() => { expired.current = onSessionExpired; }, [onSessionExpired]);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true); setError('');
    marketingRequest<T>(path, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setData(result); })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof MarketingError && cause.status === 401) expired.current();
        setError(cause instanceof Error ? cause.message : 'Could not load this page. Try again.');
      })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [path, reloadKey]);

  const reload = useCallback(() => setReloadKey((value) => value + 1), []);
  return { data, error, busy, reload };
}

export function formatDay(value: string) {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${value}T00:00:00Z`));
}
export function formatNumber(value: number) { return value.toLocaleString('en-US'); }
// Plain words rather than colour, so it reads the same for everyone and in a printout.
export function describeChange(change: Change, against: string) {
  if (change.changePct === null) return `no earlier number to compare (${against}: ${formatNumber(change.previous)})`;
  if (change.changePct === 0) return `unchanged on ${against} (${formatNumber(change.previous)})`;
  return `${change.changePct > 0 ? 'up' : 'down'} ${Math.abs(change.changePct).toLocaleString('en-US', { maximumFractionDigits: 1 })}% on ${against} (${formatNumber(change.previous)})`;
}
export function platformLabel(value: string) { return platforms.find((item) => item.value === value)?.label ?? value; }
export function addDays(value: string, days: number) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
export function optionalWholeNumber(value: string): number | null | 'invalid' {
  if (value.trim() === '') return null;
  return /^\d+$/.test(value.trim()) ? Number(value.trim()) : 'invalid';
}
export function safeHttpUrl(value: string) {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}

export type ActivityEvent = {
  id: number; at: string; kind: string; subject: string; oldValue: string | null; newValue: string | null; actor: string; detail: string;
};
export type ActivityLogData = {
  events: ActivityEvent[];
  snapshot: { takenOn: string | null; fetchedAt: string | null; hoursAgo: number | null; overdue: boolean };
};
