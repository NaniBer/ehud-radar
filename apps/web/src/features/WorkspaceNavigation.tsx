export type WorkspaceView = 'overview' | 'social' | 'signups' | 'email' | 'prospects' | 'discovery';

export const workspaceViews: { view: WorkspaceView; label: string }[] = [
  { view: 'overview', label: 'Overview' },
  { view: 'social', label: 'Social' },
  { view: 'signups', label: 'Sign-ups' },
  { view: 'email', label: 'Email planner' },
  { view: 'prospects', label: 'Prospects' },
  { view: 'discovery', label: 'Discovery' },
];

export function isWorkspaceView(value: string | null): value is WorkspaceView {
  return workspaceViews.some((item) => item.view === value);
}

export function viewHref(view: WorkspaceView) {
  return `/?view=${view}`;
}

export function WorkspaceNavigation({ active, onNavigate }: {
  active: WorkspaceView; onNavigate: (view: WorkspaceView) => void;
}) {
  return <nav className="workspace-navigation" aria-label="Workspace">
    {workspaceViews.map(({ view, label }) => <button key={view} aria-current={active === view ? 'page' : undefined}
      onClick={() => { if (active !== view) onNavigate(view); }}>{label}</button>)}
  </nav>;
}
