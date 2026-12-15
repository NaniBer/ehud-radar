import { useState } from 'react';
import { describeChange, formatDay, formatNumber, useMarketingResource, type Change, type SignupsReport, type UsageReport } from './api';
import { DemoChip } from './shared';

export function SignupsView({ onSessionExpired }: { onSessionExpired: () => void }) {
  const resource = useMarketingResource<{ asOf: string; signups: SignupsReport }>('/signups', onSessionExpired);
  const report = resource.data?.signups;

  return <section className="mk-page" aria-labelledby="signups-heading">
    <h1 id="signups-heading">Sign-ups</h1>
    <p className="intro">How many people sign up and use Ehud AI, and what changed since the period before.</p>
    {resource.error ? <div className="mk-state"><p className="error-message" role="alert">{resource.error}</p><button className="text-button" onClick={resource.reload}>Try again</button></div>
      : !report ? <p className="mk-muted" role="status">Loading sign-ups…</p>
      : report.status === 'error' ? <div className="mk-state"><p className="error-message" role="alert">{report.message}</p><button className="text-button" onClick={resource.reload}>Try again</button></div>
      : report.status === 'not_connected' || report.total === null ? <NotConnected message={report.message} />
      : <Connected report={report} />}
    <UsageSection onSessionExpired={onSessionExpired} />
  </section>;
}

function NotConnected({ message }: { message: string }) {
  return <section className="mk-card" aria-labelledby="signups-empty-heading">
    <h2 id="signups-empty-heading">Not connected yet</h2>
    <p>{message}</p>
    <p>To connect it, add the API key for the sign-ups and usage service to the server settings (<code>GTM_API_KEY</code>).</p>
    <p className="mk-detail">Radar does not estimate sign-ups in the meantime.</p>
  </section>;
}

function Connected({ report }: { report: SignupsReport }) {
  const demo = report.status === 'demo';
  const live = report.window;
  const daily = report.daily;
  const lastSeven = daily.slice(-7);
  const average = lastSeven.length ? Math.round(lastSeven.reduce((sum, day) => sum + day.count, 0) / lastSeven.length) : null;
  const total = report.total ?? 0;
  const payingShare = report.paying !== null && total > 0 ? Math.round((report.paying / total) * 100) : null;
  // Live numbers cover whole finished days, so "yesterday" is the last day and today is shown separately as still counting.
  const all = report.allTime;
  const glance: [string, string | null, string?][] = live ? [
    ...(all ? [[`Total sign-ups since ${formatDay(all.since)}`, formatNumber(all.total), 'accounts created; team sub-accounts are not counted'] as [string, string, string]] : []),
    [`Last ${live.days} days`, formatNumber(total), describeChange(live.change, `the ${live.days} days before`)],
    ['Today so far', formatNumber(live.todaySoFar.count), 'still counting, so not compared'],
    ['Yesterday', daily.at(-1) ? formatNumber(daily.at(-1)!.count) : null],
    ['7-day average', average === null ? null : formatNumber(average)],
  ] : [
    ['Total subscribers', formatNumber(total)],
    ['New today', daily.at(-1) ? formatNumber(daily.at(-1)!.count) : null],
    ['Yesterday', daily.at(-2) ? formatNumber(daily.at(-2)!.count) : null],
    ['7-day average', average === null ? null : formatNumber(average)],
    ['Paying', report.paying === null ? null : `${formatNumber(report.paying)}${payingShare === null ? '' : ` (${payingShare}% of subscribers)`}`],
  ];
  const shown = daily.slice(-14);
  const max = Math.max(1, ...shown.map((day) => day.count));
  const sourceTotal = report.sources.reduce((sum, source) => sum + source.count, 0);

  return <div className="mk-stack">
    {demo && <p className="mk-demo-note">{report.message}</p>}
    {report.stale && <p className="mk-demo-note" role="status">The sign-ups service could not be reached ({report.stale}). These are the last numbers it gave, so they may be out of date.</p>}
    <section className="mk-card" aria-labelledby="glance-heading">
      <div className="mk-card-title"><h2 id="glance-heading">At a glance</h2>{demo && <DemoChip />}</div>
      <dl className="mk-stats">
        {glance.map(([label, value, note]) => <div key={label}><dt>{label}</dt><dd>{value ?? 'Not reported'}{demo && <DemoChip />}</dd>{note && <dd className="mk-detail">{note}</dd>}</div>)}
      </dl>
      {live && <p className="mk-detail">Whole days, {formatDay(live.from)} to {formatDay(live.to)}, compared with {formatDay(live.previousFrom)} to {formatDay(live.previousTo)}.
        A day runs from 03:00 to 03:00 Addis Ababa time. Numbers can be up to 5 minutes old.</p>}
    </section>

    <section className="mk-card" aria-labelledby="daily-heading">
      <div className="mk-card-title"><h2 id="daily-heading">Sign-ups per day</h2>{demo && <DemoChip />}</div>
      {shown.length ? <div className="mk-chart" role="img" aria-label={`Sign-ups per day: ${shown.map((day) => `${formatDay(day.date)} ${day.count}`).join(', ')}`}>
        {shown.map((day) => <div className="mk-chart-column" key={day.date}>
          <span className="mk-chart-value">{day.count}</span>
          <span className="mk-chart-track"><span className="mk-chart-bar" style={{ height: `${Math.round((day.count / max) * 100)}%` }} /></span>
          <span className="mk-chart-label">{day.date.slice(8)}</span>
        </div>)}
      </div> : <p className="mk-muted">No daily numbers reported.</p>}
      {live && <p className="mk-detail">The last 14 finished days.</p>}
    </section>

    {all && all.monthly.length > 0 && <MonthlySignups all={all} />}

    <section className="mk-card" aria-labelledby="sources-heading">
      <div className="mk-card-title"><h2 id="sources-heading">Sign-ups by source</h2>{demo && <DemoChip />}</div>
      {report.sources.length ? <div className="mk-table-scroll" tabIndex={0} role="region" aria-label="Sign-ups by source"><table className="mk-table">
        <thead><tr><th scope="col">Source</th><th scope="col">Where</th><th scope="col" className="mk-num">Sign-ups</th><th scope="col">Share</th></tr></thead>
        <tbody>{report.sources.map((source, index) => {
          const share = sourceTotal ? Math.round((source.count / sourceTotal) * 100) : 0;
          return <tr key={`${source.name}-${source.where}-${index}`}>
            <td>{source.name}</td><td>{source.where}</td>
            <td className="mk-num">{formatNumber(source.count)}</td>
            <td><div className="mk-share"><div className="mk-bar" aria-hidden="true"><span style={{ width: `${share}%` }} /></div><span>{share}%</span></div></td>
          </tr>;
        })}</tbody>
        <tfoot><tr><th scope="row" colSpan={2}>Total</th><td className="mk-num">{formatNumber(sourceTotal)}</td><td /></tr></tfoot>
      </table></div> : live ? <>
        <p className="mk-muted">Not available yet. The sign-up feed gives daily totals only.</p>
        <p className="mk-detail">Still missing, and worth asking the tech team for: which source link each sign-up came through (so posts and emails can be credited), how many people are paying, and the split between Ethiopia and international.</p>
      </> : <p className="mk-muted">No sources reported.</p>}
      {!live && <p className="mk-detail">"No source tag" counts people who signed up without a tracked link, for example by typing the address. It shows how much is still invisible.</p>}
    </section>
  </div>;
}

const monthName = (month: string) => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));

function MonthlySignups({ all }: { all: NonNullable<SignupsReport['allTime']> }) {
  const max = Math.max(1, ...all.monthly.map((row) => row.count));
  const lastMonth = all.through.slice(0, 7);
  return <section className="mk-card" aria-labelledby="monthly-heading">
    <div className="mk-card-title"><h2 id="monthly-heading">Sign-ups by month</h2></div>
    <div className="mk-table-scroll" tabIndex={0} role="region" aria-label="Sign-ups by month"><table className="mk-table">
      <thead><tr><th scope="col">Month</th><th scope="col" className="mk-num">Sign-ups</th><th scope="col">Share of the busiest month</th></tr></thead>
      <tbody>{[...all.monthly].reverse().map((row) => <tr key={row.month}>
        <td>{monthName(row.month)}{row.month === lastMonth && <span className="mk-detail"> (to {formatDay(all.through)})</span>}{row.month === all.since.slice(0, 7) && <span className="mk-detail"> (from {formatDay(all.since)})</span>}</td>
        <td className="mk-num">{formatNumber(row.count)}</td>
        <td><div className="mk-share"><div className="mk-bar" role="img" aria-label={`${formatNumber(row.count)} sign-ups`}><span style={{ width: `${Math.max(1, Math.round((row.count / max) * 100))}%` }} /></div></div></td>
      </tr>)}</tbody>
      <tfoot><tr><th scope="row">Total</th><td className="mk-num">{formatNumber(all.total)}</td><td /></tr></tfoot>
    </table></div>
    <p className="mk-detail">Whole finished days only, so today is not included. The feed shows no sign-ups before {formatDay(all.since)}.</p>
  </section>;
}

const periods = [7, 30, 90] as const;
const actionLabel = (action: string) => action.replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase());

function UsageSection({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [days, setDays] = useState<typeof periods[number]>(30);
  const resource = useMarketingResource<UsageReport>(`/usage?days=${days}`, onSessionExpired);
  const report = resource.data;
  return <section className="mk-card" aria-labelledby="usage-heading">
    <div className="mk-card-title"><h2 id="usage-heading">Product usage</h2>
      <div className="mk-picker" role="group" aria-label="Period" style={{ margin: 0 }}>
        {periods.map((value) => <button key={value} aria-pressed={days === value} onClick={() => setDays(value)}>{value} days</button>)}
      </div></div>
    {resource.error ? <div className="mk-state"><p className="error-message" role="alert">{resource.error}</p><button className="text-button" onClick={resource.reload}>Try again</button></div>
      : !report ? <p className="mk-muted" role="status">Loading usage…</p>
      : report.status === 'not_connected' ? <p className="mk-muted">{report.message}</p>
      : report.status === 'error' ? <div className="mk-state"><p className="error-message" role="alert">{report.message}</p><button className="text-button" onClick={resource.reload}>Try again</button></div>
      : <Usage report={report} />}
  </section>;
}

function Usage({ report }: { report: Extract<UsageReport, { status: 'connected' }> }) {
  const against = `the ${report.windowDays} days before`;
  const stats: [string, Change][] = [['People who spent credits', report.summary.activeUsers], ['Generations', report.summary.generations], ['Credits spent', report.summary.creditsUsed]];
  const shown = report.days.slice(-14);
  const max = Math.max(1, ...shown.map((day) => day.generations.value));
  return <div className="mk-stack">
    {report.stale && <p className="mk-demo-note" role="status">The usage service could not be reached ({report.stale}). These are the last numbers it gave, so they may be out of date.</p>}
    <dl className="mk-stats">
      {stats.map(([label, change]) => <div key={label}><dt>{label}</dt><dd>{formatNumber(change.value)}</dd><dd className="mk-detail">{describeChange(change, against)}</dd></div>)}
    </dl>
    <p className="mk-detail">Whole days, {formatDay(report.from)} to {formatDay(report.to)}. "People" counts each person once for the whole period, so it is not the sum of the daily numbers.
      Credits include occasional manual corrections by the team, so a single day can jump.</p>

    <h3>Generations per day</h3>
    <div className="mk-chart" role="img" aria-label={`Generations per day: ${shown.map((day) => `${formatDay(day.date)} ${day.generations.value}`).join(', ')}`}>
      {shown.map((day) => <div className="mk-chart-column" key={day.date}>
        <span className="mk-chart-value">{day.generations.value}</span>
        <span className="mk-chart-track"><span className="mk-chart-bar" style={{ height: `${Math.round((day.generations.value / max) * 100)}%` }} /></span>
        <span className="mk-chart-label">{day.date.slice(8)}</span>
      </div>)}
    </div>
    <p className="mk-detail">The last 14 finished days. Images, videos and music count as generations.</p>

    <h3>Where the credits go</h3>
    <div className="mk-table-scroll" tabIndex={0} role="region" aria-label="Credit spends by type of action"><table className="mk-table">
      <thead><tr><th scope="col">Action</th><th scope="col" className="mk-num">This period</th><th scope="col" className="mk-num">Period before</th><th scope="col" className="mk-num">Change</th></tr></thead>
      <tbody>{report.summary.actionsByType.map((row) => <tr key={row.action}>
        <td>{actionLabel(row.action)}</td><td className="mk-num">{formatNumber(row.value)}</td><td className="mk-num">{formatNumber(row.previous)}</td>
        <td className="mk-num">{row.changePct === null ? 'n/a' : `${row.changePct > 0 ? '+' : ''}${row.changePct.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`}</td></tr>)}</tbody>
    </table></div>
  </div>;
}
