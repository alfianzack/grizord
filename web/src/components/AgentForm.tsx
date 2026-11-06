'use client';

import { useState, type FormEvent } from 'react';
import type { Agent, NewAgent, PermissionMode } from '@grid-agent/shared';

const FIELD =
  'w-full rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm';

export function AgentForm({
  initial, onSubmit, submitLabel,
}: { initial?: Agent; onSubmit: (input: NewAgent) => void; submitLabel: string }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [cwd, setCwd] = useState(initial?.cwd ?? '');
  const [systemPrompt, setSystemPrompt] = useState(initial?.systemPrompt ?? '');
  const [model, setModel] = useState(initial?.model ?? 'claude-opus-5');
  const [permissionMode, setPermissionMode] =
    useState<PermissionMode>(initial?.permissionMode ?? 'default');
  const [disallowed, setDisallowed] = useState((initial?.disallowedTools ?? []).join(', '));
  const [maxTurns, setMaxTurns] = useState(initial?.maxTurns?.toString() ?? '');

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit({
      name,
      description: description || null,
      cwd,
      systemPrompt: systemPrompt || null,
      model,
      permissionMode,
      disallowedTools: disallowed.split(',').map((s) => s.trim()).filter(Boolean),
      maxTurns: maxTurns ? Number(maxTurns) : null,
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="block text-sm">
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} required className={FIELD} />
      </label>
      <label className="block text-sm">
        Description
        <input value={description} onChange={(e) => setDescription(e.target.value)} className={FIELD} />
      </label>
      <label className="block text-sm">
        Working directory
        <input value={cwd} onChange={(e) => setCwd(e.target.value)} required className={FIELD} />
      </label>
      <label className="block text-sm">
        System prompt
        <textarea
          value={systemPrompt}
          onChange={(e) => setSystemPrompt(e.target.value)}
          rows={3}
          className={FIELD}
        />
      </label>
      <label className="block text-sm">
        Model
        <input value={model} onChange={(e) => setModel(e.target.value)} className={FIELD} />
      </label>
      <label className="block text-sm">
        Permission mode
        <select
          value={permissionMode}
          onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
          className={FIELD}
        >
          <option value="default">default</option>
          <option value="plan">plan</option>
        </select>
        <span className="mt-1 block text-xs text-[var(--color-muted)]">
          acceptEdits and bypassPermissions are deliberately unavailable: they
          auto-approve tool calls, which suppresses every permission card.
        </span>
      </label>
      <label className="block text-sm">
        Disallowed tools (comma separated)
        <input
          value={disallowed}
          onChange={(e) => setDisallowed(e.target.value)}
          placeholder="WebFetch, WebSearch"
          className={FIELD}
        />
      </label>
      <label className="block text-sm">
        Max turns
        <input
          value={maxTurns}
          onChange={(e) => setMaxTurns(e.target.value)}
          type="number"
          inputMode="numeric"
          className={FIELD}
        />
      </label>
      <button
        type="submit"
        className="rounded bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black"
      >
        {submitLabel}
      </button>
    </form>
  );
}
