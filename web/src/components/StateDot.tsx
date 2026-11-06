import type { SessionState } from '@grid-agent/shared';
import { stateGroup } from '@/lib/format';

const COLOR = {
  attention: 'var(--color-wait)',
  running: 'var(--color-run)',
  idle: 'var(--color-muted)',
  done: 'var(--color-border)',
} as const;

export function StateDot({ state }: { state: SessionState }) {
  const group = stateGroup(state);
  return (
    <span
      aria-label={state}
      className="inline-block h-2 w-2 shrink-0 rounded-full"
      style={{ background: state === 'error' ? 'var(--color-err)' : COLOR[group] }}
    />
  );
}
