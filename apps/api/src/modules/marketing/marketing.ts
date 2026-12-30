import { Router, type Response } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';
import { protectWrite, requireAccount, type AuthOptions } from '../auth/auth.js';
import { BASELINE_DATE, checkpointShares, computeHealth, type ChannelFilter } from './health.js';
import { createNotConnectedSignups, signupChannels, type SignupChannel, type SignupsProvider } from './signups.js';
import { createNotConnectedBuffer, type BufferAnalytics } from './buffer.js';
import { createNotConnectedUsage, type UsageProvider } from './gtm.js';
import { readBufferHistory } from './bufferStore.js';
import { eventKinds, readEvents, snapshotStatus } from './events.js';
import { contentTypes, keyDates, postLanguages, readinessItems } from './plan.js';

export type MarketingOptions = AuthOptions & { marketing?: { today?: () => string; signups?: SignupsProvider; buffer?: BufferAnalytics; usage?: UsageProvider } };

// "Today" is the calendar date in Addis Ababa, where the team works.
export function todayInAddisAbaba() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date());
}

const version = z.number().int().min(1).max(2147483646);
const count = z.number().int().min(0).max(2147483646);
const optionalCount = count.nullable().default(null);
const platform = z.enum(signupChannels);
const audiences = ['International', 'Ethiopia', 'Enterprise warm', 'Enterprise cold'] as const;

function isRealDate(value: string) {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealDate, 'Use a real date.');

function isHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}
const trackedLink = z.string().trim().max(2000)
  .refine((value) => value === '' || isHttpUrl(value), 'Use a complete HTTP or HTTPS link without embedded credentials.')
  .default('');

const followerInput = z.object({ platform, countedOn: isoDate, followers: count }).strict();
const overviewQuery = z.object({ channel: z.enum(['all', ...signupChannels]).default('all') }).strict();
const postFields = {
  date: isoDate,
  platform,
  piece: z.string().trim().min(1).max(200),
  contentType: z.enum(contentTypes).nullable().default(null),
  language: z.enum(postLanguages).nullable().default(null),
  status: z.enum(['planned', 'posted']).default('planned'),
  views: optionalCount,
  likes: optionalCount,
  comments: optionalCount,
  trackedLink,
};
const postInput = z.object(postFields).strict();
const postUpdate = z.object({ ...postFields, version }).strict();
const emailFields = {
  sendDate: isoDate.nullable().default(null),
  audience: z.enum(audiences),
  subject: z.string().trim().min(1).max(200),
  body: z.string().max(8000).default(''),
  status: z.enum(['idea', 'planned', 'sent']).default('idea'),
  sent: optionalCount,
  opens: optionalCount,
  clicks: optionalCount,
  signups: optionalCount,
  unsubscribes: optionalCount,
  trackedLink,
};
const emailInput = z.object(emailFields).strict();
const emailUpdate = z.object({ ...emailFields, version }).strict();

const postColumns = `id, TO_CHAR(post_date, 'YYYY-MM-DD') AS post_date, platform, piece, content_type, language, status,
  views, likes, comments, tracked_link, version, created_at, updated_at`;
const emailColumns = `id, TO_CHAR(send_date, 'YYYY-MM-DD') AS send_date, audience, subject, body, status, sent, opens,
  clicks, signups, unsubscribes, tracked_link, version, created_at, updated_at`;

type PostRow = {
  id: string; post_date: string; platform: SignupChannel; piece: string; content_type: string | null; language: string | null;
  status: 'planned' | 'posted';
  views: number | null; likes: number | null; comments: number | null; tracked_link: string;
  version: number; created_at: Date | string; updated_at: Date | string;
};
type EmailRow = {
  id: string; send_date: string | null; audience: typeof audiences[number]; subject: string; body: string;
  status: 'idea' | 'planned' | 'sent'; sent: number | null; opens: number | null; clicks: number | null;
  signups: number | null; unsubscribes: number | null; tracked_link: string; version: number;
  created_at: Date | string; updated_at: Date | string;
};

export function post(row: PostRow) {
  return {
    id: row.id, date: row.post_date, platform: row.platform, piece: row.piece, contentType: row.content_type,
    language: row.language, status: row.status,
    views: row.views, likes: row.likes, comments: row.comments, trackedLink: row.tracked_link, version: row.version,
    createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function email(row: EmailRow) {
  return {
    id: row.id, sendDate: row.send_date, audience: row.audience, subject: row.subject, body: row.body, status: row.status,
    sent: row.sent, opens: row.opens, clicks: row.clicks, signups: row.signups, unsubscribes: row.unsubscribes,
    trackedLink: row.tracked_link, version: row.version,
    createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function invalid(response: Response, error: z.ZodError) {
  const issue = error.issues[0];
  response.status(400).json({ error: `Check ${issue.path.join('.') || 'the submitted fields'}: ${issue.message}` });
}

function duplicate(response: Response, error: unknown, message: string) {
  if (!error || typeof error !== 'object' || !('code' in error) || error.code !== '23505') return false;
  response.status(409).json({ error: message });
  return true;
}

// Called after a conditional update matched no rows: distinguishes a stale version from a missing row.
async function staleOrMissing(pool: Pool, response: Response, table: 'marketing_posts' | 'marketing_emails', id: string) {
  const existing = await pool.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]);
  response.status(existing.rowCount ? 409 : 404).json({ error: existing.rowCount
    ? 'This changed elsewhere. Reload it before saving your changes.'
    : 'This could not be found.' });
}

export function createMarketing({ pool, origin, marketing }: MarketingOptions) {
  const router = Router();
  const signups = marketing?.signups ?? createNotConnectedSignups();
  const buffer = marketing?.buffer ?? createNotConnectedBuffer();
  const usage = marketing?.usage ?? createNotConnectedUsage();
  const todayFor = () => marketing?.today?.() ?? todayInAddisAbaba();
  router.use(requireAccount);
  router.param('id', (request, response, next, value) => {
    if (!z.uuid().safeParse(value).success) {
      response.status(400).json({ error: 'Use a valid ID.' });
      return;
    }
    next();
  });

  router.get('/overview', async (request, response) => {
    const parsed = overviewQuery.safeParse(request.query);
    if (!parsed.success) return invalid(response, parsed.error);
    const channel: ChannelFilter = parsed.data.channel;
    const asOf = todayFor();
    const [targetRows, countRows, postRows, emailRows, report, readinessRows] = await Promise.all([
      pool.query<{ platform: SignupChannel; name: string; baseline: number | null; target: number | null }>(
        `SELECT platform, name, baseline, target FROM marketing_targets
          ORDER BY array_position(ARRAY['youtube','tiktok','instagram','linkedin','telegram','x'], platform)`),
      pool.query<{ platform: SignupChannel; counted_on: string; followers: number }>(
        `SELECT platform, TO_CHAR(counted_on, 'YYYY-MM-DD') AS counted_on, followers FROM marketing_follower_counts`),
      pool.query<{ platform: SignupChannel; post_date: string; status: 'planned' | 'posted' }>(
        `SELECT platform, TO_CHAR(post_date, 'YYYY-MM-DD') AS post_date, status FROM marketing_posts`),
      pool.query<{ send_date: string | null; status: 'idea' | 'planned' | 'sent' }>(
        `SELECT TO_CHAR(send_date, 'YYYY-MM-DD') AS send_date, status FROM marketing_emails`),
      signups.report(asOf),
      pool.query<{ key: string; label: string; done: boolean }>('SELECT id AS key, label, done FROM marketing_readiness ORDER BY sort_order'),
    ]);
    const targets = targetRows.rows;
    const counts = countRows.rows.map((row) => ({ platform: row.platform, countedOn: row.counted_on, followers: row.followers }));
    const posts = postRows.rows.map((row) => ({ platform: row.platform, postDate: row.post_date, status: row.status }));
    const emails = emailRows.rows.map((row) => ({ sendDate: row.send_date, status: row.status }));
    const shares = checkpointShares(targets);

    const channels = targets.map((target) => {
      const own = counts.filter((count) => count.platform === target.platform)
        .sort((a, b) => a.countedOn.localeCompare(b.countedOn)).at(-1);
      const current = own?.followers ?? target.baseline;
      const hasTarget = target.baseline !== null && target.target !== null;
      const share = shares[target.platform];
      return {
        platform: target.platform, name: target.name, baseline: target.baseline, target: target.target, current,
        gained: hasTarget && current !== null ? current - target.baseline! : null,
        progress: hasTarget && current !== null && target.target! > 0
          ? Math.min(100, Math.max(0, Math.round((current / target.target!) * 100))) : null,
        lastCountedOn: own?.countedOn ?? null,
        checkpointShare: share === undefined ? null : Math.round(share),
      };
    });
    // Totals cover the channels with a target, so X's counts never inflate the 36,500 to 49,500 goal.
    const scoredRows = channels.filter((row) => row.target !== null && row.baseline !== null);
    const totals = scoredRows.reduce((sum, row) => ({
      baseline: sum.baseline + row.baseline!, target: sum.target + row.target!,
      current: sum.current + (row.current ?? row.baseline!), gained: sum.gained + (row.gained ?? 0),
    }), { baseline: 0, target: 0, current: 0, gained: 0 });

    const health = computeHealth({ channel, today: asOf, targets, counts, posts, emails, signups: report });
    const readiness = readinessRows.rows.map((row) => ({ key: row.key, label: row.label, done: row.done }));
    response.json({ asOf, channel, channels, totals, health, signups: report, keyDates, readiness });
  });

  router.get('/signups', async (_request, response) => {
    const asOf = todayFor();
    response.json({ asOf, signups: await signups.report(asOf) });
  });

  router.get('/usage', async (request, response) => {
    const parsed = z.object({ days: z.enum(['7', '30', '90']).default('30') }).strict().safeParse(request.query);
    if (!parsed.success) return invalid(response, parsed.error);
    response.json(await usage.report(Number(parsed.data.days)));
  });

  router.get('/buffer', async (_request, response) => {
    response.json(await buffer.report());
  });

  router.get('/buffer/history', async (_request, response) => {
    response.json({ history: await readBufferHistory(pool) });
  });

  // The activity log, newest first, with whether the daily Buffer snapshot is overdue.
  router.get('/events', async (request, response) => {
    const parsed = z.object({ kind: z.enum(eventKinds).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).strict().safeParse(request.query);
    if (!parsed.success) return invalid(response, parsed.error);
    response.json({ events: await readEvents(pool, parsed.data), snapshot: await snapshotStatus(pool) });
  });

  router.get('/followers', async (_request, response) => {
    const result = await pool.query(`SELECT id, platform, TO_CHAR(counted_on, 'YYYY-MM-DD') AS counted_on, followers
      FROM marketing_follower_counts ORDER BY counted_on DESC, platform`);
    response.json({ baselineDate: BASELINE_DATE, counts: result.rows.map((row) => ({
      id: row.id, platform: row.platform, countedOn: row.counted_on, followers: row.followers,
    })) });
  });

  router.put('/followers', protectWrite(origin), async (request, response) => {
    const parsed = followerInput.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const { platform: channel, countedOn, followers } = parsed.data;
    const result = await pool.query(`INSERT INTO marketing_follower_counts (platform, counted_on, followers)
      VALUES ($1, $2, $3)
      ON CONFLICT (platform, counted_on) DO UPDATE SET followers = EXCLUDED.followers, updated_at = NOW()
      RETURNING id, platform, TO_CHAR(counted_on, 'YYYY-MM-DD') AS counted_on, followers`, [channel, countedOn, followers]);
    const row = result.rows[0];
    response.json({ count: { id: row.id, platform: row.platform, countedOn: row.counted_on, followers: row.followers } });
  });

  router.put('/readiness/:key', protectWrite(origin), async (request, response) => {
    const parsed = z.object({ done: z.boolean() }).strict().safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const key = request.params.key as string;
    const result = await pool.query<{ key: string; label: string; done: boolean }>(
      'UPDATE marketing_readiness SET done = $2, updated_at = NOW() WHERE id = $1 RETURNING id AS key, label, done',
      [key, parsed.data.done]);
    if (!result.rowCount) return response.status(404).json({ error: 'This could not be found.' });
    response.json({ item: result.rows[0] });
  });

  router.get('/posts', async (_request, response) => {
    const result = await pool.query<PostRow>(`SELECT ${postColumns} FROM marketing_posts ORDER BY post_date, piece, platform`);
    response.json({ posts: result.rows.map(post) });
  });

  router.post('/posts', protectWrite(origin), async (request, response) => {
    const parsed = postInput.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const data = parsed.data;
    try {
      const result = await pool.query<PostRow>(`INSERT INTO marketing_posts
        (post_date, platform, piece, content_type, language, status, views, likes, comments, tracked_link)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${postColumns}`,
      [data.date, data.platform, data.piece, data.contentType, data.language, data.status, data.views, data.likes,
        data.comments, data.trackedLink]);
      response.status(201).json({ post: post(result.rows[0]) });
    } catch (error) {
      if (!duplicate(response, error, 'This post is already planned for that day and platform.')) throw error;
    }
  });

  router.put('/posts/:id', protectWrite(origin), async (request, response) => {
    const parsed = postUpdate.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const data = parsed.data;
    const id = request.params.id as string;
    try {
      const result = await pool.query<PostRow>(`UPDATE marketing_posts SET post_date = $1, platform = $2, piece = $3,
        content_type = $4, language = $5, status = $6, views = $7, likes = $8, comments = $9, tracked_link = $10,
        version = version + 1, updated_at = NOW()
        WHERE id = $11 AND version = $12 RETURNING ${postColumns}`,
      [data.date, data.platform, data.piece, data.contentType, data.language, data.status, data.views, data.likes,
        data.comments, data.trackedLink, id, data.version]);
      if (!result.rowCount) return staleOrMissing(pool, response, 'marketing_posts', id);
      response.json({ post: post(result.rows[0]) });
    } catch (error) {
      if (!duplicate(response, error, 'This post is already planned for that day and platform.')) throw error;
    }
  });

  router.get('/emails', async (_request, response) => {
    const result = await pool.query<EmailRow>(`SELECT ${emailColumns} FROM marketing_emails
      ORDER BY send_date NULLS LAST, audience, subject`);
    response.json({ emails: result.rows.map(email) });
  });

  router.post('/emails', protectWrite(origin), async (request, response) => {
    const parsed = emailInput.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const data = parsed.data;
    try {
      const result = await pool.query<EmailRow>(`INSERT INTO marketing_emails
        (send_date, audience, subject, body, status, sent, opens, clicks, signups, unsubscribes, tracked_link)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${emailColumns}`,
      [data.sendDate, data.audience, data.subject, data.body, data.status, data.sent, data.opens, data.clicks,
        data.signups, data.unsubscribes, data.trackedLink]);
      response.status(201).json({ email: email(result.rows[0]) });
    } catch (error) {
      if (!duplicate(response, error, 'An email with this audience and subject is already planned.')) throw error;
    }
  });

  router.put('/emails/:id', protectWrite(origin), async (request, response) => {
    const parsed = emailUpdate.safeParse(request.body);
    if (!parsed.success) return invalid(response, parsed.error);
    const data = parsed.data;
    const id = request.params.id as string;
    try {
      const result = await pool.query<EmailRow>(`UPDATE marketing_emails SET send_date = $1, audience = $2, subject = $3,
        body = $4, status = $5, sent = $6, opens = $7, clicks = $8, signups = $9, unsubscribes = $10, tracked_link = $11,
        version = version + 1, updated_at = NOW()
        WHERE id = $12 AND version = $13 RETURNING ${emailColumns}`,
      [data.sendDate, data.audience, data.subject, data.body, data.status, data.sent, data.opens, data.clicks,
        data.signups, data.unsubscribes, data.trackedLink, id, data.version]);
      if (!result.rowCount) return staleOrMissing(pool, response, 'marketing_emails', id);
      response.json({ email: email(result.rows[0]) });
    } catch (error) {
      if (!duplicate(response, error, 'An email with this audience and subject is already planned.')) throw error;
    }
  });

  return router;
}
