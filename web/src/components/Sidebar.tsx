'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Project } from '@grid-agent/shared';
import type { Chat, Selection, WorkspaceState } from '@/lib/workspace';
import { Logo } from './Logo';

export interface SidebarProps {
  state: WorkspaceState;
  projects: Project[];
  /** False in the browser build, where only the SDK agents exist. */
  desktop: boolean;
  /** The pre-rendered ConnectionsList. */
  connections: ReactNode;
  /** Chat ids whose shell is still running; others show a grey dot. */
  liveChatIds: Set<string>;
  onSelect(sel: Selection): void;
  onToggle(projectId: string): void;
  onOpenFolder(): void;
  onNewChat(projectId: string): void;
  onActivateChat(projectId: string, chatId: string): void;
  onRenameChat(chatId: string, title: string): void;
  onCloseChat(chatId: string): void;
  onRemoveProject(projectId: string): void;
  /** Theme and scheme pickers. */
  footer: ReactNode;
}

const row = 'flex items-center gap-1 rounded px-2 py-1 text-sm hover:bg-[var(--color-panel)]';
const selectedRow = 'bg-[var(--color-panel)] text-[var(--color-accent)]';
const sectionTitle = 'text-xs font-semibold uppercase tracking-wide text-[var(--color-muted)]';

/** Right-click menu for a project: dismissed by any click or Escape. */
function ProjectMenu({ at, onRemove, onDone }: {
  at: { x: number; y: number };
  onRemove: () => void;
  onDone: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onDone(); };
    window.addEventListener('click', onDone);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onDone);
      window.removeEventListener('keydown', onKey);
    };
  }, [onDone]);

  return (
    <div
      role="menu"
      style={{ left: at.x, top: at.y }}
      className="fixed z-50 min-w-32 rounded border border-[var(--color-border)] bg-[var(--color-panel)] py-1 shadow-lg"
    >
      <button
        type="button"
        role="menuitem"
        className="block w-full px-3 py-1.5 text-left text-xs text-[var(--color-err)] hover:bg-[var(--color-border)]"
        onClick={() => { onRemove(); onDone(); }}
      >
        Remove from sidebar
      </button>
    </div>
  );
}

/** One chat row; double-click swaps the title for an inline rename input. */
function ChatRow({ chat, live, selected, onActivate, onRename, onClose }: {
  chat: Chat;
  live: boolean;
  selected: boolean;
  onActivate: () => void;
  onRename: (title: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // Enter and Escape unmount the input, which can still deliver a blur; this
  // makes sure a finished edit is never committed a second time.
  const done = useRef(false);

  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = draft?.trim() ?? '';
    setDraft(null);
    if (commit && next && next !== chat.title) onRename(next);
  };

  return (
    <li className={`group ${row} pl-6 ${selected ? selectedRow : ''}`}>
      <span
        data-testid={`dot-${chat.id}`}
        data-live={live}
        className={`h-2 w-2 shrink-0 rounded-full ${live ? 'bg-[var(--color-run)]' : 'bg-[var(--color-muted)] opacity-50'}`}
      />
      {draft === null ? (
        <button
          type="button"
          aria-current={selected ? 'page' : undefined}
          onClick={onActivate}
          onDoubleClick={() => { done.current = false; setDraft(chat.title); }}
          className="min-w-0 flex-1 truncate text-left"
        >
          {chat.title}
        </button>
      ) : (
        <input
          autoFocus
          aria-label={`rename ${chat.title}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') finish(true);
            else if (e.key === 'Escape') finish(false);
          }}
          onBlur={() => finish(true)}
          className="min-w-0 flex-1 rounded border border-[var(--color-border)] bg-[var(--color-bg)] px-1 text-sm"
        />
      )}
      <button
        type="button"
        aria-label={`close ${chat.title}`}
        onClick={onClose}
        className="rounded px-1 text-xs text-[var(--color-muted)] opacity-0 hover:text-[var(--color-text)] focus:opacity-100 group-hover:opacity-100"
      >
        ✕
      </button>
    </li>
  );
}

export function Sidebar(p: SidebarProps) {
  const [menu, setMenu] = useState<{ projectId: string; x: number; y: number } | null>(null);
  const sel = p.state.selection;

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col gap-2 border-r border-[var(--color-border)] bg-[var(--color-bg)] p-2">
      <div className="flex items-center gap-2 px-2 pb-1 pt-1">
        <Logo size={18} />
        <span className="text-sm font-semibold tracking-tight">Grid Agent</span>
      </div>
      {/*
        Home and Projects take the free space and scroll on their own, so a
        long project list never pushes Connections, Agents and the pickers
        off the bottom of the window.
      */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
      {p.desktop && (
        <>
          <button
            type="button"
            aria-current={sel.kind === 'home' ? 'page' : undefined}
            onClick={() => p.onSelect({ kind: 'home' })}
            className={`${row} w-full text-left ${sel.kind === 'home' ? selectedRow : ''}`}
          >
            Home
          </button>

          <section>
            <div className="flex items-center justify-between px-2 py-1">
              <h2 className={sectionTitle}>Projects</h2>
              <button
                type="button"
                onClick={p.onOpenFolder}
                className="rounded px-1.5 text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]"
              >
                + Open folder
              </button>
            </div>
            <ul>
              {p.projects.map((proj) => {
                const open = p.state.expanded.includes(proj.id);
                const ui = p.state.projects[proj.id];
                const projectSelected = sel.kind === 'project' && sel.projectId === proj.id;
                return (
                  <li key={proj.id}>
                    <div
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenu({ projectId: proj.id, x: e.clientX, y: e.clientY });
                      }}
                      className={`${row} ${projectSelected && ui?.view !== 'chat' ? selectedRow : ''}`}
                    >
                      <button
                        type="button"
                        aria-label={`${open ? 'collapse' : 'expand'} ${proj.name}`}
                        onClick={() => p.onToggle(proj.id)}
                        className="w-4 text-xs text-[var(--color-muted)]"
                      >
                        {open ? '▾' : '▸'}
                      </button>
                      <button
                        type="button"
                        onClick={() => p.onSelect({ kind: 'project', projectId: proj.id })}
                        title={proj.path}
                        className="min-w-0 flex-1 truncate text-left font-medium"
                      >
                        {proj.name}
                      </button>
                      {!proj.exists && <span className="text-xs text-[var(--color-muted)]">(missing)</span>}
                    </div>
                    {open && (
                      <ul>
                        {(ui?.chats ?? []).map((chat) => (
                          <ChatRow
                            key={chat.id}
                            chat={chat}
                            live={p.liveChatIds.has(chat.id)}
                            selected={projectSelected && ui?.view === 'chat' && ui.activeChatId === chat.id}
                            onActivate={() => p.onActivateChat(proj.id, chat.id)}
                            onRename={(title) => p.onRenameChat(chat.id, title)}
                            onClose={() => p.onCloseChat(chat.id)}
                          />
                        ))}
                        <li>
                          <button
                            type="button"
                            onClick={() => p.onNewChat(proj.id)}
                            className={`${row} w-full pl-6 text-left text-[var(--color-muted)] hover:text-[var(--color-text)]`}
                          >
                            + New chat
                          </button>
                        </li>
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      )}
      </div>

      {/* Capped so a long list of saved servers scrolls instead of crowding out Projects. */}
      {p.desktop && <div className="max-h-[40vh] shrink-0 overflow-y-auto">{p.connections}</div>}

      <button
        type="button"
        aria-current={sel.kind === 'agents' ? 'page' : undefined}
        onClick={() => p.onSelect({ kind: 'agents' })}
        className={`${row} w-full text-left ${sel.kind === 'agents' ? selectedRow : ''}`}
      >
        Agents (SDK)
      </button>

      <div className="shrink-0 border-t border-[var(--color-border)] pt-2">{p.footer}</div>

      {menu && (
        <ProjectMenu
          at={menu}
          onRemove={() => p.onRemoveProject(menu.projectId)}
          onDone={() => setMenu(null)}
        />
      )}
    </aside>
  );
}
