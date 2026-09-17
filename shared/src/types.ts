export type SessionState =
  | 'starting'
  | 'running'
  | 'awaiting_permission'
  | 'awaiting_input'
  | 'stopping'
  | 'done'
  | 'error';

export type PermissionMode = 'default' | 'plan';

export type SessionOrigin = 'new' | 'resumed' | 'forked';

export type RowanEventType =
  | 'assistant_text'
  | 'tool_use'
  | 'tool_result'
  | 'permission_request'
  | 'permission_resolved'
  | 'question_request'
  | 'question_resolved'
  | 'turn_result'
  | 'state'
  | 'error'
  /**
   * Token-level deltas from includePartialMessages. Live-stream only: these are
   * never written to the event table and never appear in a replay.
   */
  | 'stream_event';

export interface RowanEvent {
  seq: number;
  ts: number;
  type: RowanEventType;
  payload: Record<string, unknown>;
}

export interface Agent {
  id: string;
  name: string;
  description: string | null;
  cwd: string;
  systemPrompt: string | null;
  model: string;
  disallowedTools: string[];
  permissionMode: PermissionMode;
  maxTurns: number | null;
  createdAt: number;
  updatedAt: number;
}

export type NewAgent = Omit<Agent, 'id' | 'createdAt' | 'updatedAt'>;

export interface Session {
  id: string;
  sdkSessionId: string | null;
  agentId: string;
  prompt: string;
  cwd: string;
  state: SessionState;
  currentActivity: string | null;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  startedAt: number;
  endedAt: number | null;
  errorText: string | null;
  parentSessionId: string | null;
  origin: SessionOrigin;
}

export interface SessionSummary {
  id: string;
  agentId: string;
  agentName: string;
  state: SessionState;
  currentActivity: string | null;
  turns: number;
  costUsd: number;
  startedAt: number;
  endedAt: number | null;
  origin: SessionOrigin;
  parentSessionId: string | null;
}
