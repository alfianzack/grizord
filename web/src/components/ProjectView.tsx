'use client';

import { useEffect, useState } from 'react';
import type { ChatAgent, Project } from '@grid-agent/shared';
import type { GridAgentBridge } from '@/lib/bridge';
import type { ProjectUi, View } from '@/lib/workspace';
import { TerminalGrid } from './TerminalGrid';
import { TerminalsTab } from './TerminalsTab';
import { EditorTab } from './EditorTab';
import { NewChatScreen } from './NewChatScreen';

type Editor = NonNullable<GridAgentBridge['editor']>;

/**
 * A chat runs to the bottom of the window: the main column's vertical padding
 * (1.25rem top and bottom) plus this view's Chat / Editor / Terminal bar.
 * Measured with CSS, not flex, because every view here is toggled with the
 * `hidden` attribute and a `display` class on it would fight that.
 */
const CHAT_HEIGHT = 'calc(100vh - 6rem)';

/**
 * One project's main area: a top bar of Chat / Editor / Terminal and the three
 * views under it.
 *
 * Every view that has live state stays mounted and is hidden with CSS. A chat
 * pane unmounted would take its xterm (and scrollback) with it, and the editor
 * would lose its open files and unsaved edits. The editor is the one exception
 * to "always mounted": it mounts on first open, since Monaco is heavy and most
 * projects are visited only for their chat.
 */
export function ProjectView({
  project, ui, hidden, editor, desktop, cwdById, agents, starting, startError,
  onView, onStart, onNewTerminal, onCloseShell, onDirtyCount,
}: {
  project: Project;
  ui: ProjectUi;
  hidden: boolean;
  /** undefined outside the desktop app. */
  editor: Editor | undefined;
  desktop: boolean;
  /** Working folder per terminal id; TerminalsTab titles its tiles from it. */
  cwdById: Record<string, string>;
  agents: ChatAgent[];
  starting: boolean;
  startError: string | null;
  onView: (view: View) => void;
  onStart: (agentId: string) => void;
  onNewTerminal: () => void;
  onCloseShell: (id: string) => void;
  onDirtyCount: (count: number) => void;
}) {
  const [editorOpened, setEditorOpened] = useState(ui.view === 'editor');
  useEffect(() => {
    if (ui.view === 'editor') setEditorOpened(true);
  }, [ui.view]);

  const activeChat = ui.chats.find((c) => c.id === ui.activeChatId) ?? null;
  const chatLabel = activeChat?.title ?? 'New chat';

  const tab = (view: View, label: string) => (
    <button
      key={view}
      type="button"
      onClick={() => onView(view)}
      aria-current={ui.view === view ? 'page' : undefined}
      className={`rounded px-3 py-1 text-sm ${
        ui.view === view
          ? 'bg-[var(--color-panel)] text-[var(--color-text)]'
          : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div hidden={hidden}>
      <div className="mb-3 flex items-center gap-2 border-b border-[var(--color-border)] pb-2">
        <span className="mr-2 font-semibold text-[var(--color-text)]">{project.name}</span>
        {tab('chat', chatLabel)}
        {tab('editor', 'Editor')}
        {tab('terminal', 'Terminal')}
      </div>

      <div hidden={ui.view !== 'chat'}>
        {ui.activeChatId === null && (
          <NewChatScreen
            project={project}
            agents={agents}
            busy={starting}
            error={startError}
            onStart={onStart}
          />
        )}
        {ui.chats.map((chat) => (
          <div key={chat.id} hidden={chat.id !== ui.activeChatId}>
            <TerminalGrid
              items={[{ id: chat.id, title: chat.title, subtitle: project.path }]}
              onClose={onCloseShell}
              tileHeight={CHAT_HEIGHT}
            />
          </div>
        ))}
      </div>

      {editorOpened && (
        <div hidden={ui.view !== 'editor'}>
          {editor ? (
            <EditorTab
              scope={project.id}
              rootId={project.id}
              editor={editor}
              onDirtyCount={onDirtyCount}
              // The folder is fixed per project, so there is nothing to pick.
            />
          ) : (
            <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-muted)]">
              The editor is only available in the desktop app.
            </p>
          )}
        </div>
      )}

      <div hidden={ui.view !== 'terminal'}>
        <TerminalsTab
          terminalIds={ui.terminalIds}
          cwdById={cwdById}
          desktop={desktop}
          onOpen={onNewTerminal}
          onClose={onCloseShell}
        />
      </div>
    </div>
  );
}
