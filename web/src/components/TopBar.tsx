'use client';

import type { ReactNode } from 'react';

/**
 * The main area's 38px bar: a breadcrumb on the left, then the view switch
 * (`children`, usually a `Segmented`) and the ⚙ menu on the right.
 */
export function TopBar({ title, children, settings }: {
  title: ReactNode;
  children?: ReactNode;
  settings: ReactNode;
}) {
  return (
    <div className="mb-3 flex h-[38px] items-center gap-3 border-b border-[var(--color-border)]">
      <nav
        aria-label="breadcrumb"
        className="min-w-0 flex-1 truncate text-sm text-[var(--color-text)]"
      >
        {title}
      </nav>
      {children !== undefined && <div className="shrink-0">{children}</div>}
      {settings}
    </div>
  );
}
