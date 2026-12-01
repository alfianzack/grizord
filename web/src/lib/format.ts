import type { SessionState } from '@grid-agent/shared';

export function formatElapsed(fromMs: number, nowMs: number = Date.now()): string {
  const total = Math.max(0, Math.floor((nowMs - fromMs) / 1000));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatCost(usd: number): string {
  if (!usd) return '—';
  return usd < 1 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

const LABELS: Record<SessionState, string> = {
  starting: 'starting',
  running: 'running',
  awaiting_permission: 'needs you',
  awaiting_input: 'waiting for your message',
  stopping: 'stopping',
  done: 'done',
  error: 'error',
};

export function stateLabel(s: SessionState): string {
  return LABELS[s];
}

export type StateGroup = 'attention' | 'running' | 'idle' | 'done';

export function stateGroup(s: SessionState): StateGroup {
  if (s === 'awaiting_permission') return 'attention';
  if (s === 'running' || s === 'starting' || s === 'stopping') return 'running';
  if (s === 'awaiting_input') return 'idle';
  return 'done';
}

export const GROUP_ORDER: StateGroup[] = ['attention', 'running', 'idle', 'done'];

export const GROUP_TITLE: Record<StateGroup, string> = {
  attention: 'Needs you',
  running: 'Running',
  idle: 'Idle',
  done: 'Finished',
};

/** A compact age for list rows: now, 5m, 3h, 2d, 2w. */
export function relativeAge(ms: number, nowMs: number = Date.now()): string {
  const s = Math.max(0, (nowMs - ms) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)}d`;
  return `${Math.floor(s / (7 * 86_400))}w`;
}
