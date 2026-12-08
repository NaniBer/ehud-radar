import { useState } from 'react';
import {
  audiences, formatDay, marketingRequest, MarketingError, optionalWholeNumber, useMarketingResource,
  type Audience, type Email, type EmailStatus, type SignupsReport,
} from './api';
import { DemoChip, SrOnly } from './shared';

type Props = { csrfToken: string; onSessionExpired: () => void; onDirtyChange: (dirty: boolean) => void };
const statusLabels: Record<EmailStatus, string> = { idea: 'Idea', planned: 'Planned', sent: 'Sent' };
const resultFields = [['sent', 'Sent'], ['opens', 'Opens'], ['clicks', 'Clicks'], ['signups', 'Sign-ups'], ['unsubscribes', 'Unsubscribes']] as const;
type ResultKey = typeof resultFields[number][0];

export function EmailView({ csrfToken, onSessionExpired, onDirtyChange }: Props) {
  const emails = useMarketingResource<{ emails: Email[] }>('/emails', onSessionExpired);
  const signups = useMarketingResource<{ signups: SignupsReport }>('/signups', onSessionExpired);
  const [open, setOpen] = useState<Email | 'new' | null>(null);
  const [notice, setNotice] = useState('');
  const demo = signups.data?.signups.status === 'demo';

  function close() { onDirtyChange(false); setOpen(null); }

  return <section className="mk-page" aria-labelledby="email-heading">
    <h1 id="email-heading">Email planner</h1>
    <p className="intro">Plan each email, write the draft, and record how it did. Radar does not send email: copy the draft into your email tool, send it from there, then mark it as sent here.</p>
    {notice && <p className="save-notice" role="status">{notice}</p>}

    <section className="mk-card" aria-labelledby="sends-heading">
      <div className="mk-card-title"><h2 id="sends-heading">Sends</h2>
        <button className="primary-button compact-button" onClick={() => {
          if (open !== null && !window.confirm('Close the open draft? Unsaved changes will be lost.')) return;
          onDirtyChange(false); setNotice(''); setOpen('new');
        }}>New send</button></div>
      {emails.error ? <div className="mk-state"><p className="error-message" role="alert">{emails.error}</p><button className="text-button" onClick={emails.reload}>Try again</button></div>
        : !emails.data ? <p className="mk-muted" role="status">Loading sends…</p>
        : emails.data.emails.length === 0 ? <p className="mk-muted">No emails planned yet. Use New send to add one.</p>
        : <div className="mk-table-scroll" tabIndex={0} role="region" aria-label="Planned emails"><table className="mk-table">
          <thead><tr><th scope="col">Send date</th><th scope="col">Audience</th><th scope="col">Subject</th><th scope="col">Status</th><th scope="col"><SrOnly>Actions</SrOnly></th></tr></thead>
          <tbody>{emails.data.emails.map((email) => <tr key={email.id} aria-current={open !== null && open !== 'new' && open.id === email.id ? 'true' : undefined}>
            <td>{email.sendDate ? formatDay(email.sendDate) : 'Date to be set'}</td><td>{email.audience}</td><td>{email.subject}</td>
            <td><span className={`mk-status mk-status-${email.status}`}>{statusLabels[email.status]}</span></td>
            <td><button className="link-button" onClick={() => {
              if (open !== null && !window.confirm('Close the open draft? Unsaved changes will be lost.')) return;
              onDirtyChange(false); setNotice(''); setOpen(email);
            }}>Open<SrOnly> draft: {email.subject}</SrOnly></button></td>
          </tr>)}</tbody>
        </table></div>}
    </section>

    {open !== null && <EmailEditor key={open === 'new' ? 'new' : `${open.id}-${open.version}`} initial={open === 'new' ? null : open} demo={demo}
      csrfToken={csrfToken} onSessionExpired={onSessionExpired} onDirtyChange={onDirtyChange} onClose={close}
      onSaved={(email, message) => { onDirtyChange(false); setOpen(email); setNotice(message); emails.reload(); }} />}
  </section>;
}

function EmailEditor({ initial, demo, csrfToken, onSessionExpired, onDirtyChange, onClose, onSaved }: Props & {
  initial: Email | null; demo: boolean; onClose: () => void; onSaved: (email: Email, message: string) => void;
}) {
  const [fields, setFields] = useState({
    sendDate: initial?.sendDate ?? '', audience: (initial?.audience ?? 'International') as Audience, subject: initial?.subject ?? '',
    status: (initial?.status ?? 'idea') as EmailStatus, body: initial?.body ?? '', trackedLink: initial?.trackedLink ?? '',
  });
  const [results, setResults] = useState<Record<ResultKey, string>>({
    sent: initial?.sent?.toString() ?? '', opens: initial?.opens?.toString() ?? '', clicks: initial?.clicks?.toString() ?? '',
    signups: initial?.signups?.toString() ?? '', unsubscribes: initial?.unsubscribes?.toString() ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copyNotice, setCopyNotice] = useState('');

  function update<K extends keyof typeof fields>(key: K, value: typeof fields[K]) {
    setFields((current) => ({ ...current, [key]: value }));
    onDirtyChange(true);
  }

  async function save(status: EmailStatus = fields.status) {
    if (busy) return;
    if (!fields.subject.trim()) { setError('Add a subject line.'); return; }
    const parsed = Object.fromEntries(resultFields.map(([key]) => [key, optionalWholeNumber(results[key])])) as Record<ResultKey, number | null | 'invalid'>;
    if (Object.values(parsed).includes('invalid')) { setError('Use whole numbers for results, or leave them empty.'); return; }
    setBusy(true); setError(''); setCopyNotice('');
    const body = { ...fields, status, subject: fields.subject.trim(), trackedLink: fields.trackedLink.trim(), sendDate: fields.sendDate || null, ...parsed };
    try {
      const result = initial
        ? await marketingRequest<{ email: Email }>(`/emails/${encodeURIComponent(initial.id)}`, { method: 'PUT', body: { ...body, version: initial.version }, csrfToken })
        : await marketingRequest<{ email: Email }>('/emails', { method: 'POST', body, csrfToken });
      onSaved(result.email, status === 'sent' && fields.status !== 'sent' ? 'Marked as sent.' : initial ? 'Draft saved.' : 'Send added to the list.');
    } catch (cause) {
      if (cause instanceof MarketingError && cause.status === 401) onSessionExpired();
      setError(cause instanceof Error ? cause.message : 'Could not save. Try again.');
      setBusy(false);
    }
  }

  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(`Subject: ${fields.subject}\n\n${fields.body}`);
      setCopyNotice('Draft copied. Paste it into your email tool.');
    } catch { setCopyNotice('Could not copy. Select the draft text and copy it yourself.'); }
  }

  return <section className="mk-card mk-editor" aria-labelledby="draft-heading">
    <div className="mk-card-title"><h2 id="draft-heading">{initial ? 'Draft' : 'New send'}</h2><button className="text-button" type="button" onClick={onClose} disabled={busy}>Close</button></div>
    <form className="mk-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="mk-form-grid">
        <div className="form-field"><label htmlFor="email-date">Send date</label><input id="email-date" type="date" value={fields.sendDate} onChange={(event) => update('sendDate', event.target.value)} disabled={busy} aria-describedby="email-date-help" />
          <p className="field-help" id="email-date-help">Leave empty if the date is still to be set.</p></div>
        <div className="form-field"><label htmlFor="email-audience">Audience</label><select id="email-audience" value={fields.audience} onChange={(event) => update('audience', event.target.value as Audience)} disabled={busy}>
          {audiences.map((audience) => <option key={audience} value={audience}>{audience}</option>)}</select></div>
        <div className="form-field mk-span-2"><label htmlFor="email-subject">Subject</label><input id="email-subject" required maxLength={200} value={fields.subject} onChange={(event) => update('subject', event.target.value)} disabled={busy} /></div>
        <div className="form-field"><label htmlFor="email-status">Status</label><select id="email-status" value={fields.status} onChange={(event) => update('status', event.target.value as EmailStatus)} disabled={busy}>
          <option value="idea">Idea</option><option value="planned">Planned</option><option value="sent">Sent</option></select></div>
        <div className="form-field"><label htmlFor="email-link">Tracked link</label><input id="email-link" type="url" maxLength={2000} value={fields.trackedLink} onChange={(event) => update('trackedLink', event.target.value)} disabled={busy} placeholder="https://" /></div>
        <div className="form-field mk-span-2"><label htmlFor="email-body">Draft</label><textarea id="email-body" rows={12} maxLength={8000} value={fields.body} onChange={(event) => update('body', event.target.value)} disabled={busy} /></div>
      </div>

      <h3>Results</h3>
      <p className="mk-detail">Fill these in a day or two after the email goes out, from your email tool.</p>
      <div className="mk-form-grid mk-results-grid">
        {resultFields.map(([key, label]) => <div className="form-field" key={key}>
          <label htmlFor={`email-${key}`}>{label}{key === 'signups' && demo && <DemoChip />}</label>
          <input id={`email-${key}`} inputMode="numeric" value={results[key]} disabled={busy}
            onChange={(event) => { setResults((current) => ({ ...current, [key]: event.target.value })); onDirtyChange(true); }} />
        </div>)}
      </div>

      {error && <p className="error-message" role="alert">{error}</p>}
      {copyNotice && <p className="save-notice" role="status">{copyNotice}</p>}
      <div className="mk-actions">
        <button className="primary-button compact-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button className="text-button" type="button" onClick={() => void copyDraft()} disabled={busy || !fields.body}>Copy draft</button>
        {fields.status !== 'sent' && <button className="text-button" type="button" onClick={() => void save('sent')} disabled={busy}>Mark as sent</button>}
        <button className="text-button" type="button" onClick={onClose} disabled={busy}>Close</button>
      </div>
    </form>
  </section>;
}
