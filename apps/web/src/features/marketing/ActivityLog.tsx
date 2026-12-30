import { useState } from 'react';
import { formatDay, platformLabel, useMarketingResource, type ActivityEvent, type ActivityLogData } from './api';

const kinds = [
  { value: '', label: 'Everything' },
  { value: 'snapshot_saved', label: 'Snapshots saved' },
  { value: 'snapshot_failed', label: 'Snapshots failed' },
  { value: 'follower_added', label: 'Follower counts added' },
  { value: 'follower_changed', label: 'Follower counts changed' },
  { value: 'follower_removed', label: 'Follower counts removed' },
  { value: 'api_started', label: 'Radar started' },
  { value: 'outage', label: 'Radar was down' },
  { value: 'database_outage', label: 'Database was unreachable' },
  { value: 'note', label: 'Notes' },
] as const;

const labels: Record<string, string> = Object.fromEntries(kinds.filter((kind) => kind.value).map((kind) => [kind.value, kind.label]));

// Times are shown in Addis Ababa, where the team works.
function formatTime(iso: string) {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Addis_Ababa' }).format(new Date(iso));
}

// "instagram 2026-12-30" becomes "Instagram, 30 Dec 2026".
function subjectText(event: ActivityEvent) {
  const match = /^(\w+) (\d{4}-\d{2}-\d{2})$/.exec(event.subject);
  if (event.kind.startsWith('follower_') && match) return `${platformLabel(match[1]!)}, ${formatDay(match[2]!)}`;
  if (event.kind.startsWith('snapshot_') && /^\d{4}-\d{2}-\d{2}$/.test(event.subject)) return formatDay(event.subject);
  return event.subject;
}

function changeText(event: ActivityEvent) {
  if (event.oldValue !== null && event.newValue !== null && event.kind === 'follower_changed') return `${Number(event.oldValue).toLocaleString('en-US')} to ${Number(event.newValue).toLocaleString('en-US')}`;
  if (event.kind === 'follower_added' && event.newValue !== null) return `${Number(event.newValue).toLocaleString('en-US')}`;
  if (event.kind === 'follower_removed' && event.oldValue !== null) return `was ${Number(event.oldValue).toLocaleString('en-US')}`;
  return '';
}

export function ActivityLog({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [kind, setKind] = useState('');
  const log = useMarketingResource<ActivityLogData>(`/events?limit=100${kind ? `&kind=${kind}` : ''}`, onSessionExpired);
  const snapshot = log.data?.snapshot;

  return <section className="mk-card" aria-labelledby="activity-heading">
    <div className="mk-card-title"><h2 id="activity-heading">Activity log</h2>
      <label className="mk-inline-field">Show <select value={kind} onChange={(event) => setKind(event.target.value)}>
        {kinds.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label></div>
    <p className="mk-muted">Daily Buffer snapshots, follower count changes, restarts and outages, newest first. Times are Addis Ababa time.</p>
    {snapshot?.overdue && <p className="error-message" role="alert">
      {snapshot.fetchedAt
        ? `No Buffer snapshot has been saved for ${Math.round(snapshot.hoursAgo ?? 0)} hours. The last one was on ${formatTime(snapshot.fetchedAt)}. Radar saves one about every 6 hours, so something is wrong.`
        : 'No Buffer snapshot has been saved yet.'}</p>}
    {log.error ? <div className="mk-state"><p className="error-message" role="alert">{log.error}</p><button className="text-button" onClick={log.reload}>Try again</button></div>
      : !log.data ? <p className="mk-muted" role="status">Loading the log…</p>
      : log.data.events.length === 0 ? <p className="mk-muted">Nothing has been logged yet.</p>
      : <div className="mk-table-scroll" tabIndex={0} role="region" aria-label="Activity log"><table className="mk-table">
        <thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col">About</th><th scope="col">Number</th><th scope="col">Who</th><th scope="col">Details</th></tr></thead>
        <tbody>{log.data.events.map((event) => <tr key={event.id}>
          <td>{formatTime(event.at)}</td><td>{labels[event.kind] ?? event.kind}</td><td>{subjectText(event)}</td>
          <td>{changeText(event)}</td><td>{event.actor}</td><td>{event.detail}</td>
        </tr>)}</tbody>
      </table></div>}
  </section>;
}
