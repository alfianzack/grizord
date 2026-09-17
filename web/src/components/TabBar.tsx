'use client';

import { useState } from 'react';
import type { Tab, TabKind } from '@/lib/tabs';

export function TabBar({
  tabs, activeId, onActivate, onClose, onRename, onAdd,
}: {
  tabs: Tab[];
  activeId: string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onAdd: (kind: TabKind) => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);

  return (
    // No overflow-x-auto here: it creates a clipping context, which silently
    // swallowed the dropdown that used to live under "+". Tabs wrap instead.
    <div className="flex flex-wrap items-center gap-1">
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        return (
          <div
            key={tab.id}
            className={`flex shrink-0 items-center gap-2 rounded-t px-3 py-1.5 text-sm ${
              active
                ? 'bg-[#0e0c0b] text-[var(--color-text)]'
                : 'bg-[#0e0c0b]/50 text-[var(--color-muted)]'
            }`}
          >
            {renaming === tab.id ? (
              <input
                autoFocus
                defaultValue={tab.title}
                aria-label="tab name"
                onBlur={(e) => { onRename(tab.id, e.target.value); setRenaming(null); }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') setRenaming(null);
                }}
                className="w-28 rounded bg-transparent px-1 text-sm outline-none ring-1 ring-[var(--color-accent)]"
              />
            ) : (
              <button
                type="button"
                onClick={() => onActivate(tab.id)}
                onDoubleClick={() => setRenaming(tab.id)}
                title="double-click to rename"
                className="whitespace-nowrap"
              >
                {tab.title}
                {tab.kind === 'terminals' && tab.terminalIds.length > 0 && (
                  <span className="ml-1.5 text-xs text-[var(--color-muted)]">
                    {tab.terminalIds.length}
                  </span>
                )}
              </button>
            )}
            {tabs.length > 1 && (
              <button
                type="button"
                onClick={() => onClose(tab.id)}
                aria-label={`close ${tab.title}`}
                className="text-[var(--color-muted)] hover:text-[var(--color-text)]"
              >
                ✕
              </button>
            )}
          </div>
        );
      })}

      {/* One click, one new tab. Each tab holds as many terminals as you like. */}
      <button
        type="button"
        onClick={() => onAdd('terminals')}
        aria-label="new tab"
        title="New tab (Ctrl+T)"
        className="shrink-0 rounded px-2.5 py-1.5 text-sm text-[#2a1a06] hover:bg-[#0e0c0b] hover:text-[var(--color-text)]"
      >
        +
      </button>
      <button
        type="button"
        onClick={() => onAdd('agents')}
        className="shrink-0 rounded px-2 py-1.5 text-xs text-[#5c3a0d] hover:bg-[#0e0c0b] hover:text-[var(--color-text)]"
      >
        + agents
      </button>
    </div>
  );
}
