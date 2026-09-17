'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

export default function NewSessionPage() {
  const router = useRouter();
  const { data: agents = [] } = useQuery({ queryKey: ['agents'], queryFn: api.listAgents });
  const [agentId, setAgentId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [cwd, setCwd] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);

  const agent = agents.find((a) => a.id === agentId);

  // startSession spawns a REAL Claude session. A second click while the first
  // request is still in flight starts a second one and spends the operator's
  // credit twice, so the button stays down for the whole round trip. It is
  // never re-enabled on success: the page navigates away.
  async function launch() {
    if (launching) return;
    setLaunching(true);
    setError(null);
    try {
      const s = await api.startSession({
        agentId, prompt, cwd: cwd.trim() || undefined,
      });
      router.push(`/session?id=${s.id}`);
    } catch (e) {
      setError(String(e));
      setLaunching(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="text-lg font-medium">New session</h1>

      <label className="block text-sm">
        Agent
        <select
          value={agentId}
          onChange={(e) => setAgentId(e.target.value)}
          className="w-full rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm"
        >
          <option value="">select an agent…</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </label>

      {agent && (
        <p className="text-xs text-[var(--color-muted)]">
          {agent.model} · {agent.permissionMode} ·{' '}
          {agent.disallowedTools.length
            ? `blocked: ${agent.disallowedTools.join(', ')}`
            : 'no blocked tools'}
          <br />
          {agent.cwd}
        </p>
      )}

      <label className="block text-sm">
        Directory override (optional)
        <input
          value={cwd}
          onChange={(e) => setCwd(e.target.value)}
          placeholder={agent?.cwd ?? ''}
          className="w-full rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm"
        />
      </label>

      <label className="block text-sm">
        Prompt
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={5}
          className="w-full rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm"
        />
      </label>

      {error && <p className="text-sm text-[var(--color-err)]">{error}</p>}

      <button
        type="button"
        disabled={launching || !agentId || !prompt.trim()}
        onClick={launch}
        className="rounded bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black disabled:opacity-40"
      >
        {launching ? 'Launching…' : 'Launch →'}
      </button>
    </div>
  );
}
