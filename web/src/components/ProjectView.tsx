'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { ChatAgent, Project, SessionSummary } from '@grid-agent/shared';
import type { GridAgentBridge } from '@/lib/bridge';
import { chatKind, type Chat, type ProjectUi, type View } from '@/lib/workspace';
import { ChatView } from './chat/ChatView';
import { TerminalGrid } from './TerminalGrid';
import { TerminalsTab } from './TerminalsTab';
import { EditorTab } from './EditorTab';
import { PromptBox } from './PromptBox';
import { TopBar } from './TopBar';
import { Segmented } from './Segmented';
import { DeliveryBanner } from './DeliveryBanner';

type Editor = NonNullable<GridAgentBridge['editor']>;

/**
 * A chat runs to the bottom of the window: the main column's vertical padding
 * (1.25rem top and bottom) plus this view's 38px top bar and its 0.75rem
 * margin, with a little to spare.
 * Measured with CSS on a column inside the chat's wrapper, not on the wrapper
 * itself: every view here is toggled with the `hidden` attribute, and a
 * `display` class on that element would fight it.
 */
const CHAT_HEIGHT = 'calc(100vh - 6rem)';

/** A chat's first message main could not hand over, and the banner's state for it. */
export interface Undelivered {
  text: string;
  /** Why the last Send now did not go through. */
  note?: string;
  /** A Send now is in flight. */
  sending?: boolean;
}

/**
 * One project's main area: a top bar (breadcrumb, Chat / Editor / Terminal,
 * ⚙) and the three views under it.
 *
 * Every view that has live state stays mounted and is hidden with CSS. A chat
 * pane unmounted would take its xterm (and scrollback) with it, and the editor
 * would lose its open files and unsaved edits. The editor is the one exception
 * to "always mounted": it mounts on first open, since Monaco is heavy and most
 * projects are visited only for their chat.
 */
export function ProjectView({
  project, projects, ui, hidden, editor, desktop, cwdById, agents, starting, startError,
  settings, undelivered, summaries, inTerminal, onChatSession, onGoToTerminal,
  onView, onSend, onSendNow, onDismissUndelivered, onNewTerminal, onCloseShell, onDirtyCount,
}: {
  project: Project;
  projects: Project[];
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
  /** The ⚙ menu, shown at the top bar's right. */
  settings: ReactNode;
  /** First messages main could not hand over, by chat id. */
  undelivered: Record<string, Undelivered>;
  /** Session summaries, for each chat-view chat's state and waiting request. */
  summaries: SessionSummary[];
  /** Whether a chat-view chat's earlier session may still be open in a terminal tile. */
  inTerminal: (chat: Chat) => boolean;
  onChatSession: (chatId: string, sessionId: string) => void;
  onGoToTerminal: (chat: Chat) => void;
  onView: (view: View) => void;
  onSend: (projectId: string, agentId: string, text: string) => void;
  onSendNow: (chatId: string) => void;
  onDismissUndelivered: (chatId: string) => void;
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

  return (
    <div hidden={hidden}>
      <TopBar
        title={(
          <>
            <span className="text-[var(--color-muted)]">{project.name}</span> / <span>{chatLabel}</span>
          </>
        )}
        settings={settings}
      >
        <Segmented<View>
          label="Project view"
          options={[
            { id: 'chat', label: 'Chat' },
            { id: 'editor', label: 'Editor' },
            { id: 'terminal', label: 'Terminal' },
          ]}
          value={ui.view}
          onChange={onView}
        />
      </TopBar>

      <div hidden={ui.view !== 'chat'}>
        {ui.activeChatId === null && (
          <PromptBox
            projects={projects}
            projectId={project.id}
            fixedProject
            agents={agents}
            busy={starting}
            error={startError}
            // The folder is fixed to this project, so there is nothing to pick.
            onPickProject={() => {}}
            onOpenFolder={() => {}}
            onSend={onSend}
          />
        )}
        {ui.chats.map((chat) => {
          if (chatKind(chat) === 'sdk') {
            return (
              <div key={chat.id} hidden={chat.id !== ui.activeChatId}>
                <div style={{ height: CHAT_HEIGHT }}>
                  <ChatView
                    projectId={project.id}
                    chat={chat}
                    summary={summaries.find((s) => s.id === chat.sessionId) ?? null}
                    inTerminal={inTerminal(chat)}
                    onSession={(sessionId) => onChatSession(chat.id, sessionId)}
                    onGoToTerminal={() => onGoToTerminal(chat)}
                  />
                </div>
              </div>
            );
          }
          const pending = undelivered[chat.id];
          return (
            <div key={chat.id} hidden={chat.id !== ui.activeChatId}>
              {/*
                The banner and the tile share the chat's height: the tile takes
                what the banner leaves, so the CLI's input box at its bottom
                stays on screen instead of being pushed below the window. The
                grid fills its slot (`h-full`) and the tile fills the grid.
              */}
              <div className="flex flex-col" style={{ height: CHAT_HEIGHT }}>
                {pending !== undefined && (
                  <div className="shrink-0">
                    <DeliveryBanner
                      text={pending.text}
                      note={pending.note}
                      sending={pending.sending}
                      onSendNow={() => onSendNow(chat.id)}
                      onDismiss={() => onDismissUndelivered(chat.id)}
                    />
                  </div>
                )}
                <div className="min-h-0 flex-1 [&>div]:h-full">
                  <TerminalGrid
                    items={[{ id: chat.id, title: chat.title, subtitle: project.path }]}
                    onClose={onCloseShell}
                    tileHeight="100%"
                  />
                </div>
              </div>
            </div>
          );
        })}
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
