// Campaign health is a proposal for the team to agree. Every number that encodes a
// judgement is named and exported here so it can be reviewed and changed in one place.
import type { SignupChannel, SignupsReport } from './signups.js';

export const BASELINE_DATE = '2026-11-26';
export const CHECKPOINT_DATE = '2027-01-04';
export const CHECKPOINT_GAIN = 4300;
export const ON_TRACK_FROM = 90;
export const WATCH_FROM = 60;
export const MIN_SCORED_MEASURES = 2;

// A channel with no target (X for now) has null baseline and target: it is tracked but never scored.
export type ChannelTarget = { platform: SignupChannel; name: string; baseline: number | null; target: number | null };
export type FollowerCount = { platform: SignupChannel; countedOn: string; followers: number };
export type PostRecord = { platform: SignupChannel; postDate: string; status: 'planned' | 'posted' };
export type EmailRecord = { sendDate: string | null; status: 'idea' | 'planned' | 'sent' };
export type ChannelFilter = 'all' | SignupChannel;
export type Measure = { key: 'followers' | 'posts' | 'emails' | 'signup_tags' | 'signups_channel'; label: string; score: number | null; detail: string };
export type Health = {
  score: number | null;
  status: 'on_track' | 'watch' | 'behind' | null;
  measures: Measure[];
  weakest: { platform: SignupChannel; name: string; score: number } | null;
  checkpoint: { date: string; gain: number; elapsed: number };
};

const DAY_MS = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

// Each channel's share of the checkpoint gain, in proportion to its target growth.
// Returns unrounded values that add up to CHECKPOINT_GAIN (within floating-point error).
export function checkpointShares(targets: ChannelTarget[]): Partial<Record<SignupChannel, number>> {
  const scored = targets.filter((channel) => channel.baseline !== null && channel.target !== null);
  const growth = scored.map((channel) => ({ platform: channel.platform, value: Math.max(0, channel.target! - channel.baseline!) }));
  const total = growth.reduce((sum, channel) => sum + channel.value, 0);
  const shares: Partial<Record<SignupChannel, number>> = {};
  for (const channel of growth) shares[channel.platform] = total > 0 ? (channel.value / total) * CHECKPOINT_GAIN : 0;
  return shares;
}

// Share of the way from the baseline to the checkpoint, between 0 and 1.
export function elapsedFraction(today: string): number {
  const span = dayNumber(CHECKPOINT_DATE) - dayNumber(BASELINE_DATE);
  return clamp((dayNumber(today) - dayNumber(BASELINE_DATE)) / span, 0, 1);
}

export function paceRatio(gain: number, expected: number): number {
  if (expected === 0) return gain >= 0 ? 1 : 0;
  return gain / expected;
}

// Latest count for a platform dated after the baseline and on or before today.
function latestCount(counts: FollowerCount[], platform: SignupChannel, today: string) {
  return counts
    .filter((count) => count.platform === platform && count.countedOn > BASELINE_DATE && count.countedOn <= today)
    .sort((a, b) => a.countedOn.localeCompare(b.countedOn)).at(-1);
}

const toScore = (ratio: number) => clamp(Math.round(ratio * 100), 0, 100);
const percent = (part: number, whole: number) => Math.round((part / whole) * 100);
const inChannel = (filter: ChannelFilter, platform: SignupChannel) => filter === 'all' || filter === platform;

export function computeHealth(input: {
  channel: ChannelFilter; today: string; targets: ChannelTarget[]; counts: FollowerCount[];
  posts: PostRecord[]; emails: EmailRecord[]; signups: SignupsReport;
}): Health {
  const { channel, today, targets, counts, posts, emails, signups } = input;
  const elapsed = elapsedFraction(today);
  const shares = checkpointShares(targets);
  const included = targets.filter((target) => inChannel(channel, target.platform));
  const measures: Measure[] = [];

  // Follower growth vs pace. Only platforms with a count dated after the baseline and on or before today.
  let gainSum = 0;
  let expectedSum = 0;
  const pace: { platform: SignupChannel; name: string; ratio: number }[] = [];
  let countedChannels = 0;
  for (const target of included) {
    if (target.baseline === null || target.target === null) continue;
    const latest = latestCount(counts, target.platform, today);
    if (!latest) continue;
    const gain = latest.followers - target.baseline;
    const expected = (shares[target.platform] ?? 0) * elapsed;
    gainSum += gain;
    expectedSum += expected;
    countedChannels += 1;
    pace.push({ platform: target.platform, name: target.name, ratio: paceRatio(gain, expected) });
  }
  measures.push({
    key: 'followers', label: 'Follower growth against pace',
    score: countedChannels ? toScore(paceRatio(gainSum, expectedSum)) : null,
    detail: countedChannels
      ? `${Math.round(gainSum).toLocaleString('en-US')} gained against about ${Math.round(expectedSum).toLocaleString('en-US')} expected by now`
      : channel === 'x'
        ? 'X has no follower target yet, so it is tracked but not scored.'
        : 'No follower counts since 26 November yet. Enter them on Social to score this.',
  });

  // Posts published. Posts due are those dated on or before today.
  const due = posts.filter((post) => inChannel(channel, post.platform) && post.postDate <= today);
  const posted = due.filter((post) => post.status === 'posted').length;
  measures.push({
    key: 'posts', label: 'Posts published on time',
    score: due.length ? percent(posted, due.length) : null,
    detail: due.length ? `${posted} of ${due.length} due posts marked as posted` : 'No posts are due yet',
  });

  if (channel === 'all') {
    const dueEmails = emails.filter((email) => email.sendDate !== null && email.sendDate <= today && email.status !== 'idea');
    const sentEmails = dueEmails.filter((email) => email.status === 'sent').length;
    measures.push({
      key: 'emails', label: 'Emails sent on schedule',
      score: dueEmails.length ? percent(sentEmails, dueEmails.length) : null,
      detail: dueEmails.length ? `${sentEmails} of ${dueEmails.length} due emails marked as sent` : 'No emails are due yet',
    });

    const total = signups.sources.reduce((sum, source) => sum + source.count, 0);
    const tagged = signups.sources.filter((source) => source.platform !== 'none').reduce((sum, source) => sum + source.count, 0);
    const connected = signups.status !== 'not_connected' && total > 0;
    measures.push({
      key: 'signup_tags', label: 'Sign-ups with a source tag',
      score: connected ? percent(tagged, total) : null,
      detail: connected ? `${tagged} of ${total} sign-ups came through a tracked link` : 'Sign-up sources are not connected yet',
    });
  } else {
    const from = signups.sources.filter((source) => source.platform === channel).reduce((sum, source) => sum + source.count, 0);
    measures.push({
      key: 'signups_channel', label: 'Sign-ups from this channel',
      score: null,
      detail: signups.status === 'not_connected' || signups.sources.length === 0 ? 'Sign-up sources are not connected yet' : `${from} sign-ups from this channel's tracked links (not scored)`,
    });
  }

  const scored = measures.filter((measure) => measure.score !== null);
  const score = scored.length >= MIN_SCORED_MEASURES
    ? Math.round(scored.reduce((sum, measure) => sum + (measure.score ?? 0), 0) / scored.length) : null;
  const status = score === null ? null : score >= ON_TRACK_FROM ? 'on_track' : score >= WATCH_FROM ? 'watch' : 'behind';
  const weakestPace = channel === 'all' && pace.length
    ? pace.reduce((lowest, current) => (current.ratio < lowest.ratio ? current : lowest)) : null;

  let gainTotal = 0;
  for (const target of included) {
    if (target.baseline === null || target.target === null) continue;
    const latest = latestCount(counts, target.platform, today);
    if (latest) gainTotal += latest.followers - target.baseline;
  }

  return {
    score, status, measures,
    weakest: weakestPace ? { platform: weakestPace.platform, name: weakestPace.name, score: toScore(weakestPace.ratio) } : null,
    checkpoint: { date: CHECKPOINT_DATE, gain: gainTotal, elapsed: Math.round(elapsed * 1000) / 1000 },
  };
}
