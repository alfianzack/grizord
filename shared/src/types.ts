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

export type GrizordEventType =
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

export interface GrizordEvent {
  seq: number;
  ts: number;
  type: GrizordEventType;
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

export interface QuestionOption {
  label: string;
  description: string;
  preview?: string;
}

export interface Question {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

/**
 * A tool call or clarifying question currently parked awaiting the operator.
 * Lives in memory on the LiveSession, so it is attached to summaries by the
 * Supervisor rather than read from SQLite.
 */
export interface PendingRequest {
  requestId: string;
  kind: 'permission' | 'question';
  toolName: string;
  input: Record<string, unknown>;
  questions: Question[] | null;
  since: number;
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
  pendingRequest: PendingRequest | null;
}

/**
 * A saved SSH connection as the renderer sees it.
 *
 * There is deliberately no password field: the secret lives sealed in the
 * database and is unsealed only inside the main process, for the length of one
 * connect. Whether one exists at all is the most the renderer is told.
 */
export interface Connection {
  id: string;
  name: string;
  username: string;
  host: string;
  port: number;
  hasPassword: boolean;
  /** The trusted host key fingerprint, or null before the first connect. */
  hostKeyFp: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ConnectionInput {
  name: string;
  username: string;
  host: string;
  port: number;
  /**
   * On create: the password to seal, or omitted for none.
   * On update: omitted keeps the stored password; '' clears it; a string
   * replaces it. There is no way to read the current one back.
   */
  password?: string;
}
