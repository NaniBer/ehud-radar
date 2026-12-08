import { useState } from 'react';
import {
  addDays, formatDay, formatNumber, platformLabel, platforms, useMarketingResource,
  type Channel, type Email, type Overview, type Post, type SignupsReport,
} from './api';
import { DemoChip, ProgressBar } from './shared';

const statusLabels = { on_track: 'On track', watch: 'Watch', behind: 'Behind' } as const;
const emailStatusLabels = { idea: 'Idea', planned: 'Planned', sent: 'Sent' } as const;

export function OverviewView({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [channel, setChannel] = useState<Channel>('all');
  const overview = useMarketingResource<Overview>(`/overview?channel=${channel}`, onSessionExpired);
  const posts = useMarketingResource<{ posts: Post[] }>('/posts', onSessionExpired);
  const emails = useMarketingResource<{ emails: Email[] }>('/emails', onSessionExpired);
  const data = overview.data;

  return <section className="mk-page" aria-labelledby="overview-heading" aria-busy={overview.busy}>
    <h1 id="overview-heading">Overview</h1>
    <p className="intro">{data ? `Where the campaign stands on ${formatDay(data.asOf)}.` : 'Where the campaign stands today.'}</p>
    {overview.error && <div className="mk-state"><p className="error-message" role="alert">{overview.error}</p><button className="text-button" onClick={overview.reload}>Try again</button></div>}
    {!data ? (!overview.error && <p className="mk-muted" role="status">Loading the overview…</p>) : <div className="mk-stack">
      <SubscribersCard signups={data.signups} />
      <HealthCard overview={data} channel={channel} onChannel={setChannel} />
      <FollowersCard overview={data} />
      <div className="mk-columns">
        <UpcomingPosts asOf={data.asOf} posts={posts.data?.posts} error={posts.error} />
        <UpcomingEmails asOf={data.asOf} emails={emails.data?.emails} error={emails.error} />
      </div>
    </div>}
  </section>;
}

function SubscribersCard({ signups }: { signups: SignupsReport }) {
  if (signups.status === 'not_connected' || signups.total === null) {
    return <section className="mk-card" aria-labelledby="subscribers-heading">
      <h2 id="subscribers-heading">Total subscribers</h2>
      <p className="mk-big-text">Not connected yet</p>
      <p className="mk-muted">Radar shows subscriber numbers once the tech team connects sign-ups. Until then nothing is estimated here.</p>
    </section>;
  }
  const demo = signups.status === 'demo';
  const today = signups.daily.at(-1)?.count;
  const stats: [string, number | null | undefined][] = [
    ['Paying', signups.paying], ['In Ethiopia', signups.ethiopia], ['International', signups.international], ['New today', today],
  ];
  return <section className="mk-card" aria-labelledby="subscribers-heading">
    <h2 id="subscribers-heading">Total subscribers</h2>
    <p className="mk-big-number">{formatNumber(signups.total)}{demo && <DemoChip />}</p>
    <dl className="mk-stats">
      {stats.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{typeof value === 'number' ? formatNumber(value) : 'Not reported'}{demo && <DemoChip />}</dd></div>)}
    </dl>
  </section>;
}

function HealthCard({ overview, channel, onChannel }: { overview: Overview; channel: Channel; onChannel: (channel: Channel) => void }) {
  const { health } = overview;
  const demo = overview.signups.status === 'demo';
  const options: { value: Channel; label: string }[] = [{ value: 'all', label: 'All channels' }, ...platforms];
  const share = channel === 'all' ? 4300 : overview.channels.find((item) => item.platform === channel)?.checkpointShare;
  return <section className="mk-card" aria-labelledby="health-heading">
    <h2 id="health-heading">Campaign health</h2>
    <div className="mk-picker" role="group" aria-label="Choose a channel">
      {options.map((option) => <button key={option.value} type="button" aria-pressed={channel === option.value} onClick={() => onChannel(option.value)}>{option.label}</button>)}
    </div>
    <div className="mk-score" aria-live="polite">
      {health.score === null ? <>
        <p className="mk-big-text">Not enough data yet</p>
        <p className="mk-muted">A score needs at least two measures with data.</p>
      </> : <p className="mk-score-line">
        <span className="mk-big-number">{health.score}</span><span className="mk-muted">out of 100</span>
        {health.status && <span className={`mk-badge mk-badge-${health.status}`}>{statusLabels[health.status]}</span>}
      </p>}
    </div>
    <ul className="mk-measures">
      {health.measures.map((measure) => <li key={measure.key}>
        <div className="mk-row-head"><span>{measure.label}</span><span>{measure.score === null ? 'Not scored' : `${measure.score} / 100`}</span></div>
        {measure.score !== null && <ProgressBar value={measure.score} label={measure.label} />}
        <p className="mk-detail">{measure.detail}{demo && (measure.key === 'signup_tags' || measure.key === 'signups_channel') && <DemoChip />}</p>
      </li>)}
    </ul>
    {health.weakest && <p className="mk-note">Weakest channel: <strong>{health.weakest.name}</strong>, {health.weakest.score} out of 100 on follower pace.</p>}
    <p className="mk-detail">{formatNumber(health.checkpoint.gain)} new followers since 26 Nov{share !== undefined ? ` toward about ${formatNumber(share)}` : ''} by the checkpoint on {formatDay(health.checkpoint.date)}.</p>
    <p className="mk-small-print">How the score works: follower pace compares the gain since 26 November with a straight line to 4,300 new followers by 11 January, split across channels by their target growth. Posts and emails count what was due by today. The score is the average of the measures that have data, with On track from 90 and Watch from 60. These measures and cut-offs are a proposal for the team to agree.</p>
  </section>;
}

function FollowersCard({ overview }: { overview: Overview }) {
  return <section className="mk-card" aria-labelledby="followers-heading">
    <h2 id="followers-heading">Followers against target</h2>
    <p className="mk-detail">Baseline recorded 26 Nov 2026. All platforms: {formatNumber(overview.totals.current)} of {formatNumber(overview.totals.target)}.</p>
    <ul className="mk-measures">
      {overview.channels.map((item) => <li key={item.platform}>
        <div className="mk-row-head"><span>{item.name}</span><span>{formatNumber(item.current)} of {formatNumber(item.target)}</span></div>
        <ProgressBar value={item.progress} label={`${item.name} progress to target`} />
        <p className="mk-detail">{item.gained >= 0 ? '+' : ''}{formatNumber(item.gained)} since the baseline · {item.lastCountedOn && item.lastCountedOn !== '2026-11-26' ? `last count ${formatDay(item.lastCountedOn)}` : 'no new count yet'}</p>
      </li>)}
    </ul>
  </section>;
}

function UpcomingPosts({ asOf, posts, error }: { asOf: string; posts?: Post[]; error: string }) {
  const until = addDays(asOf, 6);
  const upcoming = (posts ?? []).filter((post) => post.date >= asOf && post.date <= until);
  return <section className="mk-card" aria-labelledby="upcoming-posts-heading">
    <h2 id="upcoming-posts-heading">Posting in the next 7 days</h2>
    {error ? <p className="error-message" role="alert">{error}</p> : !posts ? <p className="mk-muted">Loading posts…</p>
      : upcoming.length ? <ul className="mk-list">{upcoming.map((post) => <li key={post.id}>
        <span className="mk-list-date">{formatDay(post.date)}</span><span>{platformLabel(post.platform)} · {post.piece}</span>
      </li>)}</ul> : <p className="mk-muted">Nothing is scheduled in the next 7 days.</p>}
  </section>;
}

function UpcomingEmails({ asOf, emails, error }: { asOf: string; emails?: Email[]; error: string }) {
  const upcoming = (emails ?? []).filter((email) => email.status !== 'sent' && (email.sendDate === null || email.sendDate >= asOf)).slice(0, 5);
  return <section className="mk-card" aria-labelledby="upcoming-emails-heading">
    <h2 id="upcoming-emails-heading">Email coming up</h2>
    {error ? <p className="error-message" role="alert">{error}</p> : !emails ? <p className="mk-muted">Loading emails…</p>
      : upcoming.length ? <ul className="mk-list">{upcoming.map((email) => <li key={email.id}>
        <span className="mk-list-date">{email.sendDate ? formatDay(email.sendDate) : 'Date to be set'}</span>
        <span>{email.subject} · {email.audience} · {emailStatusLabels[email.status]}</span>
      </li>)}</ul> : <p className="mk-muted">No emails are waiting to go out.</p>}
  </section>;
}
