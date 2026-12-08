import type { ReactNode } from 'react';

export function DemoChip() {
  return <span className="mk-demo-chip">Demo data</span>;
}

// Visually hidden text keeps row actions understandable to screen readers.
export function SrOnly({ children }: { children: ReactNode }) {
  return <span className="mk-visually-hidden">{children}</span>;
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  const clamped = Math.min(100, Math.max(0, value));
  return <div className="mk-bar" role="img" aria-label={`${label}: ${clamped} out of 100`}><span style={{ width: `${clamped}%` }} /></div>;
}
