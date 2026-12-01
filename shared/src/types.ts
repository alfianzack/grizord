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

export type GridAgentEventType =
  /** What the operator typed: the first prompt and every follow-up. */
  | 'user_message'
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

export interface GridAgentEvent {
  seq: number;
  ts: number;
  type: GridAgentEventType;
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

/**
 * One session row of a chat-view chat, with its stored events. A chat continued
 * after a restart or Stop has several, root first.
 */
export interface ChatSegment {
  session: Session;
  events: GridAgentEvent[];
  /** Set when this session resumed an earlier Claude Code session not started here. */
  resumedFromSdk: string | null;
  /**
   * The last message of that earlier session when it was resumed. Resuming keeps
   * the same Claude Code session, so later turns land in the same file; history
   * is drawn up to here and the rest comes from this chat's own events.
   */
  resumedUpTo: string | null;
}

/** Where an earlier Claude Code session was started; null when unknown or chat view. */
export type EarlierSource = 'terminal' | 'vscode' | null;

/** A Claude Code session for a project folder, from any client. */
export interface EarlierChat {
  sdkSessionId: string;
  title: string;
  lastModified: number;
  createdAt: number | null;
  source: EarlierSource;
  /** The newest Grid Agent session continuing it, when there is one. */
  gridSessionId: string | null;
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
  /** True when the SDK offered rules that would stop it asking again ("Allow always"). Chat view only. */
  canAlwaysAllow: boolean;
  /** What that button should say: the rule it saves, or that it allows every edit this session. */
  alwaysLabel: 'Allow always' | 'Allow all edits this session' | null;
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

// ---------------------------------------------------------------- editor

/** A folder opened in an Editor tab. The renderer holds only the id. */
export interface EditorRoot {
  id: string;
  path: string;
  /** False when the folder was moved or deleted since it was picked. */
  exists: boolean;
}

/** A folder pinned in the sidebar. `id` is the editor-root id. */
export interface Project {
  id: string;
  /** The folder's last path segment. */
  name: string;
  path: string;
  /** False when the folder was moved or deleted since it was added. */
  exists: boolean;
}

/**
 * An agent CLI a chat can run in its terminal. Named "chat agent" because
 * `Agent` and `listAgents` already mean Claude Agent SDK agents.
 */
export interface ChatAgent {
  id: string;
  label: string;
  /** False when the CLI is not on PATH. */
  installed: boolean;
}

export interface EditorEntry {
  /** Relative to the root, always with forward slashes. */
  path: string;
  name: string;
  isDir: boolean;
}

export interface EditorFile {
  content: string;
  mtimeMs: number;
  eol: '\n' | '\r\n';
}

export type EditorWriteResult =
  | { conflict: false; mtimeMs: number }
  | { conflict: true };

export interface EditorSearchOptions {
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  /** Comma-separated: `*.ts, src/**` style globs, or plain text a path must contain. Empty = every file. */
  include?: string;
  exclude?: string;
}

export interface EditorSearchHit {
  /** 1-based, as Monaco counts. */
  line: number;
  column: number;
  length: number;
  /** The matching line, trimmed to a readable width. */
  preview: string;
  /** Where the match starts inside `preview` (0-based), for highlighting it. */
  previewOffset: number;
}

export interface EditorSearchFile {
  path: string;
  hits: EditorSearchHit[];
}

export interface EditorSearchResult {
  files: EditorSearchFile[];
  /** True when a cap cut the search short. */
  truncated: boolean;
}

/**
 * What a replace touches: a file, and optionally just some of its matches. With
 * no `hits`, every match of the query in the file is replaced.
 */
export interface EditorReplaceTarget {
  path: string;
  hits?: Array<{ line: number; column: number; length: number }>;
}

export interface EditorReplaceResult {
  /** Matches replaced. */
  replaced: number;
  /** Files written. */
  files: number;
  /** Files left alone, with why: unsaved edits, gone, unreadable. */
  skipped: Array<{ path: string; reason: string }>;
}
