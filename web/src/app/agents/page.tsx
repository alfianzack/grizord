'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Agent, NewAgent } from '@grid-agent/shared';
import { api, ApiError } from '@/lib/api';
import { AgentForm } from '@/components/AgentForm';

export default function AgentsPage() {
  const qc = useQueryClient();
  const { data: agents = [] } = useQuery({ queryKey: ['agents'], queryFn: api.listAgents });
  const [editing, setEditing] = useState<Agent | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['agents'] });

  const create = useMutation({
    mutationFn: (input: NewAgent) => api.createAgent(input),
    onSuccess: () => { setCreating(false); invalidate(); },
    onError: (e) => setError(String(e)),
  });

  const update = useMutation({
    mutationFn: ({ id, input }: { id: string; input: NewAgent }) => api.updateAgent(id, input),
    onSuccess: () => { setEditing(null); invalidate(); },
    onError: (e) => setError(String(e)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteAgent(id),
    onSuccess: invalidate,
    onError: (e) => setError(
      e instanceof ApiError && e.status === 409
        ? 'That agent has sessions, so it cannot be deleted.'
        : String(e),
    ),
  });

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="flex items-center">
        <h1 className="text-lg font-medium">Agents</h1>
        <button
          type="button"
          onClick={() => { setCreating(true); setEditing(null); setError(null); }}
          className="ml-auto rounded border border-[var(--color-border)] px-3 py-1.5 text-sm"
        >
          + New agent
        </button>
      </div>

      {error && <p className="text-sm text-[var(--color-err)]">{error}</p>}

      {creating && (
        <div className="rounded border border-[var(--color-border)] p-4">
          <AgentForm onSubmit={(input) => create.mutate(input)} submitLabel="Create" />
        </div>
      )}

      <ul className="space-y-2">
        {agents.map((a) => (
          <li key={a.id} className="rounded border border-[var(--color-border)] p-3">
            {editing?.id === a.id ? (
              <AgentForm
                initial={a}
                submitLabel="Save"
                onSubmit={(input) => update.mutate({ id: a.id, input })}
              />
            ) : (
              <div className="flex items-center gap-3">
                <div className="min-w-0">
                  <p className="font-medium">{a.name}</p>
                  <p className="truncate text-xs text-[var(--color-muted)]">
                    {a.model} · {a.permissionMode} · {a.cwd}
                  </p>
                </div>
                <div className="ml-auto flex gap-2 text-sm">
                  <button
                    type="button"
                    onClick={() => { setEditing(a); setCreating(false); setError(null); }}
                    className="rounded border border-[var(--color-border)] px-2 py-1"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => remove.mutate(a.id)}
                    className="rounded border border-[var(--color-err)] px-2 py-1 text-[var(--color-err)]"
                  >
                    Delete
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
