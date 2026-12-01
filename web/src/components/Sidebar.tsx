'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { EarlierChat, Project } from '@grid-agent/shared';
import { relativeAge } from '@/lib/format';
import { sidebarTabOf, type Chat, type Selection, type SidebarTab, type WorkspaceState } from '@/lib/workspace';
import { Logo } from './Logo';
import { Segmented } from './Segmented';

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
  /** Global "+ New chat": goes to Home. */
  onNewChat(): void;
  /** Hover "+" on a project group: starts a chat there at once. */
  onNewChatIn(projectId: string): void;
  onActivateChat(projectId: string, chatId: string): void;
  onRenameChat(chatId: string, title: string): void;
  onCloseChat(chatId: string): void;
  onRemoveProject(projectId: string): void;
  onSidebarTab(tab: SidebarTab): void;
  /** Earlier Claude Code sessions per project id; undefined until loaded. */
  earlier: Record<string, EarlierChat[] | undefined>;
  /** Asked once per open project that has no list yet. */
  onLoadEarlier(projectId: string): void;
  onOpenEarlier(projectId: string, chat: EarlierChat): void;
}

const EARLIER_SHOWN = 5;
const SOURCE_TAG = { terminal: 'terminal', vscode: 'VS Code' } as const;

/** A project's "Earlier chats": collapsed by default, five rows, then Show more. */
function EarlierChats({ chats, forceOpen, onOpen }: {
  chats: EarlierChat[];
  /** A search with matches here shows them without a click. */
  forceOpen: boolean;
  onOpen: (chat: EarlierChat) => void;
}) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  if (chats.length === 0) return null;
  const shown = open || forceOpen;
  const rows = all || forceOpen ? chats : chats.slice(0, EARLIER_SHOWN);
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`${row} w-full pl-5 text-left text-xs text-[var(--color-muted)]`}
      >
        <span aria-hidden className="w-3">{shown ? '▾' : '▸'}</span>
        Earlier chats ({chats.length})
      </button>
      {shown && (
        <ul>
          {rows.map((c) => (
            <li key={c.sdkSessionId}>
              <button
                type="button"
                onClick={() => onOpen(c)}
                title={c.title}
                className={`${row} w-full pl-8 text-left text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]`}
              >
                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                {c.source && (
                  <span className="shrink-0 rounded border border-[var(--color-border)] px-1 text-[10px]">
                    {SOURCE_TAG[c.source]}
                  </span>
                )}
                <span className="shrink-0 text-[10px] opacity-70">{relativeAge(c.lastModified)}</span>
              </button>
            </li>
          ))}
          {!all && !forceOpen && chats.length > EARLIER_SHOWN && (
            <li>
              <button
                type="button"
                onClick={() => setAll(true)}
                className={`${row} w-full pl-8 text-left text-xs text-[var(--color-muted)]`}
              >
                Show {chats.length - EARLIER_SHOWN} more…
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

const row = 'flex items-center gap-1 rounded-md px-2 py-1 text-sm hover:bg-[var(--color-panel)]';
const selectedRow = 'bg-[var(--color-panel)] text-[var(--color-accent)]';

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
    <li className={`group ${row} pl-5 ${selected ? selectedRow : ''}`}>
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
  const [query, setQuery] = useState('');
  const sel = p.state.selection;
  const tab = sidebarTabOf(p.state);
  const q = query.trim().toLowerCase();

  // Each open project's earlier sessions are fetched once, when first unfolded.
  const { earlier, onLoadEarlier, desktop, projects, state } = p;
  useEffect(() => {
    if (!desktop) return;
    for (const proj of projects) {
      if (state.expanded.includes(proj.id) && earlier[proj.id] === undefined) onLoadEarlier(proj.id);
    }
  }, [desktop, projects, state.expanded, earlier, onLoadEarlier]);

  const agentsRow = (
    <button
      type="button"
      aria-current={sel.kind === 'agents' ? 'page' : undefined}
      onClick={() => p.onSelect({ kind: 'agents' })}
      className={`${row} w-full text-left ${sel.kind === 'agents' ? selectedRow : ''}`}
    >
      Agents (SDK)
    </button>
  );

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col gap-2 border-r border-[var(--color-border)] bg-[var(--color-sidebar)] p-2">
      <div className="flex items-center gap-2 px-2 pb-1 pt-1">
        <Logo size={18} />
        <span className="text-sm font-semibold tracking-tight">Grid Agent</span>
      </div>

      {!p.desktop ? (
        agentsRow
      ) : (
        <>
          <button type="button" onClick={p.onNewChat} className={`${row} w-full text-left font-medium`}>
            <span
              aria-hidden
              className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-accent)] text-sm leading-none text-white"
            >
              +
            </span>
            New chat
          </button>

          <Segmented<SidebarTab>
            label="Sidebar"
            options={[{ id: 'chats', label: 'Chats' }, { id: 'servers', label: 'Servers' }]}
            value={tab}
            onChange={p.onSidebarTab}
          />

          {tab === 'servers' ? (
            <div className="min-h-0 flex-1 overflow-y-auto">{p.connections}</div>
          ) : (
            <>
              <input
                type="text"
                aria-label="search chats"
                placeholder="Search chats"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1 text-xs placeholder:text-[var(--color-muted)]"
              />
              <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
                <ul>
                  {p.projects.map((proj) => {
                    const ui = p.state.projects[proj.id];
                    const chats = (ui?.chats ?? []).filter((c) => !q || c.title.toLowerCase().includes(q));
                    // An earlier session already open as a chat is listed once, as the chat.
                    const openSessions = new Set((ui?.chats ?? []).map((c) => c.sessionId).filter(Boolean));
                    const resuming = new Set((ui?.chats ?? []).map((c) => c.resumeSdkSessionId).filter(Boolean));
                    const older = (p.earlier[proj.id] ?? [])
                      .filter((c) => !resuming.has(c.sdkSessionId))
                      .filter((c) => !c.gridSessionId || !openSessions.has(c.gridSessionId))
                      .filter((c) => !q || c.title.toLowerCase().includes(q));
                    if (q && chats.length === 0 && older.length === 0) return null;
                    // A search reveals its matches even inside collapsed groups.
                    const open = q ? true : p.state.expanded.includes(proj.id);
                    const projectSelected = sel.kind === 'project' && sel.projectId === proj.id;
                    return (
                      <li key={proj.id} className="mt-1">
                        <div
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setMenu({ projectId: proj.id, x: e.clientX, y: e.clientY });
                          }}
                          className={`group flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-[var(--color-muted)] hover:bg-[var(--color-panel)] ${projectSelected && ui?.view !== 'chat' ? 'bg-[var(--color-panel)]' : ''}`}
                        >
                          <button
                            type="button"
                            aria-label={`${open ? 'collapse' : 'expand'} ${proj.name}`}
                            onClick={() => p.onToggle(proj.id)}
                            className="w-4"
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
                          {!proj.exists && <span>(missing)</span>}
                          <button
                            type="button"
                            aria-label={`new chat in ${proj.name}`}
                            onClick={() => p.onNewChatIn(proj.id)}
                            className="rounded px-1 text-sm opacity-0 hover:text-[var(--color-text)] focus:opacity-100 group-hover:opacity-100"
                          >
                            +
                          </button>
                        </div>
                        {open && (
                          <ul>
                            {chats.map((chat) => (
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
                            <EarlierChats
                              chats={older}
                              forceOpen={!!q && older.length > 0}
                              onOpen={(c) => p.onOpenEarlier(proj.id, c)}
                            />
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <button
                  type="button"
                  onClick={p.onOpenFolder}
                  className={`${row} w-full text-left text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]`}
                >
                  + Open folder
                </button>
              </div>
            </>
          )}
        </>
      )}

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
