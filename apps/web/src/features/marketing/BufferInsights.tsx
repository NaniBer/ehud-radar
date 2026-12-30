import { useState } from 'react';
import { formatNumber, useMarketingResource, safeHttpUrl, type BufferBreakdown, type BufferHistoryRow, type BufferReport, type BufferSlice } from './api';

type Connected = Extract<BufferReport, { status: 'connected' }>;
const networkName = (service: string) => service === 'twitter' ? 'X' : service === 'linkedin' ? 'LinkedIn' : service === 'instagram' ? 'Instagram'
  : service.charAt(0).toUpperCase() + service.slice(1);
const percent = (value: number | null) => value === null ? 'n/a' : `${value.toFixed(1)}%`;
const monthLabel = (value: string) => new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}-01T00:00:00Z`));
const dayLabel = (value: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Addis_Ababa' }).format(new Date(value));
const compact = (value: number) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value);

export function BufferInsights({ onSessionExpired }: { onSessionExpired: () => void }) {
  const resource = useMarketingResource<BufferReport>('/buffer', onSessionExpired);
  const report = resource.data;
  return <section className="mk-card" aria-labelledby="buffer-heading">
    <div className="mk-card-title"><h2 id="buffer-heading">How posts are doing (from Buffer)</h2>
      <button className="text-button" onClick={resource.reload} disabled={resource.busy}>{resource.busy ? 'Loading…' : 'Reload'}</button></div>
    {resource.error ? <div className="mk-state"><p className="error-message" role="alert">{resource.error}</p><button className="text-button" onClick={resource.reload}>Try again</button></div>
      : !report ? <p className="mk-muted" role="status">Loading Buffer numbers…</p>
      : report.status === 'not_connected' ? <p className="mk-muted">{report.message}</p>
      : report.status === 'error' ? <p className="error-message" role="alert">{report.message}</p>
      : <Insights report={report} onSessionExpired={onSessionExpired} />}
  </section>;
}

function Insights({ report, onSessionExpired }: { report: Connected; onSessionExpired: () => void }) {
  const services = report.channels.filter((channel) => channel.totals.posts > 0).map((channel) => channel.service);
  const [choice, setChoice] = useState('all');
  const service = choice === 'all' || services.includes(choice) ? choice : 'all';
  const breakdown = report.breakdowns[service] ?? report.breakdowns.all!;
  const channels = service === 'all' ? report.channels : report.channels.filter((channel) => channel.service === service);
  const totals = service === 'all' ? report.totals : channels[0]!.totals;
  const empty = report.channels.filter((channel) => channel.totals.posts === 0);

  return <div className="mk-stack">
    {report.stale && <p className="mk-demo-note" role="status">Buffer could not be reached ({report.stale.reason}). These are the numbers saved on {dayLabel(report.fetchedAt)}, so they may be out of date.</p>}
    <p className="mk-detail">{formatNumber(report.totals.posts)} posts sent between {report.coveredFrom ? dayLabel(report.coveredFrom) : '?'} and {report.coveredTo ? dayLabel(report.coveredTo) : '?'}.
      Updated {new Date(report.fetchedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.</p>
    <div className="mk-picker" role="group" aria-label="Network">
      {['all', ...services].map((value) => <button key={value} aria-pressed={service === value} onClick={() => setChoice(value)}>{value === 'all' ? 'All networks' : networkName(value)}</button>)}
    </div>

    <h3>Last 30 days</h3>
    <Last30 channels={channels} />

    <h3>Everything Buffer has ({service === 'all' ? 'all networks' : networkName(service)})</h3>
    <dl className="mk-stats">
      <Stat label="Posts" value={formatNumber(totals.posts)} />
      <Stat label="People reached" value={formatNumber(totals.reach)} />
      {totals.views > 0 && <Stat label="Video views" value={formatNumber(totals.views)} />}
      {totals.impressions > 0 && <Stat label="Impressions" value={formatNumber(totals.impressions)} />}
      <Stat label="Reactions" value={formatNumber(totals.reactions)} />
      <Stat label="Comments" value={formatNumber(totals.comments)} />
      <Stat label="Shares" value={formatNumber(totals.shares)} />
      {totals.saves > 0 && <Stat label="Saves" value={formatNumber(totals.saves)} />}
      {totals.follows > 0 && <Stat label="Follows from posts" value={formatNumber(totals.follows)} />}
      <Stat label="Typical post reach" value={totals.medianReach === null ? 'n/a' : formatNumber(totals.medianReach)} />
      <Stat label="Typical engagement" value={percent(totals.medianEngagementRate)} />
    </dl>
    <p className="mk-detail">"Typical" is the middle post, not the average. A few viral posts would otherwise hide what a normal post does.</p>
    {report.concentration.filter((row) => service === 'all' || row.service === service).map((row) =>
      row.posts >= 10 && row.topShare >= 40 && <p key={row.service} className="mk-note">
        <strong>{networkName(row.service)}:</strong> the top {row.topCount} posts of {row.posts} brought {row.topShare}% of all reach. Results depend heavily on a few hits.</p>)}
    {empty.length > 0 && <p className="mk-detail">No sent posts yet on {empty.map((channel) => `${networkName(channel.service)} (${channel.name})`).join(', ')}.</p>}

    <h3>Reach by month</h3>
    <Monthly rows={breakdown.monthly} />

    <h3>Best posts</h3>
    <PostTable rows={breakdown.topPosts} caption="Top posts by people reached" />
    <h3>Latest posts</h3>
    <PostTable rows={breakdown.recentPosts} caption="Most recent posts" />

    <h3>What works best</h3>
    <p className="mk-detail">Typical reach and engagement for the middle post in each group. Groups with fewer than 5 posts are too small to trust.{service === 'all' && ' Instagram reaches far more people than LinkedIn, so pick one network to compare fairly.'}</p>
    <div className="mk-columns">
      <SliceTable title="Day of the week" rows={breakdown.byWeekday} />
      <SliceTable title="Time of day (Addis Ababa)" rows={breakdown.byHour} />
      <SliceTable title="Language" rows={breakdown.byLanguage} />
      <SliceTable title="Post type" rows={breakdown.byFormat} />
      <SliceTable title="Caption length" rows={breakdown.byLength} />
    </div>
    <SavedHistory onSessionExpired={onSessionExpired} />
    <ul className="mk-small-print mk-bullets">{report.notes.map((note) => <li key={note}>{note}</li>)}</ul>
  </div>;
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

function Last30({ channels }: { channels: Connected['channels'] }) {
  const rows = channels.filter((channel) => channel.last30 && channel.totals.posts > 0);
  if (!rows.length) return <p className="mk-muted">Buffer has no numbers for the last 30 days.</p>;
  return <div className="mk-table-scroll" tabIndex={0} role="region" aria-label="Last 30 days by network"><table className="mk-table">
    <thead><tr><th>Network</th><th className="mk-num">Posts</th><th className="mk-num">People reached</th><th className="mk-num">Reactions</th><th className="mk-num">Comments</th><th className="mk-num">Shares</th><th className="mk-num">Engagement</th></tr></thead>
    <tbody>{rows.map((channel) => { const m = channel.last30!; return <tr key={channel.id}>
      <td>{networkName(channel.service)} <span className="mk-muted">{channel.name}</span></td>
      <td className="mk-num">{formatNumber(m.posts)}</td>
      <td className="mk-num">{m.reach === null ? 'n/a' : formatNumber(m.reach)}</td>
      <td className="mk-num">{formatNumber(m.reactions)}</td>
      <td className="mk-num">{formatNumber(m.comments)}</td>
      <td className="mk-num">{m.shares === null ? 'n/a' : formatNumber(m.shares)}</td>
      <td className="mk-num">{percent(m.engagementRate)}</td></tr>; })}</tbody>
  </table></div>;
}

function Monthly({ rows }: { rows: BufferBreakdown['monthly'] }) {
  const max = Math.max(1, ...rows.map((row) => row.reach));
  return <div className="mk-table-scroll" tabIndex={0} role="region" aria-label="Reach by month"><table className="mk-table">
    <thead><tr><th>Month</th><th className="mk-num">Posts</th><th>People reached</th><th className="mk-num">Reactions</th></tr></thead>
    <tbody>{[...rows].reverse().map((row) => <tr key={row.month}>
      <td>{monthLabel(row.month)}</td><td className="mk-num">{row.posts}</td>
      <td><div className="mk-share"><div className="mk-bar" role="img" aria-label={`${formatNumber(row.reach)} people reached`}><span style={{ width: `${Math.max(1, row.reach / max * 100)}%` }} /></div><span style={{ width: '7ch' }}>{compact(row.reach)}</span></div></td>
      <td className="mk-num">{formatNumber(row.reactions)}</td></tr>)}</tbody>
  </table></div>;
}

function PostTable({ rows, caption }: { rows: BufferBreakdown['topPosts']; caption: string }) {
  if (!rows.length) return <p className="mk-muted">No posts yet.</p>;
  return <div className="mk-table-scroll" tabIndex={0} role="region" aria-label={caption}><table className="mk-table">
    <thead><tr><th>Post</th><th>Where</th><th className="mk-num">Reached</th><th className="mk-num">Reactions</th><th className="mk-num">Shares</th><th className="mk-num">Engagement</th></tr></thead>
    <tbody>{rows.map((row) => { const href = row.link ? safeHttpUrl(row.link) : null; return <tr key={row.id}>
      <td>{href ? <a href={href} target="_blank" rel="noreferrer">{row.excerpt}</a> : row.excerpt}<div className="mk-detail">{dayLabel(row.sentAt)}</div></td>
      <td>{networkName(row.service)}<div className="mk-detail">{row.format}</div></td>
      <td className="mk-num">{formatNumber(row.reach)}</td><td className="mk-num">{formatNumber(row.reactions)}</td>
      <td className="mk-num">{formatNumber(row.shares)}</td><td className="mk-num">{percent(row.engagementRate)}</td></tr>; })}</tbody>
  </table></div>;
}

function SliceTable({ title, rows }: { title: string; rows: BufferSlice[] }) {
  if (!rows.length) return null;
  return <div><h3>{title}</h3><table className="mk-table" style={{ minWidth: 0 }}>
    <thead><tr><th>Group</th><th className="mk-num">Posts</th><th className="mk-num">Typical reach</th><th className="mk-num">Typical engagement</th></tr></thead>
    <tbody>{rows.map((row) => <tr key={row.label} style={row.posts < 5 ? { opacity: .55 } : undefined}>
      <td>{row.label}{row.posts < 5 && <span className="mk-detail"> (few posts)</span>}</td><td className="mk-num">{row.posts}</td>
      <td className="mk-num">{row.medianReach === null ? 'n/a' : formatNumber(row.medianReach)}</td><td className="mk-num">{percent(row.medianEngagementRate)}</td></tr>)}</tbody>
  </table></div>;
}

// One row per day the server saved a report. This is how totals can be compared over time, beyond Buffer's own 31-day window.
function SavedHistory({ onSessionExpired }: { onSessionExpired: () => void }) {
  const resource = useMarketingResource<{ history: BufferHistoryRow[] }>('/buffer/history', onSessionExpired);
  const rows = resource.data?.history ?? [];
  return <>
    <h3>Saved history</h3>
    <p className="mk-detail">The server saves these numbers every day, so you can see how they change over time even after Buffer forgets them. A day marked "rebuilt estimate" was filled in afterwards from the posts Buffer holds now, so its numbers are not what Buffer showed that day.</p>
    {resource.error ? <p className="error-message" role="alert">{resource.error}</p>
      : !resource.data ? <p className="mk-muted" role="status">Loading saved history…</p>
      : rows.length === 0 ? <p className="mk-muted">Nothing saved yet. The first report is saved the first time Buffer numbers load.</p>
      : <div className="mk-table-scroll" tabIndex={0} role="region" aria-label="Saved Buffer history"><table className="mk-table">
        <thead><tr><th>Saved on</th><th className="mk-num">Posts so far</th><th className="mk-num">People reached</th><th className="mk-num">Reactions</th><th className="mk-num">Typical engagement</th><th className="mk-num">Posts, last 30 days</th></tr></thead>
        <tbody>{rows.slice(0, 30).map((row) => <tr key={row.takenOn}>
          <td>{dayLabel(`${row.takenOn}T12:00:00Z`)}{row.source === 'rebuilt' && <span className="mk-detail"> (rebuilt estimate)</span>}</td><td className="mk-num">{formatNumber(row.posts)}</td><td className="mk-num">{formatNumber(row.reach)}</td>
          <td className="mk-num">{formatNumber(row.reactions)}</td><td className="mk-num">{percent(row.medianEngagementRate)}</td>
          <td className="mk-num">{row.last30 ? formatNumber(row.last30.posts) : 'n/a'}</td></tr>)}</tbody>
      </table></div>}
  </>;
}
