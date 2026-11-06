'use client';

import { useState } from 'react';
import type { ChatAgent, Project } from '@grid-agent/shared';

/**
 * The empty state of a project's Chat view: pick an agent CLI and start it in
 * the project's folder. The conversation itself happens in the terminal that
 * opens, so this screen owns no chat state — only which agent is selected.
 */
export function NewChatScreen({
  project, agents, busy, error, onStart,
}: {
  project: Project;
  agents: ChatAgent[];
  busy: boolean;
  error: string | null;
  onStart: (agentId: string) => void;
}) {
  // Default to the first agent that can actually run; a missing one is never
  // preselected, since Start would just fail.
  const firstInstalled = agents.find((a) => a.installed)?.id ?? '';
  const [picked, setPicked] = useState<string | null>(null);
  const agentId = picked ?? firstInstalled;
  const agent = agents.find((a) => a.id === agentId);

  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="w-full max-w-md">
        <div className="mb-2 flex items-center gap-2">
          <span className="rounded-full border border-[var(--color-border)] px-3 py-0.5 text-sm text-[var(--color-text)]">
            {project.name}
          </span>
          <select
            aria-label="agent"
            value={agentId}
            onChange={(e) => setPicked(e.target.value)}
            className="rounded-full border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-0.5 text-sm text-[var(--color-text)]"
          >
            {agents.map((a) => (
              <option key={a.id} value={a.id} disabled={!a.installed}>
                {a.installed ? a.label : `${a.label} — not found on PATH`}
              </option>
            ))}
          </select>
        </div>
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-4">
          <div className="mb-1 font-semibold text-[var(--color-text)]">
            Start {agent?.label ?? 'an agent'} in this project
          </div>
          <div className="mb-3 text-sm text-[var(--color-muted)]">
            Opens the {agent?.label ?? 'agent'} CLI in {project.path}
          </div>
          {error && <p className="mb-3 text-sm text-[var(--color-err)]">{error}</p>}
          <button
            type="button"
            disabled={busy || !agent?.installed}
            onClick={() => onStart(agentId)}
            className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm text-white disabled:opacity-50"
          >
            {busy ? 'Starting…' : 'Start chat'}
          </button>
        </div>
        <p className="mt-3 text-xs text-[var(--color-muted)]">
          Chats are gone when you quit Grid Agent. Projects stay.
        </p>
      </div>
    </div>
  );
}
