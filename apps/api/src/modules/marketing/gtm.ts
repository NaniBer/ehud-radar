// Ehud's GTM data API: read-only daily totals for sign-ups and product usage, each compared with the period before.
// The key stays on the server and is sent only in the Authorization header. The API sends totals, never details about people.
import { z } from 'zod';
import type { SignupsProvider, SignupsReport } from './signups.js';

export type GtmMetric = { value: number; previous: number; changePct: number | null };

const metric = z.object({ value: z.number(), previous: z.number(), change_pct: z.number().nullable() });
const range = {
  from: z.string(), to: z.string(), previous_from: z.string(), previous_to: z.string(), includes_partial_day: z.boolean(),
};
const signupsBody = z.object({
  status: z.literal('success'),
  data: z.object({ ...range, summary: z.object({ signups: metric }),
    days: z.array(z.object({ date: z.string(), partial: z.boolean(), signups: metric })) }),
});
const usageBody = z.object({
  status: z.literal('success'),
  data: z.object({ ...range,
    summary: z.object({ active_users: metric, generations: metric, credits_used: metric, actions_by_type: z.record(z.string(), metric) }),
    days: z.array(z.object({ date: z.string(), partial: z.boolean(), active_users: metric, generations: metric, credits_used: metric,
      actions_by_type: z.record(z.string(), z.number()) })) }),
});

const toMetric = (value: z.infer<typeof metric>): GtmMetric => ({ value: value.value, previous: value.previous, changePct: value.change_pct });

export type GtmSignupsData = {
  from: string; to: string; previousFrom: string; previousTo: string; includesPartialDay: boolean;
  summary: GtmMetric; days: { date: string; partial: boolean; metric: GtmMetric }[];
};
export type GtmUsageData = {
  from: string; to: string; previousFrom: string; previousTo: string; includesPartialDay: boolean;
  summary: { activeUsers: GtmMetric; generations: GtmMetric; creditsUsed: GtmMetric; actionsByType: (GtmMetric & { action: string })[] };
  days: { date: string; partial: boolean; activeUsers: GtmMetric; generations: GtmMetric; creditsUsed: GtmMetric; actionsByType: Record<string, number> }[];
};
export type GtmClient = {
  signups(from: string, to: string): Promise<GtmSignupsData>;
  usage(from: string, to: string): Promise<GtmUsageData>;
};

// Messages are written for the people using Radar, and never include the key or the request.
export class GtmError extends Error {}

export function createGtmClient(options: { apiKey: string; baseUrl?: string; fetcher?: typeof fetch; cacheMs?: number }): GtmClient {
  const base = (options.baseUrl ?? 'https://api.ehudai.com/api/v1/gtm').replace(/\/+$/, '');
  const fetcher = options.fetcher ?? fetch;
  // The API caches each answer for 5 minutes, so asking more often only costs part of the 20 requests a minute.
  const cacheMs = options.cacheMs ?? 5 * 60_000;
  const cache = new Map<string, { at: number; value: unknown }>();
  const inflight = new Map<string, Promise<unknown>>();

  async function get<T>(path: 'signups' | 'usage', from: string, to: string, schema: z.ZodType<T>): Promise<T> {
    const key = `${path}|${from}|${to}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < cacheMs) return hit.value as T;
    const running = inflight.get(key);
    if (running) return running as Promise<T>;
    const request = (async () => {
      let response: Response;
      try {
        response = await fetcher(`${base}/${path}?from=${from}&to=${to}`, {
          headers: { authorization: `Bearer ${options.apiKey}` }, signal: AbortSignal.timeout(15_000),
        });
      } catch { throw new GtmError('Could not reach the sign-ups and usage service. Try again in a moment.'); }
      if (response.status === 401) throw new GtmError('The sign-ups and usage service did not accept the API key.');
      if (response.status === 429) throw new GtmError('The sign-ups and usage service is busy (20 requests a minute). Try again in a minute.');
      if (response.status === 400) throw new GtmError('The sign-ups and usage service did not accept the dates.');
      if (!response.ok) throw new GtmError('The sign-ups and usage service had a problem. Try again later.');
      const parsed = schema.safeParse(await response.json().catch(() => null));
      if (!parsed.success) throw new GtmError('The sign-ups and usage service sent an answer Radar does not understand.');
      cache.set(key, { at: Date.now(), value: parsed.data });
      return parsed.data;
    })().finally(() => inflight.delete(key));
    inflight.set(key, request);
    return request;
  }

  return {
    async signups(from, to) {
      const { data } = await get('signups', from, to, signupsBody);
      return { from: data.from, to: data.to, previousFrom: data.previous_from, previousTo: data.previous_to,
        includesPartialDay: data.includes_partial_day, summary: toMetric(data.summary.signups),
        days: data.days.map((day) => ({ date: day.date, partial: day.partial, metric: toMetric(day.signups) })) };
    },
    async usage(from, to) {
      const { data } = await get('usage', from, to, usageBody);
      return {
        from: data.from, to: data.to, previousFrom: data.previous_from, previousTo: data.previous_to, includesPartialDay: data.includes_partial_day,
        summary: {
          activeUsers: toMetric(data.summary.active_users), generations: toMetric(data.summary.generations), creditsUsed: toMetric(data.summary.credits_used),
          actionsByType: Object.entries(data.summary.actions_by_type).map(([action, value]) => ({ action, ...toMetric(value) }))
            .sort((a, b) => b.value - a.value),
        },
        days: data.days.map((day) => ({ date: day.date, partial: day.partial, activeUsers: toMetric(day.active_users),
          generations: toMetric(day.generations), creditsUsed: toMetric(day.credits_used), actionsByType: day.actions_by_type })),
      };
    },
  };
}

// Days in the API are UTC days (03:00 to 03:00 Addis Ababa time). Totals use whole finished days so they never mix in a day still growing.
export const utcDay = (date: Date) => date.toISOString().slice(0, 10);
export function addUtcDays(day: string, days: number) {
  const value = new Date(`${day}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return utcDay(value);
}

// The service answers at most 366 days at a time and nothing before 2020, so history is read one year at a time,
// newest first, and stops once a year starts quiet. Whole finished days only, so a day still growing is never counted.
const SERVICE_START = '2020-01-01';
export async function readSignupHistory(client: GtmClient, through: string) {
  const days: { date: string; count: number }[] = [];
  let end = through;
  for (let year = 0; year < 8; year += 1) {
    let start = addUtcDays(end, -364);
    if (start < SERVICE_START) start = SERVICE_START;
    const data = await client.signups(start, end);
    days.unshift(...data.days.map((day) => ({ date: day.date, count: day.metric.value })));
    const startedBusy = data.days.slice(0, 14).some((day) => day.metric.value > 0);
    if (!startedBusy || start === SERVICE_START) break;
    end = addUtcDays(start, -1);
  }
  const first = days.find((day) => day.count > 0);
  if (!first) return { total: 0, since: through, through, monthly: [] };
  const months = new Map<string, number>();
  for (const day of days) if (day.date >= first.date) months.set(day.date.slice(0, 7), (months.get(day.date.slice(0, 7)) ?? 0) + day.count);
  return {
    total: [...months.values()].reduce((sum, count) => sum + count, 0), since: first.date, through,
    monthly: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, count]) => ({ month, count })),
  };
}

export function createGtmSignups(client: GtmClient, options: { days?: number; now?: () => Date } = {}): SignupsProvider {
  const days = options.days ?? 30;
  let lastGood: SignupsReport | null = null;
  return {
    async report() {
      const today = utcDay(options.now?.() ?? new Date());
      const to = addUtcDays(today, -1);
      const from = addUtcDays(to, -(days - 1));
      try {
        const [finished, now, allTime] = await Promise.all([
          client.signups(from, to), client.signups(today, today),
          // The history is a bonus: if it fails, the 30-day numbers still show.
          readSignupHistory(client, to).catch(() => undefined),
        ]);
        const report: SignupsReport = {
          status: 'connected', message: '',
          total: finished.summary.value,
          // The feed has no payment, country or source details yet.
          paying: null, ethiopia: null, international: null, sources: [],
          ...(allTime ? { allTime } : {}),
          daily: finished.days.map((day) => ({ date: day.date, count: day.metric.value })),
          window: {
            from: finished.from, to: finished.to, previousFrom: finished.previousFrom, previousTo: finished.previousTo, days,
            change: finished.summary, todaySoFar: { date: today, count: now.summary.value },
          },
        };
        lastGood = report;
        return report;
      } catch (error) {
        const message = error instanceof GtmError ? error.message : 'Could not load sign-ups. Try again in a moment.';
        if (lastGood) return { ...lastGood, stale: message };
        return { status: 'error', message, total: null, paying: null, ethiopia: null, international: null, daily: [], sources: [] };
      }
    },
  };
}

export type UsageReport =
  | { status: 'not_connected'; message: string }
  | { status: 'error'; message: string }
  | ({ status: 'connected'; stale?: string; windowDays: number } & GtmUsageData);
export type UsageProvider = { report(days: number): Promise<UsageReport> };

export function createNotConnectedUsage(): UsageProvider {
  return { async report() {
    return { status: 'not_connected', message: 'Product usage is not connected yet. Add GTM_API_KEY to the server settings.' };
  } };
}

export function createGtmUsage(client: GtmClient, options: { now?: () => Date } = {}): UsageProvider {
  const lastGood = new Map<number, UsageReport>();
  return {
    async report(days) {
      const to = addUtcDays(utcDay(options.now?.() ?? new Date()), -1);
      try {
        const data = await client.usage(addUtcDays(to, -(days - 1)), to);
        const report: UsageReport = { status: 'connected', windowDays: days, ...data };
        lastGood.set(days, report);
        return report;
      } catch (error) {
        const message = error instanceof GtmError ? error.message : 'Could not load usage. Try again in a moment.';
        const saved = lastGood.get(days);
        return saved && saved.status === 'connected' ? { ...saved, stale: message } : { status: 'error', message };
      }
    },
  };
}
