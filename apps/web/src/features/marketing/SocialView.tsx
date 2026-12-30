import { useState, type FormEvent } from 'react';
import {
  contentTypes, formatDay, formatNumber, marketingRequest, MarketingError, optionalWholeNumber, platformLabel, platforms,
  postLanguages, safeHttpUrl, useMarketingResource, type ContentType, type Overview, type Platform, type Post, type PostLanguage,
  type PostStatus,
} from './api';
import { SrOnly } from './shared';
import { BufferInsights } from './BufferInsights';
import { ActivityLog } from './ActivityLog';

type Props = { csrfToken: string; onSessionExpired: () => void; onDirtyChange: (dirty: boolean) => void };

// The plan has no posts on Wednesdays or Sundays. This is a reminder only and never blocks saving.
function postingRhythmNote(date: string) {
  if (!date) return 'Leave the date empty if it is still to be set.';
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (day === 0) return 'Warning: the plan has no posts on Sundays. You can still save this post.';
  if (day === 3) return 'Warning: the plan has no posts on Wednesdays. You can still save this post.';
  return `${formatDay(date)} is a posting day.`;
}

function errorText(cause: unknown, onSessionExpired: () => void) {
  if (cause instanceof MarketingError && cause.status === 401) onSessionExpired();
  return cause instanceof Error ? cause.message : 'Could not save. Try again.';
}

export function SocialView({ csrfToken, onSessionExpired, onDirtyChange }: Props) {
  const posts = useMarketingResource<{ posts: Post[] }>('/posts', onSessionExpired);
  const overview = useMarketingResource<Overview>('/overview?channel=all', onSessionExpired);
  const [editing, setEditing] = useState<Post | 'new' | null>(null);
  const [notice, setNotice] = useState('');

  function close() { onDirtyChange(false); setEditing(null); }

  return <section className="mk-page" aria-labelledby="social-heading">
    <h1 id="social-heading">Social</h1>
    <p className="intro">Plan posts, log how they did, and record follower counts each week.</p>
    {notice && <p className="save-notice" role="status">{notice}</p>}

    <BufferInsights onSessionExpired={onSessionExpired} />

    <section className="mk-card" aria-labelledby="posts-heading">
      <div className="mk-card-title"><h2 id="posts-heading">Posts</h2>
        {editing === null && <button className="primary-button compact-button" onClick={() => { setNotice(''); setEditing('new'); }}>Add post</button>}</div>
      {editing !== null && <PostForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? null : editing}
        csrfToken={csrfToken} onSessionExpired={onSessionExpired} onDirtyChange={onDirtyChange} onCancel={close}
        onSaved={(message) => { close(); setNotice(message); posts.reload(); overview.reload(); }} />}
      {posts.error ? <div className="mk-state"><p className="error-message" role="alert">{posts.error}</p><button className="text-button" onClick={posts.reload}>Try again</button></div>
        : !posts.data ? <p className="mk-muted" role="status">Loading posts…</p>
        : posts.data.posts.length === 0 ? <p className="mk-muted">No posts planned yet.</p>
        : <div className="mk-table-scroll" tabIndex={0} role="region" aria-label="Planned and published posts"><table className="mk-table">
          <thead><tr><th scope="col">Date</th><th scope="col">Platform</th><th scope="col">Piece</th><th scope="col">Status</th>
            <th scope="col">Type</th><th scope="col">Language</th><th scope="col" className="mk-num">Views</th><th scope="col" className="mk-num">Likes</th><th scope="col" className="mk-num">Comments</th><th scope="col">Link</th><th scope="col"><SrOnly>Actions</SrOnly></th></tr></thead>
          <tbody>{posts.data.posts.map((post) => <tr key={post.id}>
            <td>{formatDay(post.date)}</td><td>{platformLabel(post.platform)}</td><td>{post.piece}</td>
            <td>{post.contentType ?? 'Not set'}</td><td>{post.language ?? 'Not set'}</td>
            <td>{post.status === 'posted' ? 'Posted' : 'Planned'}</td>
            <td className="mk-num">{post.views === null ? 'Not logged' : formatNumber(post.views)}</td>
            <td className="mk-num">{post.likes === null ? 'Not logged' : formatNumber(post.likes)}</td>
            <td className="mk-num">{post.comments === null ? 'Not logged' : formatNumber(post.comments)}</td>
            <td>{post.trackedLink && safeHttpUrl(post.trackedLink) ? <a href={safeHttpUrl(post.trackedLink)!} target="_blank" rel="noopener noreferrer">Open<SrOnly> tracked link for {post.piece}</SrOnly></a> : 'None'}</td>
            <td><button className="link-button" disabled={editing !== null} onClick={() => { setNotice(''); setEditing(post); }}>Edit<SrOnly> {post.piece} on {platformLabel(post.platform)}, {formatDay(post.date)}</SrOnly></button></td>
          </tr>)}</tbody>
        </table></div>}
    </section>

    <FollowerCountsForm overview={overview.data} loadError={overview.error} csrfToken={csrfToken}
      onSessionExpired={onSessionExpired} onDirtyChange={onDirtyChange} onSaved={(message) => { setNotice(message); overview.reload(); }} />

    <ActivityLog onSessionExpired={onSessionExpired} />
  </section>;
}

function PostForm({ initial, csrfToken, onSessionExpired, onDirtyChange, onCancel, onSaved }: Omit<Props, never> & {
  initial: Post | null; onCancel: () => void; onSaved: (message: string) => void;
}) {
  const [fields, setFields] = useState({
    date: initial?.date ?? '', platform: (initial?.platform ?? 'tiktok') as Platform, piece: initial?.piece ?? '',
    contentType: (initial?.contentType ?? '') as ContentType | '', language: (initial?.language ?? '') as PostLanguage | '',
    status: (initial?.status ?? 'planned') as PostStatus, views: initial?.views?.toString() ?? '',
    likes: initial?.likes?.toString() ?? '', comments: initial?.comments?.toString() ?? '', trackedLink: initial?.trackedLink ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function update<K extends keyof typeof fields>(key: K, value: typeof fields[K]) {
    setFields((current) => ({ ...current, [key]: value }));
    onDirtyChange(true);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const views = optionalWholeNumber(fields.views);
    const likes = optionalWholeNumber(fields.likes);
    const comments = optionalWholeNumber(fields.comments);
    if (views === 'invalid' || likes === 'invalid' || comments === 'invalid') { setError('Use whole numbers for views, likes and comments, or leave them empty.'); return; }
    setBusy(true); setError('');
    const body = { date: fields.date, platform: fields.platform, piece: fields.piece.trim(), status: fields.status,
      contentType: fields.contentType || null, language: fields.language || null,
      views, likes, comments, trackedLink: fields.trackedLink.trim() };
    try {
      if (initial) await marketingRequest(`/posts/${encodeURIComponent(initial.id)}`, { method: 'PUT', body: { ...body, version: initial.version }, csrfToken });
      else await marketingRequest('/posts', { method: 'POST', body, csrfToken });
      onSaved(initial ? 'Post updated.' : 'Post added.');
    } catch (cause) { setError(errorText(cause, onSessionExpired)); setBusy(false); }
  }

  return <form className="mk-form" onSubmit={(event) => void save(event)} aria-labelledby="post-form-heading">
    <h3 id="post-form-heading">{initial ? 'Edit post' : 'Add a post'}</h3>
    <div className="mk-form-grid">
      <div className="form-field"><label htmlFor="post-date">Date</label><input id="post-date" type="date" required value={fields.date} onChange={(event) => update('date', event.target.value)} disabled={busy} aria-describedby="post-date-help" />
        <p className="field-help" id="post-date-help">{postingRhythmNote(fields.date)}</p></div>
      <div className="form-field"><label htmlFor="post-platform">Platform</label><select id="post-platform" value={fields.platform} onChange={(event) => update('platform', event.target.value as Platform)} disabled={busy}>
        {platforms.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></div>
      <div className="form-field mk-span-2"><label htmlFor="post-piece">Piece</label><input id="post-piece" required maxLength={200} value={fields.piece} onChange={(event) => update('piece', event.target.value)} disabled={busy} placeholder="For example, Best-of reel" /></div>
      <div className="form-field"><label htmlFor="post-type">Type</label><select id="post-type" value={fields.contentType} onChange={(event) => update('contentType', event.target.value as ContentType | '')} disabled={busy}>
        <option value="">Not set</option>{contentTypes.map((item) => <option key={item} value={item}>{item}</option>)}</select></div>
      <div className="form-field"><label htmlFor="post-language">Language</label><select id="post-language" value={fields.language} onChange={(event) => update('language', event.target.value as PostLanguage | '')} disabled={busy}>
        <option value="">Not set</option>{postLanguages.map((item) => <option key={item} value={item}>{item}</option>)}</select></div>
      <div className="form-field"><label htmlFor="post-status">Status</label><select id="post-status" value={fields.status} onChange={(event) => update('status', event.target.value as PostStatus)} disabled={busy}>
        <option value="planned">Planned</option><option value="posted">Posted</option></select></div>
      <div className="form-field"><label htmlFor="post-views">Views</label><input id="post-views" inputMode="numeric" value={fields.views} onChange={(event) => update('views', event.target.value)} disabled={busy} /></div>
      <div className="form-field"><label htmlFor="post-likes">Likes</label><input id="post-likes" inputMode="numeric" value={fields.likes} onChange={(event) => update('likes', event.target.value)} disabled={busy} /></div>
      <div className="form-field"><label htmlFor="post-comments">Comments</label><input id="post-comments" inputMode="numeric" value={fields.comments} onChange={(event) => update('comments', event.target.value)} disabled={busy} /></div>
      <div className="form-field mk-span-2"><label htmlFor="post-link">Tracked link</label><input id="post-link" type="url" maxLength={2000} value={fields.trackedLink} onChange={(event) => update('trackedLink', event.target.value)} disabled={busy} placeholder="https://" /></div>
    </div>
    {error && <p className="error-message" role="alert">{error}</p>}
    <div className="mk-actions"><button className="primary-button compact-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save post'}</button><button className="text-button" type="button" onClick={onCancel} disabled={busy}>Cancel</button></div>
  </form>;
}

function FollowerCountsForm({ overview, loadError, csrfToken, onSessionExpired, onDirtyChange, onSaved }: Props & {
  overview: Overview | null; loadError: string; onSaved: (message: string) => void;
}) {
  const [date, setDate] = useState('');
  const [values, setValues] = useState<Record<Platform, string>>({ youtube: '', tiktok: '', instagram: '', linkedin: '', telegram: '', x: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const countedOn = date || overview?.asOf || '';

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !countedOn) return;
    const entries = platforms.map((item) => [item.value, optionalWholeNumber(values[item.value])] as const).filter(([, value]) => value !== null);
    if (!entries.length) { setError('Enter at least one follower count.'); return; }
    if (entries.some(([, value]) => value === 'invalid')) { setError('Use whole numbers for follower counts.'); return; }
    setBusy(true); setError('');
    const saved: string[] = [];
    try {
      for (const [platform, followers] of entries) {
        await marketingRequest('/followers', { method: 'PUT', body: { platform, countedOn, followers }, csrfToken });
        saved.push(platformLabel(platform));
      }
      setValues({ youtube: '', tiktok: '', instagram: '', linkedin: '', telegram: '', x: '' });
      onDirtyChange(false);
      onSaved(`Saved follower counts for ${formatDay(countedOn)}: ${saved.join(', ')}.`);
    } catch (cause) {
      const message = errorText(cause, onSessionExpired);
      setError(saved.length ? `Saved ${saved.join(', ')}, then stopped: ${message}` : message);
    } finally { setBusy(false); }
  }

  return <section className="mk-card" aria-labelledby="followers-form-heading">
    <h2 id="followers-form-heading">Weekly follower counts</h2>
    <p className="mk-detail">Enter each platform's follower count, ideally every Monday. The placeholders show the current count. Saving again for the same day replaces that day's count.</p>
    {loadError && <p className="error-message" role="alert">{loadError}</p>}
    <form className="mk-form" onSubmit={(event) => void save(event)}>
      <div className="mk-form-grid">
        <div className="form-field"><label htmlFor="followers-date">Counted on</label><input id="followers-date" type="date" required value={countedOn} onChange={(event) => { setDate(event.target.value); onDirtyChange(true); }} disabled={busy} /></div>
        {platforms.map((item) => {
          const current = overview?.channels.find((channel) => channel.platform === item.value)?.current;
          return <div className="form-field" key={item.value}><label htmlFor={`followers-${item.value}`}>{item.label}</label>
            <input id={`followers-${item.value}`} inputMode="numeric" value={values[item.value]} placeholder={current == null ? '' : String(current)}
              onChange={(event) => { setValues((currentValues) => ({ ...currentValues, [item.value]: event.target.value })); onDirtyChange(true); }} disabled={busy} /></div>;
        })}
      </div>
      {error && <p className="error-message" role="alert">{error}</p>}
      <div className="mk-actions"><button className="primary-button compact-button" type="submit" disabled={busy || !countedOn}>{busy ? 'Saving…' : 'Save counts'}</button></div>
    </form>
  </section>;
}
