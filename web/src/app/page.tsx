'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ChatAgent, EarlierChat, Project } from '@grid-agent/shared';
import { useDashboardStream } from '@/lib/useDashboardStream';
import { getBridge, isDesktop, type GridAgentBridge } from '@/lib/bridge';
import { TerminalsTab } from '@/components/TerminalsTab';
import { AgentsTab } from '@/components/AgentsTab';
import { useConnections } from '@/lib/useConnections';
import { ConnectionsList } from '@/components/ConnectionsList';
import { ConnectionsPanes } from '@/components/ConnectionsPanes';
import { Sidebar } from '@/components/Sidebar';
import { ProjectView, type Undelivered } from '@/components/ProjectView';
import { PromptBox } from '@/components/PromptBox';
import { Segmented } from '@/components/Segmented';
import { SettingsMenu } from '@/components/SettingsMenu';
import { TopBar } from '@/components/TopBar';
import {
  initialWorkspace, loadWorkspace, saveWorkspace, select, setView, showNewChat, addChat,
  activateChat, renameChat, removeChat, addProjectTerminal, addHomeTerminal, removeTerminal,
  toggleExpanded, dropProject, shellsOf, reconcileShells, setSidebarTab, titleFromMessage,
  setChatSession, chatKind, earlierInTerminal,
  type Chat, type ProjectUi, type Selection, type WorkspaceState,
} from '@/lib/workspace';
import { api as dataApi } from '@/lib/api';
import { CHAT_VIEW_AGENT } from '@/lib/chat-view-agent';

type Editor = NonNullable<GridAgentBridge['editor']>;
type Shell = Awaited<ReturnType<GridAgentBridge['pty']['list']>>[number];

/** A project's Earlier chats list is re-read when it is unfolded again after this long. */
const EARLIER_STALE_MS = 60_000;

/** How often the sidebar's chat dots are re-read while any chat exists. */
const LIVE_POLL_MS = 5000;

const EMPTY_PROJECT: ProjectUi = { chats: [], terminalIds: [], view: 'chat', activeChatId: null };

/** Where Home's prompt box keeps its busy flag and start error; projects use their id. */
const HOME_KEY = 'home';

/** The banner's note when Send now found the CLI not ready, or could not reach it. */
const NOT_READY_NOTE = "Claude doesn't look ready yet. Wait for its prompt, or use Copy.";

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function liveIdsOf(shells: Shell[]): Set<string> {
  return new Set(shells.filter((s) => s.state === 'live').map((s) => s.sessionId));
}

/** "N chat(s)/terminal(s)" and "N unsaved file(s)", naming only the non-zero parts. */
function removalQuestion(name: string, shells: number, unsaved: number): string {
  const parts = [
    ...(shells > 0 ? [`closes ${shells} chat(s)/terminal(s)`] : []),
    ...(unsaved > 0 ? [`discards ${unsaved} unsaved file(s)`] : []),
  ];
  return `Remove ${name}? This ${parts.join(' and ')}.`;
}

export default function HomePage() {
  const { summaries, connected } = useDashboardStream();
  // Decided after mount, never during render: the prerendered HTML has no
  // bridge, so reading it here made the first client render differ from that
  // HTML — React's hydration error #418 on every desktop launch.
  const [desktop, setDesktop] = useState(false);
  useEffect(() => { setDesktop(isDesktop()); }, []);

  // Starts from a fresh state and hydrates from storage on mount: reading
  // localStorage during render would differ between the prerendered HTML and
  // the client, which React treats as a hydration error.
  const [state, setState] = useState<WorkspaceState>(() => initialWorkspace());
  // Nothing is saved until the stored layout has been read: saving the fresh
  // initial state first would overwrite it.
  const [hydrated, setHydrated] = useState(false);
  /** Editor folders from the old tab layout, adopted as projects once main answers. */
  const migratedRootIds = useRef<string[]>([]);
  useEffect(() => {
    const loaded = loadWorkspace();
    migratedRootIds.current = loaded.migratedRootIds;
    setState(loaded.state);
    setHydrated(true);
  }, []);
  useEffect(() => { if (hydrated) saveWorkspace(state); }, [state, hydrated]);
  // Shortcut handlers are subscribed once; they read the current layout here.
  const stateRef = useRef(state);
  stateRef.current = state;
  /** The last Home or project screen, which the Chats tab brings back after Servers. */
  const lastChatsSelection = useRef<Selection>({ kind: 'home' });
  if (state.selection.kind === 'home' || state.selection.kind === 'project') {
    lastChatsSelection.current = state.selection;
  }

  const [projects, setProjects] = useState<Project[]>([]);
  const [agents, setAgents] = useState<ChatAgent[]>([]);
  const [cwdById, setCwdById] = useState<Record<string, string>>({});
  const [liveChatIds, setLiveChatIds] = useState<Set<string>>(() => new Set());
  const [starting, setStarting] = useState<Record<string, boolean>>({});
  const [startErrors, setStartErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  /** Home's folder choice; null falls back to the first project. */
  const [homeProjectId, setHomeProjectId] = useState<string | null>(null);
  const [homeView, setHomeView] = useState<'chat' | 'terminal'>('chat');
  /** Earlier Claude Code sessions per project, with when each list was read. */
  const [earlier, setEarlier] = useState<Record<string, EarlierChat[] | undefined>>({});
  const earlierReadAt = useRef<Record<string, number>>({});
  const loadingEarlier = useRef(new Set<string>());
  /** First messages main could not hand to their chat's CLI, by chat id. */
  const [undelivered, setUndelivered] = useState<Record<string, Undelivered>>({});
  /** Chats whose Send now is in flight. A ref, so a double click sees the first. */
  const sendingIds = useRef(new Set<string>());

  // Read once, after mount: getBridge() wraps the editor methods afresh on
  // every call, and each Editor reloads whenever the object it was given
  // changes. Not during render — the prerendered HTML has no bridge.
  const [editor, setEditor] = useState<Editor | undefined>(undefined);
  useEffect(() => { setEditor(getBridge()?.editor); }, []);
  /** Unsaved files per project's Editor, so removing one can ask first. */
  const dirtyByTab = useRef<Record<string, number>>({});
  // Main asks before the window closes over any of them.
  const reportUnsaved = useCallback(() => {
    const total = Object.values(dirtyByTab.current).reduce((a, b) => a + b, 0);
    void editor?.reportUnsaved(total).catch(() => {});
  }, [editor]);

  const showConnections = useCallback(() => {
    setState((prev) => select(prev, { kind: 'connections' }));
  }, []);
  const connections = useConnections(desktop, showConnections);

  /** Re-reads which shells are still running, for the sidebar's chat dots. */
  const refreshLive = useCallback(() => {
    void getBridge()?.pty.list()
      .then((shells) => setLiveChatIds(liveIdsOf(shells)))
      .catch(() => {});
  }, []);

  // Mount: projects from main (adopting the old layout's editor folders on the
  // first run), the agent list, and the shells main still holds.
  useEffect(() => {
    if (!desktop) return;
    const bridge = getBridge();
    const api = bridge?.projects;
    if (!bridge || !api) return;

    void api.agents().then(setAgents).catch((e: unknown) => setError(messageOf(e)));

    void (async () => {
      let known: Project[] | null = null;
      try {
        known = await api.list();
        const migrated = migratedRootIds.current;
        migratedRootIds.current = [];
        if (migrated.length > 0) {
          for (const id of migrated) {
            // One stale old tab (folder gone, root unknown) must not stop the rest.
            await api.adopt(id).catch(() => null);
          }
          known = await api.list();
        }
      } catch (e) {
        setError(messageOf(e));
      }

      // Projects are applied only after the shell list is back, in the same
      // tick as the reconcile below: showing them first mounted the saved
      // chats' panes against ids main no longer holds, and each flashed
      // "unknown session" until reconcile dropped it.
      const shells = await bridge.pty.list().catch(() => [] as Shell[]);
      if (known) setProjects(known);
      // SSH shells belong to useConnections, and session shells (not
      // terminals) to the agent cards.
      const local = shells.filter((s) => s.isTerminal && s.kind === 'local');
      setCwdById((m) => ({ ...m, ...Object.fromEntries(local.map((s) => [s.sessionId, s.cwd])) }));
      setLiveChatIds(liveIdsOf(shells));
      setState((prev) => {
        // UI state for a project main no longer lists would hide its shells
        // from everything; dropping it first lets them be adopted into Home.
        const ids = new Set((known ?? []).map((p) => p.id));
        const pruned = known === null
          ? prev
          : Object.keys(prev.projects).filter((id) => !ids.has(id)).reduce(dropProject, prev);
        return reconcileShells(pruned, local.map((s) => s.sessionId));
      });
    })();
  }, [desktop]);

  // A finished session's shell stays open for inspection but becomes reapable.
  useEffect(() => {
    if (!desktop) return;
    const bridge = getBridge();
    for (const s of summaries) {
      if (s.endedAt !== null) void bridge?.pty.markSessionEnded(s.id);
    }
  }, [summaries, desktop]);

  // A chat's CLI can exit on its own; polling pty.list is enough for a dot and
  // needs no exit plumbing. Only while there is a chat to show it for.
  const anyChat = Object.values(state.projects).some((p) => p.chats.length > 0);
  useEffect(() => {
    if (!desktop || !anyChat) return;
    const timer = setInterval(refreshLive, LIVE_POLL_MS);
    return () => clearInterval(timer);
  }, [desktop, anyChat, refreshLive]);

  /** From Home's folder picker the new project is only preselected there; elsewhere it is shown. */
  const openFolder = useCallback(async (fromHome = false) => {
    const api = getBridge()?.projects;
    if (!api) return;
    setError(null);
    try {
      const project = await api.open();
      if (!project) return;
      setProjects(await api.list());
      if (fromHome) {
        setHomeProjectId(project.id);
        return;
      }
      setState((prev) => {
        const shown = showNewChat(select(prev, { kind: 'project', projectId: project.id }), project.id);
        return shown.expanded.includes(project.id) ? shown : toggleExpanded(shown, project.id);
      });
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  const clearStartError = (key: string) => {
    setStartErrors(({ [key]: _, ...rest }) => rest);
  };

  const dropUndelivered = useCallback((ids: string[]) => {
    setUndelivered((m) => {
      if (!ids.some((id) => id in m)) return m;
      const next = { ...m };
      for (const id of ids) delete next[id];
      return next;
    });
  }, []);

  /** Chats closed this session; a delivery outcome arriving after must not resurrect a banner. */
  const closedChatIds = useRef(new Set<string>());
  const forgetChats = useCallback((ids: string[]) => {
    for (const id of ids) closedChatIds.current.add(id);
    dropUndelivered(ids);
  }, [dropUndelivered]);

  /**
   * Starts an agent CLI in a project, then has main hand it the typed task.
   * `key` is whose prompt box sent it (HOME_KEY or the project id), for its
   * busy flag and error.
   *
   * The task never goes to the shell: main pastes it into the CLI's own input
   * box once that box has appeared. If it never does, the task waits in a
   * banner above the chat for the user's Copy or Send now.
   */
  /** Shows a just-added chat: on the Chats tab, its project unfolded. */
  function listed(s: WorkspaceState, projectId: string): WorkspaceState {
    const onChats = setSidebarTab(s, 'chats');
    return onChats.expanded.includes(projectId) ? onChats : toggleExpanded(onChats, projectId);
  }

  /**
   * A chat-view chat. With a task, its session starts now and the chat opens on
   * it; blank, the chat opens empty and its first message starts the session.
   */
  async function startSdkChat(key: string, projectId: string, text: string) {
    if (starting[key]) return;
    setStarting((m) => ({ ...m, [key]: true }));
    clearStartError(key);
    try {
      const sessionId = text.trim() === ''
        ? null
        : (await dataApi.startChatSession(projectId, { prompt: text })).id;
      setState((prev) => listed(addChat(prev, projectId, {
        id: `sdk:${crypto.randomUUID()}`,
        agentId: CHAT_VIEW_AGENT.id,
        agentLabel: 'Claude',
        kind: 'sdk',
        sessionId,
        startedAt: Date.now(),
        title: titleFromMessage(text) ?? undefined,
      }), projectId));
    } catch (e) {
      setStartErrors((m) => ({ ...m, [key]: messageOf(e) }));
    } finally {
      setStarting((m) => ({ ...m, [key]: false }));
    }
  }

  async function startChat(key: string, projectId: string, agentId: string, text: string) {
    if (agentId === CHAT_VIEW_AGENT.id) {
      await startSdkChat(key, projectId, text);
      return;
    }
    const api = getBridge()?.projects;
    if (!api || starting[key]) return;
    // Cleared in the same batch as busy rises: PromptBox empties its text when
    // busy drops while no error shows, so a stale error must not survive a
    // successful retry.
    setStarting((m) => ({ ...m, [key]: true }));
    clearStartError(key);
    try {
      const { chatId, cwd } = await api.startChat(projectId, agentId);
      const agentLabel = agents.find((a) => a.id === agentId)?.label ?? agentId;
      setCwdById((m) => ({ ...m, [chatId]: cwd }));
      setState((prev) => {
        // Blank text gets the default "<label> · Chat N" title.
        const added = addChat(prev, projectId, {
          id: chatId, agentId, agentLabel, title: titleFromMessage(text) ?? undefined, startedAt: Date.now(),
        });
        // On the Chats tab and unfolded, so the new chat's row is on show in the sidebar.
        return listed(added, projectId);
      });
      // A blank task starts the chat as before, with nothing to hand over.
      if (text.trim() === '') return;
      // Not awaited: the chat shows at once, and the CLI takes a while to be ready.
      const keep = () => {
        if (!closedChatIds.current.has(chatId)) setUndelivered((m) => ({ ...m, [chatId]: { text } }));
      };
      void api.deliverFirstMessage(chatId, agentId, text)
        .then((outcome) => { if (outcome !== 'delivered') keep(); }, keep);
    } catch (e) {
      // The cap error and "not found on PATH" belong on the prompt box, which
      // stays up with the task still typed; no row is added for a chat that
      // never started. Set in the same batch as busy drops (finally, below),
      // so PromptBox never sees "done without error" and keeps the text.
      setStartErrors((m) => ({ ...m, [key]: messageOf(e) }));
    } finally {
      setStarting((m) => ({ ...m, [key]: false }));
      refreshLive();
    }
  }

  /**
   * The banner's Send now: the user asked for the task to be pasted into the
   * CLI. Main pastes only if the CLI's input box is on screen; otherwise the
   * task stays in the banner, with a note, until it goes or is copied.
   */
  const sendNow = useCallback((chatId: string) => {
    const api = getBridge()?.projects;
    const pending = undelivered[chatId];
    const agentId = Object.values(stateRef.current.projects)
      .flatMap((p) => p.chats)
      .find((c) => c.id === chatId)?.agentId;
    if (!api || !pending || !agentId || sendingIds.current.has(chatId)) return;
    sendingIds.current.add(chatId);
    // Each update leaves alone a banner that has gone meanwhile (chat closed, dismissed).
    const patch = (change: Partial<Undelivered>) => setUndelivered((m) => (
      m[chatId] ? { ...m, [chatId]: { ...m[chatId], ...change } } : m
    ));
    const notReady = () => patch({ sending: false, note: NOT_READY_NOTE });
    patch({ sending: true });
    void api.pasteIntoChat(chatId, agentId, pending.text)
      .then((result) => { if (result === 'pasted') dropUndelivered([chatId]); else notReady(); }, notReady)
      .finally(() => { sendingIds.current.delete(chatId); });
  }, [undelivered, dropUndelivered]);

  const openProjectTerminal = useCallback(async (projectId: string) => {
    const api = getBridge()?.projects;
    if (!api) return;
    setError(null);
    try {
      const made = await api.createTerminal(projectId);
      setCwdById((m) => ({ ...m, [made.terminalId]: made.cwd }));
      setState((prev) => setView(addProjectTerminal(prev, projectId, made.terminalId), projectId, 'terminal'));
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  const openHomeTerminal = useCallback(async () => {
    setError(null);
    try {
      const made = await getBridge()?.pty.createTerminal(false);
      if (!made) return;
      setCwdById((m) => ({ ...m, [made.terminalId]: made.cwd }));
      setState((prev) => select(addHomeTerminal(prev, made.terminalId), { kind: 'home' }));
      setHomeView('terminal');
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  const closeShell = useCallback((id: string) => {
    const sdk = Object.values(stateRef.current.projects).flatMap((p) => p.chats)
      .find((c): c is Chat => c.id === id && chatKind(c) === 'sdk');
    if (sdk) {
      // No shell to kill. A session still working is stopped; its history stays
      // in the database and comes back through Earlier chats.
      if (sdk.sessionId) void dataApi.stop(sdk.sessionId).catch(() => {});
      setState((prev) => removeChat(prev, id));
      return;
    }
    void getBridge()?.pty.kill(id).finally(refreshLive);
    // Whichever it is: removeChat ignores a terminal id and removeTerminal a chat id.
    setState((prev) => removeTerminal(removeChat(prev, id), id));
    forgetChats([id]);
  }, [refreshLive, forgetChats]);

  // Ctrl+N / Ctrl+T arrive from main, which catches them before xterm can.
  useEffect(() => {
    const bridge = getBridge();
    if (!bridge) return;
    return bridge.app.onShortcut((action) => {
      const sel = stateRef.current.selection;
      if (action === 'new-terminal') {
        if (sel.kind === 'project') void openProjectTerminal(sel.projectId);
        else void openHomeTerminal();
      }
      if (action === 'new-tab' && sel.kind === 'project') {
        clearStartError(sel.projectId);
        setState((prev) => showNewChat(prev, sel.projectId));
      }
    });
  }, [openProjectTerminal, openHomeTerminal]);

  async function removeProject(projectId: string) {
    const api = getBridge()?.projects;
    const project = projects.find((p) => p.id === projectId);
    if (!api || !project) return;
    const shells = shellsOf(state, projectId);
    const unsaved = dirtyByTab.current[projectId] ?? 0;
    if ((shells.length > 0 || unsaved > 0)
      && !window.confirm(removalQuestion(project.name, shells.length, unsaved))) {
      return;
    }
    const pty = getBridge()?.pty;
    for (const id of shells) void pty?.kill(id);
    forgetChats(shells);
    try {
      await api.remove(projectId);
      setProjects((list) => list.filter((p) => p.id !== projectId));
      setState((prev) => dropProject(prev, projectId));
      if (projectId in dirtyByTab.current) {
        delete dirtyByTab.current[projectId];
        reportUnsaved();
      }
    } catch (e) {
      // The project stays, but its shells are already gone.
      setState((prev) => shells.reduce((s, id) => removeTerminal(removeChat(s, id), id), prev));
      setError(messageOf(e));
    }
    refreshLive();
  }

  function selectFromSidebar(sel: Selection) {
    setState((prev) => {
      const next = select(prev, sel);
      // Clicking a project unfolds its chats as well as showing it.
      return sel.kind === 'project' && !next.expanded.includes(sel.projectId)
        ? toggleExpanded(next, sel.projectId)
        : next;
    });
  }

  /** The sidebar's global "+ New chat": Home, its folder set to the project on show. */
  function newChatAtHome() {
    if (state.selection.kind === 'project') setHomeProjectId(state.selection.projectId);
    setHomeView('chat');
    setState((prev) => select(prev, { kind: 'home' }));
  }

  const loadEarlier = useCallback((projectId: string) => {
    if (loadingEarlier.current.has(projectId)) return;
    loadingEarlier.current.add(projectId);
    void dataApi.listEarlierChats(projectId)
      .then((list) => {
        earlierReadAt.current[projectId] = Date.now();
        setEarlier((m) => ({ ...m, [projectId]: list }));
      })
      // A folder Claude Code never ran in, or the SDK failing: no list, no error.
      .catch(() => setEarlier((m) => ({ ...m, [projectId]: [] })))
      .finally(() => { loadingEarlier.current.delete(projectId); });
  }, []);

  /** Unfolding a project again after a while re-reads its earlier chats. */
  function toggleProject(projectId: string) {
    const opening = !state.expanded.includes(projectId);
    const readAt = earlierReadAt.current[projectId];
    if (opening && readAt !== undefined && Date.now() - readAt > EARLIER_STALE_MS) {
      setEarlier(({ [projectId]: _, ...rest }) => rest);
    }
    setState((p) => toggleExpanded(p, projectId));
  }

  /**
   * An earlier session opened from the sidebar becomes a chat-view chat: one
   * Grid Agent already continued opens on that session; any other opens on its
   * history, and the first message resumes it.
   */
  function openEarlier(projectId: string, e: EarlierChat) {
    // Already open as a chat: go to it rather than open a second writer.
    const existing = (state.projects[projectId]?.chats ?? []).find((c) =>
      c.resumeSdkSessionId === e.sdkSessionId || (!!e.gridSessionId && c.sessionId === e.gridSessionId));
    if (existing) {
      setState((prev) => activateChat(select(prev, { kind: 'project', projectId }), projectId, existing.id));
      return;
    }
    setState((prev) => listed(addChat(select(prev, { kind: 'project', projectId }), projectId, {
      id: `sdk:${crypto.randomUUID()}`,
      agentId: CHAT_VIEW_AGENT.id,
      agentLabel: 'Claude',
      kind: 'sdk',
      sessionId: e.gridSessionId,
      ...(e.gridSessionId ? {} : { resumeSdkSessionId: e.sdkSessionId }),
      earlierSource: e.source,
      startedAt: Date.now(),
      title: titleFromMessage(e.title) ?? 'Earlier chat',
    }), projectId));
  }

  /** "Go to terminal": the project's live terminal chat, most recent first. */
  function goToTerminal(projectId: string) {
    const chats = state.projects[projectId]?.chats ?? [];
    const term = [...chats].reverse().find((c) => chatKind(c) === 'terminal' && liveChatIds.has(c.id));
    if (term) setState((p) => activateChat(p, projectId, term.id));
  }

  /** A project's hover "+": opens an empty chat-view chat there at once, no task asked. */
  function newChatIn(projectId: string) {
    clearStartError(projectId);
    setState((p) => showNewChat(select(p, { kind: 'project', projectId }), projectId));
    void startChat(projectId, projectId, CHAT_VIEW_AGENT.id, '');
  }

  // Chat view first; the CLIs after it, named for where they run.
  const pickerAgents: ChatAgent[] = [
    CHAT_VIEW_AGENT,
    ...agents.map((a) => ({ ...a, label: `${a.label} (terminal)` })),
  ];

  // A chat-view chat is live while its session is; a terminal chat while its shell is.
  const shownLiveIds = new Set(liveChatIds);
  for (const p of Object.values(state.projects)) {
    for (const c of p.chats) {
      if (chatKind(c) !== 'sdk' || !c.sessionId) continue;
      const s = summaries.find((x) => x.id === c.sessionId);
      if (s && s.endedAt === null) shownLiveIds.add(c.id);
    }
  }

  // The browser build has only the SDK agents to show.
  const selection: Selection = desktop ? state.selection : { kind: 'agents' };
  const shownState = selection === state.selection ? state : { ...state, selection };
  // A remembered folder that has since been removed falls back like none.
  const homeProject = projects.some((p) => p.id === homeProjectId)
    ? homeProjectId
    : projects[0]?.id ?? null;
  // One menu for every view's top bar: theme, terminal colours, the agents page.
  const settings = <SettingsMenu onOpenAgents={() => selectFromSidebar({ kind: 'agents' })} />;

  return (
    // Bleeds over the layout's padding so the sidebar runs the window's full height.
    <div className="-mx-6 -my-5 flex h-screen">
      <Sidebar
        state={shownState}
        projects={projects}
        desktop={desktop}
        connections={desktop ? (
          <ConnectionsList
            c={connections}
            selected={state.selection.kind === 'connections'}
            onShowOpen={showConnections}
          />
        ) : null}
        liveChatIds={shownLiveIds}
        onSelect={selectFromSidebar}
        onToggle={toggleProject}
        earlier={earlier}
        onLoadEarlier={loadEarlier}
        onOpenEarlier={openEarlier}
        onOpenFolder={() => void openFolder()}
        onNewChat={newChatAtHome}
        onNewChatIn={newChatIn}
        // Servers opens the remote panes straight away, as clicking Connections
        // does; Chats goes back to the last chat screen (Home if its project is gone).
        onSidebarTab={(tab) => setState((p) => {
          const switched = setSidebarTab(p, tab);
          if (tab === 'servers') return select(switched, { kind: 'connections' });
          if (p.selection.kind !== 'connections') return switched;
          const last = lastChatsSelection.current;
          const gone = last.kind === 'project' && !projects.some((x) => x.id === last.projectId);
          return select(switched, gone ? { kind: 'home' } : last);
        })}
        onActivateChat={(projectId, chatId) => setState((p) => activateChat(
          select(p, { kind: 'project', projectId }), projectId, chatId,
        ))}
        onRenameChat={(chatId, title) => setState((p) => renameChat(p, chatId, title))}
        onCloseChat={closeShell}
        onRemoveProject={(id) => void removeProject(id)}
      />

      <div className="min-w-0 flex-1 space-y-3 overflow-y-auto px-6 py-5">
        {!connected && (
          <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-err)]">
            Not connected to the backend.
          </p>
        )}
        {error && (
          <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-err)]">{error}</p>
        )}

        {/*
          Every view that owns terminals stays mounted; the ones not selected
          are hidden with CSS rather than torn down.

          Rendering only the selected view unmounted its panes, and an unmounted
          pane disposes its xterm — so coming back rebuilt the terminal and
          replayed the scrollback into it. That replay is raw TUI output, written
          for the width the shell actually has, and re-running it against a
          fresh grid is what left a tile black or with its prompt nowhere to be
          found. Not unmounting keeps the buffer, the scroll position and the
          selection intact, and costs nothing but the hidden subtree.

          Project views stay mounted for a related reason too: unsaved edits
          live in their Editor's Monaco models, and unmounting would drop them on
          a switch. Every listed project is rendered — one never opened is only
          a hidden prompt box, and ProjectView mounts its editor lazily.

          The SDK agents view owns no terminals, so it can keep mounting on demand.
        */}
        {desktop && (
          <div hidden={selection.kind !== 'home'}>
            <TopBar title="New chat" settings={settings}>
              <Segmented<'chat' | 'terminal'>
                label="Home view"
                options={[{ id: 'chat', label: 'New chat' }, { id: 'terminal', label: 'Terminal' }]}
                value={homeView}
                onChange={setHomeView}
              />
            </TopBar>
            <div hidden={homeView !== 'chat'}>
              <PromptBox
                projects={projects}
                projectId={homeProject}
                agents={pickerAgents}
                busy={starting[HOME_KEY] ?? false}
                error={startErrors[HOME_KEY] ?? null}
                onPickProject={setHomeProjectId}
                onOpenFolder={() => void openFolder(true)}
                onSend={(projectId, agentId, text) => void startChat(HOME_KEY, projectId, agentId, text)}
              />
            </div>
            <div hidden={homeView !== 'terminal'}>
              {/* TerminalsTab offers "+ New terminal" itself, empty or not. */}
              <TerminalsTab
                terminalIds={state.homeTerminalIds}
                cwdById={cwdById}
                desktop={desktop}
                onOpen={() => void openHomeTerminal()}
                onClose={closeShell}
              />
            </div>
          </div>
        )}

        {desktop && projects.map((project) => (
          <ProjectView
            key={project.id}
            project={project}
            projects={projects}
            ui={state.projects[project.id] ?? EMPTY_PROJECT}
            hidden={!(selection.kind === 'project' && selection.projectId === project.id)}
            editor={editor}
            desktop={desktop}
            cwdById={cwdById}
            agents={pickerAgents}
            summaries={summaries}
            onChatSession={(chatId, sessionId) => setState((p) => setChatSession(p, chatId, sessionId))}
            inTerminal={(chat) => earlierInTerminal(
              chat,
              state.projects[project.id]?.chats ?? [],
              liveChatIds,
              earlier[project.id]?.find((e) => e.sdkSessionId === chat.resumeSdkSessionId)?.lastModified,
            )}
            onGoToTerminal={() => goToTerminal(project.id)}
            starting={starting[project.id] ?? false}
            startError={startErrors[project.id] ?? null}
            settings={settings}
            undelivered={undelivered}
            onView={(view) => setState((p) => setView(p, project.id, view))}
            onSend={(projectId, agentId, text) => void startChat(project.id, projectId, agentId, text)}
            onSendNow={sendNow}
            onDismissUndelivered={(chatId) => dropUndelivered([chatId])}
            onNewTerminal={() => void openProjectTerminal(project.id)}
            onCloseShell={closeShell}
            onDirtyCount={(n) => {
              if (dirtyByTab.current[project.id] === n) return;
              dirtyByTab.current[project.id] = n;
              reportUnsaved();
            }}
          />
        ))}

        {desktop && (
          <div hidden={selection.kind !== 'connections'}>
            <TopBar title="Servers" settings={settings} />
            <ConnectionsPanes c={connections} />
          </div>
        )}

        {selection.kind === 'agents' && (
          <div>
            <TopBar title="Agents (SDK)" settings={settings}>
              <Link
                href="/sessions/new"
                className="text-xs text-[var(--color-on-bg)] underline-offset-2 hover:underline"
              >
                new agent session →
              </Link>
            </TopBar>
            <AgentsTab summaries={summaries} />
          </div>
        )}
      </div>
    </div>
  );
}
