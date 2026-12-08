import { formatDay, formatNumber, useMarketingResource, type SignupsReport } from './api';
import { DemoChip } from './shared';

export function SignupsView({ onSessionExpired }: { onSessionExpired: () => void }) {
  const resource = useMarketingResource<{ asOf: string; signups: SignupsReport }>('/signups', onSessionExpired);
  const report = resource.data?.signups;

  return <section className="mk-page" aria-labelledby="signups-heading">
    <h1 id="signups-heading">Sign-ups</h1>
    <p className="intro">How many people sign up, and which posts, links and emails brought them in.</p>
    {resource.error ? <div className="mk-state"><p className="error-message" role="alert">{resource.error}</p><button className="text-button" onClick={resource.reload}>Try again</button></div>
      : !report ? <p className="mk-muted" role="status">Loading sign-ups…</p>
      : report.status === 'not_connected' || report.total === null ? <NotConnected message={report.message} />
      : <Connected report={report} />}
  </section>;
}

function NotConnected({ message }: { message: string }) {
  return <section className="mk-card" aria-labelledby="signups-empty-heading">
    <h2 id="signups-empty-heading">Not connected yet</h2>
    <p>{message}</p>
    <p>To connect it, ask the tech team for read access to:</p>
    <ul className="mk-bullets">
      <li>Sign-ups per day</li>
      <li>Each sign-up's country, so Radar can split Ethiopia and international</li>
      <li>Whether each person is paying</li>
      <li>The source link each sign-up came through, so posts and emails can be credited</li>
    </ul>
    <p className="mk-detail">Radar does not estimate sign-ups in the meantime.</p>
  </section>;
}

function Connected({ report }: { report: SignupsReport }) {
  const demo = report.status === 'demo';
  const daily = report.daily;
  const lastSeven = daily.slice(-7);
  const average = lastSeven.length ? Math.round(lastSeven.reduce((sum, day) => sum + day.count, 0) / lastSeven.length) : null;
  const total = report.total ?? 0;
  const payingShare = report.paying !== null && total > 0 ? Math.round((report.paying / total) * 100) : null;
  const glance: [string, string | null][] = [
    ['Total subscribers', formatNumber(total)],
    ['New today', daily.at(-1) ? formatNumber(daily.at(-1)!.count) : null],
    ['Yesterday', daily.at(-2) ? formatNumber(daily.at(-2)!.count) : null],
    ['7-day average', average === null ? null : formatNumber(average)],
    ['Paying', report.paying === null ? null : `${formatNumber(report.paying)}${payingShare === null ? '' : ` (${payingShare}% of subscribers)`}`],
  ];
  const max = Math.max(1, ...daily.map((day) => day.count));
  const sourceTotal = report.sources.reduce((sum, source) => sum + source.count, 0);

  return <div className="mk-stack">
    {demo && <p className="mk-demo-note">{report.message}</p>}
    <section className="mk-card" aria-labelledby="glance-heading">
      <div className="mk-card-title"><h2 id="glance-heading">At a glance</h2>{demo && <DemoChip />}</div>
      <dl className="mk-stats">
        {glance.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? 'Not reported'}{demo && <DemoChip />}</dd></div>)}
      </dl>
    </section>

    <section className="mk-card" aria-labelledby="daily-heading">
      <div className="mk-card-title"><h2 id="daily-heading">Sign-ups per day</h2>{demo && <DemoChip />}</div>
      {daily.length ? <div className="mk-chart" role="img" aria-label={`Sign-ups per day: ${daily.map((day) => `${formatDay(day.date)} ${day.count}`).join(', ')}`}>
        {daily.map((day) => <div className="mk-chart-column" key={day.date}>
          <span className="mk-chart-value">{day.count}</span>
          <span className="mk-chart-track"><span className="mk-chart-bar" style={{ height: `${Math.round((day.count / max) * 100)}%` }} /></span>
          <span className="mk-chart-label">{day.date.slice(8)}</span>
        </div>)}
      </div> : <p className="mk-muted">No daily numbers reported.</p>}
    </section>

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
      </table></div> : <p className="mk-muted">No sources reported.</p>}
      <p className="mk-detail">"No source tag" counts people who signed up without a tracked link, for example by typing the address. It shows how much is still invisible.</p>
    </section>
  </div>;
}
