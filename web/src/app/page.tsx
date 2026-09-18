'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useDashboardStream } from '@/lib/useDashboardStream';
import { getBridge, isDesktop } from '@/lib/bridge';
import { TabBar } from '@/components/TabBar';
import { TerminalsTab } from '@/components/TerminalsTab';
import { AgentsTab } from '@/components/AgentsTab';
import { ConnectionsTab } from '@/components/ConnectionsTab';
import { ThemeButton } from '@/components/ThemeButton';
import { SchemePicker } from '@/components/SchemePicker';
import {
  loadTabs, saveTabs, addTab, closeTab, activateTab, renameTab,
  addTerminalToActive, removeTerminal, reconcileTerminals, initialState,
  type TabKind, type TabState,
} from '@/lib/tabs';

export default function HomePage() {
  const { summaries, connected } = useDashboardStream();
  const desktop = isDesktop();

  // Starts from a fresh state and hydrates from storage on mount: reading
  // localStorage during render would differ between the prerendered HTML and
  // the client, which React treats as a hydration error.
  const [state, setState] = useState<TabState>(() => initialState());
  const [cwdById, setCwdById] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setState(loadTabs()); }, []);
  useEffect(() => { saveTabs(state); }, [state]);

  // Align tabs with the shells main actually holds, adopting any it still has
  // that no tab claims — otherwise they occupy the shell cap unreachably.
  useEffect(() => {
    if (!desktop) return;
    void getBridge()?.pty.list().then((shells) => {
      const terminals = shells.filter((s) => s.isTerminal && s.kind === 'local');
      setCwdById(Object.fromEntries(terminals.map((s) => [s.sessionId, s.cwd])));
      setState((prev) => reconcileTerminals(prev, terminals.map((s) => s.sessionId)));
    });
  }, [desktop]);

  // A finished session's shell stays open for inspection but becomes reapable.
  useEffect(() => {
    if (!desktop) return;
    const bridge = getBridge();
    for (const s of summaries) {
      if (s.endedAt !== null) void bridge?.pty.markSessionEnded(s.id);
    }
  }, [summaries, desktop]);

  const openTerminal = useCallback(async (promptForCwd: boolean) => {
    setError(null);
    try {
      const made = await getBridge()?.pty.createTerminal(promptForCwd);
      if (!made) return;
      setCwdById((m) => ({ ...m, [made.terminalId]: made.cwd }));
      setState((prev) => {
        // A new terminal needs a terminals tab to live in.
        const active = prev.tabs.find((t) => t.id === prev.activeId);
        const target = active?.kind === 'terminals' ? prev : addTab(prev, 'terminals');
        return addTerminalToActive(target, made.terminalId);
      });
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const closeTerminal = useCallback((terminalId: string) => {
    setState((prev) => removeTerminal(prev, terminalId));
    void getBridge()?.pty.kill(terminalId);
  }, []);

  // Ctrl+N / Ctrl+T arrive from main, which catches them before xterm can.
  useEffect(() => {
    const bridge = getBridge();
    if (!bridge) return;
    return bridge.app.onShortcut((action) => {
      if (action === 'new-terminal') {
        setState((prev) => {
          const tab = prev.tabs.find((t) => t.id === prev.activeId);
          void openTerminal(tab?.kind === 'terminals' ? tab.promptForCwd : false);
          return prev;
        });
      }
      if (action === 'new-tab') setState((prev) => addTab(prev, 'terminals'));
    });
  }, [openTerminal]);

  function handleClose(id: string) {
    const tab = state.tabs.find((t) => t.id === id);
    const next = closeTab(state, id);
    // closeTab refuses to remove the last tab; only kill shells if it actually went.
    if (next !== state) {
      const bridge = getBridge();
      for (const terminalId of tab?.terminalIds ?? []) void bridge?.pty.kill(terminalId);
      // The Connection tab keeps its remote panes in ConnectionsTab's own
      // component state, not in terminalIds (always [] for a connections
      // tab), so closing it cannot rely on the loop above. Without this, every
      // open remote shell stays registered in main against the 12-shell cap
      // with no tab left able to show or close it.
      if (tab?.kind === 'connections') {
        void bridge?.pty.list().then((shells) => {
          for (const s of shells) if (s.kind === 'ssh') void bridge.pty.kill(s.sessionId);
        });
      }
    }
    setState(next);
  }

  const active = state.tabs.find((t) => t.id === state.activeId) ?? state.tabs[0];

  return (
    <div className="space-y-3">
      <TabBar
        tabs={state.tabs}
        activeId={state.activeId}
        onActivate={(id) => setState((p) => activateTab(p, id))}
        onClose={handleClose}
        onRename={(id, title) => setState((p) => renameTab(p, id, title))}
        onAdd={(kind: TabKind) => setState((p) => addTab(p, kind))}
      />

      {!connected && (
        <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-err)]">
          Not connected to the backend.
        </p>
      )}
      {error && (
        <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-err)]">{error}</p>
      )}

      <div className="flex items-center gap-3 text-sm text-[var(--color-on-bg)]">
        {active?.kind === 'terminals' && desktop && (
          <button
            type="button"
            onClick={() => void openTerminal(active?.promptForCwd ?? false)}
            className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-black"
          >
            + New terminal
          </button>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Link
            href="/sessions/new"
            className="text-xs text-[var(--color-on-bg)] underline-offset-2 hover:underline"
          >
            new agent session →
          </Link>
          {/* Two independent settings: Grizord's colour, and the terminals' colour. */}
          <ThemeButton />
          <SchemePicker />
        </div>
      </div>

      {/*
        Every tab that owns terminals stays mounted; the inactive ones are
        hidden with CSS rather than torn down.

        Rendering only the active tab unmounted its panes, and an unmounted pane
        disposes its xterm — so coming back rebuilt the terminal and replayed the
        scrollback into it. That replay is raw TUI output, written for the width
        the shell actually has, and re-running it against a fresh grid is what
        left a tile black or with its prompt nowhere to be found. Not unmounting
        keeps the buffer, the scroll position and the selection intact, and
        costs nothing but the hidden subtree.

        An agents tab owns no terminals, so it can keep mounting on demand.
      */}
      {state.tabs.map((tab) => {
        if (tab.kind === 'agents') return null;
        return (
          <div key={tab.id} hidden={tab.id !== state.activeId}>
            {tab.kind === 'connections' ? (
              <ConnectionsTab desktop={desktop} />
            ) : (
              <TerminalsTab
                terminalIds={tab.terminalIds}
                cwdById={cwdById}
                desktop={desktop}
                onOpen={() => void openTerminal(tab.promptForCwd)}
                onClose={closeTerminal}
              />
            )}
          </div>
        );
      })}

      {active?.kind === 'agents' && <AgentsTab summaries={summaries} />}
    </div>
  );
}
