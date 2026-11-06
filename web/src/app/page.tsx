'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ChatAgent, Project } from '@grid-agent/shared';
import { useDashboardStream } from '@/lib/useDashboardStream';
import { getBridge, isDesktop, type GridAgentBridge } from '@/lib/bridge';
import { TerminalsTab } from '@/components/TerminalsTab';
import { AgentsTab } from '@/components/AgentsTab';
import { useConnections } from '@/lib/useConnections';
import { ConnectionsList } from '@/components/ConnectionsList';
import { ConnectionsPanes } from '@/components/ConnectionsPanes';
import { Sidebar } from '@/components/Sidebar';
import { ProjectView } from '@/components/ProjectView';
import { ThemeButton } from '@/components/ThemeButton';
import { SchemePicker } from '@/components/SchemePicker';
import {
  initialWorkspace, loadWorkspace, saveWorkspace, select, setView, showNewChat, addChat,
  activateChat, renameChat, removeChat, addProjectTerminal, addHomeTerminal, removeTerminal,
  toggleExpanded, dropProject, shellsOf, reconcileShells,
  type ProjectUi, type Selection, type WorkspaceState,
} from '@/lib/workspace';

type Editor = NonNullable<GridAgentBridge['editor']>;
type Shell = Awaited<ReturnType<GridAgentBridge['pty']['list']>>[number];

/** How often the sidebar's chat dots are re-read while any chat exists. */
const LIVE_POLL_MS = 5000;

const EMPTY_PROJECT: ProjectUi = { chats: [], terminalIds: [], view: 'chat', activeChatId: null };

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

  const [projects, setProjects] = useState<Project[]>([]);
  const [agents, setAgents] = useState<ChatAgent[]>([]);
  const [cwdById, setCwdById] = useState<Record<string, string>>({});
  const [liveChatIds, setLiveChatIds] = useState<Set<string>>(() => new Set());
  const [starting, setStarting] = useState<Record<string, boolean>>({});
  const [startErrors, setStartErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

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

  const openFolder = useCallback(async () => {
    const api = getBridge()?.projects;
    if (!api) return;
    setError(null);
    try {
      const project = await api.open();
      if (!project) return;
      setProjects(await api.list());
      setState((prev) => {
        const shown = showNewChat(select(prev, { kind: 'project', projectId: project.id }), project.id);
        return shown.expanded.includes(project.id) ? shown : toggleExpanded(shown, project.id);
      });
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  const clearStartError = (projectId: string) => {
    setStartErrors(({ [projectId]: _, ...rest }) => rest);
  };

  async function startChat(projectId: string, agentId: string) {
    const api = getBridge()?.projects;
    if (!api || starting[projectId]) return;
    setStarting((m) => ({ ...m, [projectId]: true }));
    clearStartError(projectId);
    try {
      const { chatId, cwd } = await api.startChat(projectId, agentId);
      const agentLabel = agents.find((a) => a.id === agentId)?.label ?? agentId;
      setCwdById((m) => ({ ...m, [chatId]: cwd }));
      setState((prev) => addChat(prev, projectId, { id: chatId, agentId, agentLabel }));
    } catch (e) {
      // The cap error and "not found on PATH" belong on the new-chat screen,
      // which stays up; no row is added for a chat that never started.
      setStartErrors((m) => ({ ...m, [projectId]: messageOf(e) }));
    } finally {
      setStarting((m) => ({ ...m, [projectId]: false }));
      refreshLive();
    }
  }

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
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  const closeShell = useCallback((id: string) => {
    void getBridge()?.pty.kill(id).finally(refreshLive);
    // Whichever it is: removeChat ignores a terminal id and removeTerminal a chat id.
    setState((prev) => removeTerminal(removeChat(prev, id), id));
  }, [refreshLive]);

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

  // The browser build has only the SDK agents to show.
  const selection: Selection = desktop ? state.selection : { kind: 'agents' };
  const shownState = selection === state.selection ? state : { ...state, selection };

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
        liveChatIds={liveChatIds}
        onSelect={selectFromSidebar}
        onToggle={(id) => setState((p) => toggleExpanded(p, id))}
        onOpenFolder={() => void openFolder()}
        onNewChat={(id) => {
          clearStartError(id);
          setState((p) => showNewChat(select(p, { kind: 'project', projectId: id }), id));
        }}
        onActivateChat={(projectId, chatId) => setState((p) => activateChat(
          select(p, { kind: 'project', projectId }), projectId, chatId,
        ))}
        onRenameChat={(chatId, title) => setState((p) => renameChat(p, chatId, title))}
        onCloseChat={closeShell}
        onRemoveProject={(id) => void removeProject(id)}
        footer={(
          // Two independent settings: Grid Agent's colour, and the terminals' colour.
          <div className="flex items-center gap-1">
            <ThemeButton />
            <SchemePicker />
          </div>
        )}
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
          a hidden new-chat screen, and ProjectView mounts its editor lazily.

          The SDK agents view owns no terminals, so it can keep mounting on demand.
        */}
        {desktop && (
          <div hidden={selection.kind !== 'home'}>
            {/* TerminalsTab offers "+ New terminal" itself, empty or not. */}
            <div className="mb-3 border-b border-[var(--color-border)] pb-2 font-semibold text-[var(--color-text)]">
              Home
            </div>
            <TerminalsTab
              terminalIds={state.homeTerminalIds}
              cwdById={cwdById}
              desktop={desktop}
              onOpen={() => void openHomeTerminal()}
              onClose={closeShell}
            />
          </div>
        )}

        {desktop && projects.map((project) => (
          <ProjectView
            key={project.id}
            project={project}
            ui={state.projects[project.id] ?? EMPTY_PROJECT}
            hidden={!(selection.kind === 'project' && selection.projectId === project.id)}
            editor={editor}
            desktop={desktop}
            cwdById={cwdById}
            agents={agents}
            starting={starting[project.id] ?? false}
            startError={startErrors[project.id] ?? null}
            onView={(view) => setState((p) => setView(p, project.id, view))}
            onStart={(agentId) => void startChat(project.id, agentId)}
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
            <div className="mb-3 border-b border-[var(--color-border)] pb-2 font-semibold text-[var(--color-text)]">
              Connections
            </div>
            <ConnectionsPanes c={connections} />
          </div>
        )}

        {selection.kind === 'agents' && (
          <>
            <div className="flex items-center gap-3 border-b border-[var(--color-border)] pb-2">
              <span className="font-semibold text-[var(--color-text)]">Agents (SDK)</span>
              <Link
                href="/sessions/new"
                className="ml-auto text-xs text-[var(--color-on-bg)] underline-offset-2 hover:underline"
              >
                new agent session →
              </Link>
            </div>
            <AgentsTab summaries={summaries} />
          </>
        )}
      </div>
    </div>
  );
}
