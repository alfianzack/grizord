'use client';

/**
 * Workspace state for the desktop window: a sidebar of projects, each with its
 * agent-CLI chats and terminals, plus a Home area of scratch shells.
 *
 * Pure functions over an immutable state object, persisted to localStorage.
 * Which projects exist (and their folders) is main's business — SQLite holds
 * that. This is only per-machine UI state, keyed by the project ids main hands
 * out, so a stored layout can never point anywhere main did not choose.
 *
 * A chat IS a shell in main (its id is the pty session id), so reconciling
 * against main's live shells covers chats and terminals alike.
 */

import type { EarlierSource } from '@grid-agent/shared';

export type View = 'chat' | 'editor' | 'terminal';

export type Selection =
  | { kind: 'home' }
  | { kind: 'project'; projectId: string }
  | { kind: 'connections' }
  | { kind: 'agents' };

export interface Chat {
  id: string;
  agentId: string;
  agentLabel: string;
  title: string;
  /** Absent on chats stored before chat view existed: those are terminal chats. */
  kind?: 'terminal' | 'sdk';
  /** sdk chats: the newest Grid Agent session of the conversation; null before the first send. */
  sessionId?: string | null;
  /** sdk chats opened from Earlier chats and not yet continued: the Claude Code session to resume. */
  resumeSdkSessionId?: string;
  earlierSource?: EarlierSource;
  /** When the chat was opened; terminal chats use it to tell which earlier sessions they may be writing. */
  startedAt?: number;
}

export function chatKind(c: Chat): 'terminal' | 'sdk' {
  return c.kind ?? 'terminal';
}

const isShell = (c: Chat) => chatKind(c) === 'terminal';

export interface ProjectUi {
  chats: Chat[];
  terminalIds: string[];
  view: View;
  /** null = the new-chat screen */
  activeChatId: string | null;
}

export type SidebarTab = 'chats' | 'servers';

export interface WorkspaceState {
  selection: Selection;
  projects: Record<string, ProjectUi>;
  homeTerminalIds: string[];
  /** Project ids whose chat list is unfolded in the sidebar. */
  expanded: string[];
  /** Which sidebar tab is showing. Optional so layouts stored before it existed still load; absent means 'chats'. */
  sidebarTab?: SidebarTab;
}

export const WORKSPACE_KEY = 'grid-agent.workspace.v1';
/**
 * The previous layout's key. Read (never written) once, to carry its Editor
 * folders forward as projects. Task 8 removes tabs.ts, so this is read raw
 * rather than through it.
 */
const TABS_KEY_V2 = 'grid-agent.tabs.v2';

export function initialWorkspace(): WorkspaceState {
  return { selection: { kind: 'home' }, projects: {}, homeTerminalIds: [], expanded: [] };
}

function emptyProject(): ProjectUi {
  return { chats: [], terminalIds: [], view: 'chat', activeChatId: null };
}

/** Reads a project's UI state, defaulting for one never touched. */
function projectOf(s: WorkspaceState, projectId: string): ProjectUi {
  return s.projects[projectId] ?? emptyProject();
}

function withProject(
  s: WorkspaceState, projectId: string, change: (p: ProjectUi) => ProjectUi,
): WorkspaceState {
  return { ...s, projects: { ...s.projects, [projectId]: change(projectOf(s, projectId)) } };
}

function mapProjects(s: WorkspaceState, change: (p: ProjectUi) => ProjectUi): WorkspaceState {
  return {
    ...s,
    projects: Object.fromEntries(Object.entries(s.projects).map(([id, p]) => [id, change(p)])),
  };
}

export function select(s: WorkspaceState, selection: Selection): WorkspaceState {
  return { ...s, selection };
}

export function setView(s: WorkspaceState, projectId: string, view: View): WorkspaceState {
  return withProject(s, projectId, (p) => ({ ...p, view }));
}

/** Back to the new-chat screen, where an agent is picked. */
export function showNewChat(s: WorkspaceState, projectId: string): WorkspaceState {
  return withProject(s, projectId, (p) => ({ ...p, view: 'chat', activeChatId: null }));
}

/** One more than the highest N already used, so a removed chat's number is not reused. */
function nextChatNumber(chats: Chat[]): number {
  let max = 0;
  for (const c of chats) {
    const m = /· Chat (\d+)$/.exec(c.title);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

export function sidebarTabOf(s: WorkspaceState): SidebarTab {
  return s.sidebarTab ?? 'chats';
}

export function setSidebarTab(s: WorkspaceState, sidebarTab: SidebarTab): WorkspaceState {
  return { ...s, sidebarTab };
}

const TITLE_MAX = 40;

/** A chat title from the task it was started with: the first non-blank line, tidied and capped. */
export function titleFromMessage(text: string): string | null {
  const line = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).find((l) => l !== '');
  if (!line) return null;
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

export function addChat(
  s: WorkspaceState, projectId: string,
  chat: Omit<Chat, 'title'> & { title?: string },
): WorkspaceState {
  const { title, ...rest } = chat;
  const next = withProject(s, projectId, (p) => ({
    ...p,
    chats: [...p.chats, { ...rest, title: title ?? `${chat.agentLabel} · Chat ${nextChatNumber(p.chats)}` }],
    view: 'chat',
    activeChatId: chat.id,
  }));
  return { ...next, selection: { kind: 'project', projectId } };
}

export function activateChat(s: WorkspaceState, projectId: string, chatId: string): WorkspaceState {
  if (!s.projects[projectId]?.chats.some((c) => c.id === chatId)) return s;
  return withProject(s, projectId, (p) => ({ ...p, view: 'chat', activeChatId: chatId }));
}

export function renameChat(s: WorkspaceState, chatId: string, title: string): WorkspaceState {
  const trimmed = title.trim();
  if (!trimmed) return s;
  return mapProjects(s, (p) => (p.chats.some((c) => c.id === chatId)
    ? { ...p, chats: p.chats.map((c) => (c.id === chatId ? { ...c, title: trimmed } : c)) }
    : p));
}

/**
 * Whether the earlier session an sdk chat would resume may still be open in one
 * of the project's terminal chats. Claude Code does not say which session a
 * terminal is running, so this is a guess that errs towards the warning: any
 * live terminal chat opened before the session was last written counts.
 */
export function earlierInTerminal(
  chat: Chat, projectChats: Chat[], liveIds: Set<string>, lastModified: number | undefined,
): boolean {
  // Once the chat has its own session it is the one writing; nothing to warn about.
  if (!chat.resumeSdkSessionId || chat.sessionId) return false;
  const written = lastModified ?? Number.POSITIVE_INFINITY;
  return projectChats.some((c) => isShell(c) && liveIds.has(c.id) && (c.startedAt ?? 0) <= written);
}

/** An sdk chat got (another) session: a first send, or a continuation. */
export function setChatSession(s: WorkspaceState, chatId: string, sessionId: string): WorkspaceState {
  return mapProjects(s, (p) => (p.chats.some((c) => c.id === chatId)
    ? {
      ...p,
      // resumeSdkSessionId stays: it keeps the earlier history in place while the
      // chat's own history reloads, and keeps that session out of Earlier chats.
      chats: p.chats.map((c) => (c.id === chatId ? { ...c, sessionId } : c)),
    }
    : p));
}

export function removeChat(s: WorkspaceState, chatId: string): WorkspaceState {
  return mapProjects(s, (p) => (p.chats.some((c) => c.id === chatId)
    ? {
      ...p,
      chats: p.chats.filter((c) => c.id !== chatId),
      activeChatId: p.activeChatId === chatId ? null : p.activeChatId,
    }
    : p));
}

export function addProjectTerminal(s: WorkspaceState, projectId: string, id: string): WorkspaceState {
  return withProject(s, projectId, (p) => (p.terminalIds.includes(id)
    ? p
    : { ...p, terminalIds: [...p.terminalIds, id] }));
}

export function addHomeTerminal(s: WorkspaceState, id: string): WorkspaceState {
  return s.homeTerminalIds.includes(id) ? s : { ...s, homeTerminalIds: [...s.homeTerminalIds, id] };
}

/** Removes a plain terminal wherever it lives. Chats go through `removeChat`. */
export function removeTerminal(s: WorkspaceState, id: string): WorkspaceState {
  const next = mapProjects(s, (p) => (p.terminalIds.includes(id)
    ? { ...p, terminalIds: p.terminalIds.filter((t) => t !== id) }
    : p));
  return { ...next, homeTerminalIds: next.homeTerminalIds.filter((t) => t !== id) };
}

export function toggleExpanded(s: WorkspaceState, projectId: string): WorkspaceState {
  return {
    ...s,
    expanded: s.expanded.includes(projectId)
      ? s.expanded.filter((id) => id !== projectId)
      : [...s.expanded, projectId],
  };
}

/** The project was removed in main: forget its UI state. */
export function dropProject(s: WorkspaceState, projectId: string): WorkspaceState {
  const projects = { ...s.projects };
  delete projects[projectId];
  const selected = s.selection.kind === 'project' && s.selection.projectId === projectId;
  return {
    ...s,
    projects,
    expanded: s.expanded.filter((id) => id !== projectId),
    selection: selected ? { kind: 'home' } : s.selection,
  };
}

/** Every shell a project owns: its chats, then its terminals. */
export function shellsOf(s: WorkspaceState, projectId: string): string[] {
  const p = s.projects[projectId];
  // sdk chats are not shells: nothing to kill, nothing counted against the cap.
  return p ? [...p.chats.filter(isShell).map((c) => c.id), ...p.terminalIds] : [];
}

/**
 * Aligns the workspace with the shells main actually holds.
 *
 * Dropping dead ids is the obvious half. The half that matters is **adopting**
 * a live shell nothing claims into Home: it would otherwise occupy a slot
 * against the shell cap with nothing able to display or close it.
 */
export function reconcileShells(s: WorkspaceState, liveIds: string[]): WorkspaceState {
  const live = new Set(liveIds);

  const projects = mapProjects(s, (p) => {
    // sdk chats live in the backend's database, not in a shell: never dropped here.
    const chats = p.chats.filter((c) => !isShell(c) || live.has(c.id));
    const activeChatId = chats.some((c) => c.id === p.activeChatId) ? p.activeChatId : null;
    return { ...p, chats, terminalIds: p.terminalIds.filter((t) => live.has(t)), activeChatId };
  }).projects;
  const homeKept = s.homeTerminalIds.filter((t) => live.has(t));

  const claimed = new Set([
    ...homeKept,
    ...Object.values(projects).flatMap((p) => [...p.chats.filter(isShell).map((c) => c.id), ...p.terminalIds]),
  ]);
  const orphans = liveIds.filter((id) => !claimed.has(id));

  return { ...s, projects, homeTerminalIds: [...homeKept, ...orphans] };
}

// ---------------------------------------------------------------- persistence

const VIEWS: View[] = ['chat', 'editor', 'terminal'];

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

function isChat(v: unknown): v is Chat {
  if (!v || typeof v !== 'object') return false;
  const c = v as Partial<Chat>;
  const optional = (x: unknown, ok: (y: unknown) => boolean) => x === undefined || ok(x);
  return typeof c.id === 'string' && typeof c.agentId === 'string'
    && typeof c.agentLabel === 'string' && typeof c.title === 'string'
    && optional(c.kind, (k) => k === 'terminal' || k === 'sdk')
    && optional(c.sessionId, (x) => x === null || typeof x === 'string')
    && optional(c.resumeSdkSessionId, (x) => typeof x === 'string')
    && optional(c.earlierSource, (x) => x === null || x === 'terminal' || x === 'vscode')
    && optional(c.startedAt, (x) => typeof x === 'number');
}

function isProjectUi(v: unknown): v is ProjectUi {
  if (!v || typeof v !== 'object') return false;
  const p = v as Partial<ProjectUi>;
  return Array.isArray(p.chats) && p.chats.every(isChat)
    && isStringArray(p.terminalIds)
    && VIEWS.includes(p.view as View)
    && (p.activeChatId === null || typeof p.activeChatId === 'string');
}

function isSelection(v: unknown): v is Selection {
  if (!v || typeof v !== 'object') return false;
  const sel = v as { kind?: unknown; projectId?: unknown };
  if (sel.kind === 'project') return typeof sel.projectId === 'string';
  return sel.kind === 'home' || sel.kind === 'connections' || sel.kind === 'agents';
}

function isWorkspace(v: unknown): v is WorkspaceState {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<WorkspaceState>;
  return isSelection(s.selection)
    && !!s.projects && typeof s.projects === 'object' && !Array.isArray(s.projects)
    && Object.values(s.projects).every(isProjectUi)
    && isStringArray(s.homeTerminalIds)
    && isStringArray(s.expanded);
}

/** An unknown stored tab (a newer build's, a typo) is not worth the layout: it shows Chats. */
function withKnownSidebarTab(s: WorkspaceState): WorkspaceState {
  const tab: unknown = s.sidebarTab;
  return tab === undefined || tab === 'chats' || tab === 'servers' ? s : { ...s, sidebarTab: 'chats' };
}

/** The Editor tabs' folders in a stored tabs v2 layout; anything malformed is skipped. */
function editorRootIdsOf(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const tabs = (parsed as { tabs?: unknown } | null)?.tabs;
    if (!Array.isArray(tabs)) return [];
    const ids = tabs.flatMap((t: unknown) => {
      const tab = t as { kind?: unknown; editorRootId?: unknown } | null;
      return tab?.kind === 'editor' && typeof tab.editorRootId === 'string' ? [tab.editorRootId] : [];
    });
    return [...new Set(ids)];
  } catch {
    return [];
  }
}

/**
 * `migratedRootIds` is non-empty only on the first load after the old tabs key
 * exists and this one does not. The caller adopts them as projects. The old key
 * is left in place: a downgrade should not lose the layout.
 */
export function loadWorkspace(): { state: WorkspaceState; migratedRootIds: string[] } {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      return {
        state: isWorkspace(parsed) ? withKnownSidebarTab(parsed) : initialWorkspace(),
        migratedRootIds: [],
      };
    }
    const legacy = localStorage.getItem(TABS_KEY_V2);
    if (legacy) {
      const state = initialWorkspace();
      // Saved right away so the next load sees the new key and does not migrate again.
      saveWorkspace(state);
      return { state, migratedRootIds: editorRootIdsOf(legacy) };
    }
  } catch {
    // Unreadable storage: start clean.
  }
  return { state: initialWorkspace(), migratedRootIds: [] };
}

export function saveWorkspace(s: WorkspaceState): void {
  try {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify(s));
  } catch {
    // Private mode, cleared site data, quota. Losing the layout is survivable;
    // taking the window down over it is not.
  }
}
