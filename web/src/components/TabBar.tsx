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
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="flex items-center gap-1 overflow-x-auto">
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

      <div className="relative shrink-0">
        <button
          type="button"
          onClick={() => setMenuOpen((o) => !o)}
          aria-label="new tab"
          className="rounded px-2 py-1 text-sm text-[#2a1a06] hover:bg-[#0e0c0b] hover:text-[var(--color-text)]"
        >
          +
        </button>
        {menuOpen && (
          <div className="absolute left-0 top-full z-10 mt-1 w-40 rounded border border-[var(--color-border)] bg-[#0e0c0b] py-1 text-sm">
            {(['terminals', 'agents'] as TabKind[]).map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => { onAdd(kind); setMenuOpen(false); }}
                className="block w-full px-3 py-1.5 text-left hover:bg-white/5"
              >
                {kind === 'terminals' ? 'Terminals' : 'Agents'}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
