import { useCallback, useEffect, useRef } from 'react';
import { WorkspaceNavigation, viewHref, type WorkspaceView } from '../WorkspaceNavigation';
import { OverviewView } from './OverviewView';
import { SocialView } from './SocialView';
import { SignupsView } from './SignupsView';
import { EmailView } from './EmailView';

export function MarketingWorkspace({ view, csrfToken, username, onSessionExpired, onLogout, logoutBusy, logoutError }: {
  view: Extract<WorkspaceView, 'overview' | 'social' | 'signups' | 'email'>;
  csrfToken: string; username: string; onSessionExpired: () => void; onLogout: () => void; logoutBusy: boolean; logoutError: string;
}) {
  // Unsaved drafts are tracked here so navigating away asks first.
  const dirty = useRef(false);
  const onDirtyChange = useCallback((value: boolean) => { dirty.current = value; }, []);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty.current) event.preventDefault(); };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);

  function leave(action: () => void) {
    if (dirty.current && !window.confirm('You have unsaved changes. Leave this page and discard them?')) return;
    dirty.current = false;
    action();
  }

  return <main className="workspace-main marketing-workspace">
    <div className="workspace-account"><span>Shared workspace · {username}</span><button className="link-button" disabled={logoutBusy} onClick={() => leave(onLogout)}>{logoutBusy ? 'Signing out…' : 'Sign out'}</button></div>
    {logoutError && <p className="error-message" role="alert">{logoutError}</p>}
    <WorkspaceNavigation active={view} onNavigate={(next) => leave(() => window.location.assign(viewHref(next)))} />
    {view === 'overview' && <OverviewView csrfToken={csrfToken} onSessionExpired={onSessionExpired} />}
    {view === 'social' && <SocialView csrfToken={csrfToken} onSessionExpired={onSessionExpired} onDirtyChange={onDirtyChange} />}
    {view === 'signups' && <SignupsView onSessionExpired={onSessionExpired} />}
    {view === 'email' && <EmailView csrfToken={csrfToken} onSessionExpired={onSessionExpired} onDirtyChange={onDirtyChange} />}
  </main>;
}
