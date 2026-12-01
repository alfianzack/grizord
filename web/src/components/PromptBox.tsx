'use client';

import { useEffect, useRef, useState } from 'react';
import type { ChatAgent, Project } from '@grid-agent/shared';

const OPEN_FOLDER = '__open_folder__';

const chip =
  'rounded-full border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-0.5 text-sm text-[var(--color-text)]';

/**
 * The new-chat prompt: pick a folder and an agent CLI, type the first task and
 * send it. Owns only the draft text and the agent choice; starting the CLI and
 * delivering the text is the parent's job (`onSend`).
 */
export function PromptBox({
  projects, projectId, fixedProject = false, agents, busy, error,
  onPickProject, onOpenFolder, onSend,
}: {
  projects: Project[];
  projectId: string | null;
  fixedProject?: boolean;
  agents: ChatAgent[];
  busy: boolean;
  error: string | null;
  onPickProject: (id: string) => void;
  onOpenFolder: () => void;
  onSend: (projectId: string, agentId: string, text: string) => void;
}) {
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const firstInstalled = agents.find((a) => a.installed)?.id ?? '';
  const agentId = picked ?? firstInstalled;
  const agent = agents.find((a) => a.id === agentId);
  const project = projects.find((p) => p.id === projectId) ?? null;

  // Keep the text when a send fails so the user can retry; clear it once a
  // send finishes (busy true -> false) without an error.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy && !error) setText('');
    wasBusy.current = busy;
  }, [busy, error]);

  // Blank text is allowed: it starts the chat with nothing to deliver, as
  // starting one did before there was a prompt box.
  const canSend = !busy && !!project && !!agent?.installed;
  const send = () => {
    if (canSend && project) onSend(project.id, agentId, text);
  };

  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="w-full max-w-xl">
        <h1
          className="mb-4 text-center text-3xl text-[var(--color-text)]"
          style={{ fontFamily: 'Georgia, "Times New Roman", serif' }}
        >
          <span className="text-[var(--color-accent)]">✻</span> What should we work on?
        </h1>

        <div className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-panel)] p-3">
          <textarea
            aria-label="task"
            rows={3}
            value={text}
            placeholder="Describe a task…"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey) return;
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              send();
            }}
            className="w-full resize-none bg-transparent text-sm text-[var(--color-text)] outline-none placeholder:text-[var(--color-muted)]"
          />
          <div className="mt-2 flex items-center gap-2">
            {fixedProject ? (
              <span aria-label="folder" className={chip}>{project?.name ?? 'No folder'}</span>
            ) : (
              <select
                aria-label="folder"
                value={project?.id ?? ''}
                onChange={(e) => {
                  if (e.target.value === OPEN_FOLDER) onOpenFolder();
                  else onPickProject(e.target.value);
                }}
                className={chip}
              >
                {!project && <option value="" disabled>Choose a folder</option>}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
                <option value={OPEN_FOLDER}>Open folder…</option>
              </select>
            )}
            <select
              aria-label="agent"
              value={agentId}
              onChange={(e) => setPicked(e.target.value)}
              className={chip}
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id} disabled={!a.installed}>
                  {a.installed ? a.label : `${a.label} — not found on PATH`}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="send"
              disabled={!canSend}
              onClick={send}
              className="ml-auto flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--color-accent)] text-white disabled:opacity-50"
            >
              ↑
            </button>
          </div>
        </div>

        {error && <p className="mt-3 text-sm text-[var(--color-err)]">{error}</p>}

        {!fixedProject && projects.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {projects.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onPickProject(p.id)}
                className={chip}
              >
                {p.name}
              </button>
            ))}
          </div>
        )}

        <p className="mt-3 text-xs text-[var(--color-muted)]">
          Terminal chats are gone when you quit Grid Agent. Chat-view chats and projects stay.
        </p>
      </div>
    </div>
  );
}
