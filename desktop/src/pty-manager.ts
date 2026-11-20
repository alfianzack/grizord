/**
 * Owns every pseudo-terminal. Lives in the Electron main process only — the
 * renderer never gets a handle to one, it only sends bytes over IPC.
 *
 * The spawn function is injected so the whole manager is testable against a fake
 * PTY with no real processes, the same seam the backend uses for the Agent SDK.
 */

export interface PtyLike {
  onData(cb: (data: string) => void): void;
  onExit(cb: (e: { exitCode: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  /**
   * Backpressure. Optional because not every PtyLike can do it — but both real
   * ones can: node-pty and an ssh2 channel are Node streams underneath.
   */
  pause?(): void;
  resume?(): void;
}

export interface SpawnArgs {
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
}

export type SpawnFn = (args: SpawnArgs) => PtyLike;

export interface ShellInfo {
  /** A session id, or a generated `term:*` id for a free terminal. */
  sessionId: string;
  state: 'live' | 'exited';
  sessionEnded: boolean;
  cwd: string;
  /** What to show on the tile: a directory locally, `user@host:port` remotely. */
  label: string;
  /** Where the shell runs. The home screen only adopts unclaimed `local` ones. */
  kind: 'local' | 'ssh';
  /** True for a terminal the operator opened directly, with no agent behind it. */
  isTerminal: boolean;
}

export interface PtyManagerDeps {
  spawn: SpawnFn;
  /** Resolves a session's working directory from the database. Null if unknown. */
  resolveCwd: (sessionId: string) => string | null;
  shell: string;
  maxShells?: number;
  scrollbackBytes?: number;
  /** Unacknowledged bytes at which a shell is paused. */
  highWaterBytes?: number;
  /** ...and the level it has to fall back to before it is resumed. */
  lowWaterBytes?: number;
  /**
   * Diagnostic tap on everything a shell produces, before anything interprets
   * it. Off in normal use; see `pty-trace.ts`.
   */
  trace?: (sessionId: string, chunk: string) => void;
  /** Diagnostic events (flow-control pause/resume). Off in normal use. */
  traceNote?: (sessionId: string, text: string) => void;
}

interface LiveShell {
  sessionId: string;
  pty: PtyLike;
  cwd: string;
  label: string;
  kind: 'local' | 'ssh';
  /** True when the shell arrived ready-made (a remote one) and cannot be respawned. */
  adopted: boolean;
  state: 'live' | 'exited';
  sessionEnded: boolean;
  isTerminal: boolean;
  createdAt: number;
  scrollback: string;
  dataSubs: Set<(d: string) => void>;
  exitSubs: Set<(code: number) => void>;
  /**
   * Readiness watchers. Deliberately not `dataSubs`: that set means "a tile is
   * showing this shell" and drives flow-control accounting.
   */
  watchers: Set<{ data: (d: string) => void; end: () => void }>;
  /** Bytes sent to the renderer that it has not reported parsing yet. */
  unacked: number;
  paused: boolean;
}

/**
 * One pool for everything: local terminals across every tab and every SSH pane
 * in the Connection tab draw on the same number. Twelve read as generous per
 * tab and was not generous overall — a couple of project tabs and a few remote
 * shells reached it during ordinary work, and since nothing in the UI lists the
 * pool, "close a tile before starting another" pointed at tiles that were not
 * necessarily on screen.
 */
const DEFAULT_MAX_SHELLS = 24;
const DEFAULT_SCROLLBACK = 200_000;

/**
 * xterm queues writes and parses them asynchronously; past 50MB unparsed it
 * throws and stops rendering for good. These keep the amount in flight two
 * orders of magnitude below that, with enough of a gap between them that a
 * busy shell is not paused and resumed on every chunk.
 */
const DEFAULT_HIGH_WATER = 1_000_000;
const DEFAULT_LOW_WATER = 250_000;

/**
 * What a TUI's output looks like once the escape sequences and spacing are gone.
 * Agent CLIs draw with cursor moves rather than literal spaces, so "? for
 * shortcuts" may arrive as "?" + move + "for" + move + "shortcuts"; matching on
 * the compacted text is what makes a marker like /\?forshortcuts/ reliable.
 */
export function normalizeForMatch(s: string): string {
  return stripAnsi(s).replace(/\s+/g, '');
}

function stripAnsi(s: string): string {
  return s
    // OSC: ESC ] ... terminated by BEL or ESC \
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // CSI: ESC [ params intermediates final
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}

/**
 * The output after the shell echoed `program` and moved to a new line, ANSI
 * stripped; null while that echo has not been seen. With no program, all of it.
 *
 * Matching only past the echo keeps the shell's own prompt out of a readiness
 * check: a two-line prompt (a rule of ─, then ❯ on the next line) looks like an
 * agent's input box once whitespace is gone. The line break is what makes it the
 * echo — a prompt that merely contains the name, as in `C:\...\claude\x>`, is
 * not followed by one.
 */
function afterEchoOf(raw: string, program: string | undefined): string | null {
  const text = stripAnsi(raw);
  if (program === undefined) return text;
  const echo = new RegExp(program.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\r?\\n').exec(text);
  return echo ? text.slice(echo.index + echo[0].length) : null;
}

/** The one readiness test, shared by the waiting and the instant check. */
function readyIn(raw: string, marker: RegExp, afterEcho: string | undefined): boolean {
  const text = afterEchoOf(raw, afterEcho);
  return text !== null && marker.test(normalizeForMatch(text));
}

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
/** Gap between the paste and the Enter that submits it; some TUIs drop a fused one. */
const PASTE_ENTER_DELAY_MS = 100;
/** Enough raw output to hold any marker; the tail is all that can still matter. */
const WATCH_BUFFER_CHARS = 100_000;

export class PtyManager {
  #shells = new Map<string, LiveShell>();
  #deps: PtyManagerDeps;
  #maxShells: number;
  #scrollbackBytes: number;
  #highWater: number;
  #lowWater: number;

  constructor(deps: PtyManagerDeps) {
    this.#deps = deps;
    this.#maxShells = deps.maxShells ?? DEFAULT_MAX_SHELLS;
    this.#scrollbackBytes = deps.scrollbackBytes ?? DEFAULT_SCROLLBACK;
    this.#highWater = deps.highWaterBytes ?? DEFAULT_HIGH_WATER;
    this.#lowWater = deps.lowWaterBytes ?? DEFAULT_LOW_WATER;
  }

  /**
   * The renderer names a SESSION, never a directory or a program — main resolves
   * the cwd itself. A contract that accepted {command, cwd} would turn any
   * renderer bug into arbitrary process spawning.
   */
  create(sessionId: string): void {
    if (this.#shells.has(sessionId)) return;

    const cwd = this.#deps.resolveCwd(sessionId);
    if (!cwd) {
      throw new Error(`unknown session or no working directory: ${sessionId}`);
    }

    this.ensureRoom();
    this.#spawnInto(sessionId, cwd, false);
  }

  /**
   * A shell with no agent behind it.
   *
   * The directory is supplied by main — from the native folder dialog — never by
   * the renderer, which is why the IPC surface exposes a no-argument
   * `createTerminal()` rather than one that takes a path.
   */
  createTerminal(terminalId: string, cwd: string): void {
    if (this.#shells.has(terminalId)) return;
    if (!cwd) throw new Error('a terminal needs a working directory');
    this.ensureRoom();
    this.#spawnInto(terminalId, cwd, true);
  }

  /**
   * An agent CLI in a terminal: the normal shell, with the program typed into it.
   *
   * Going through the shell rather than spawning the program directly means that
   * when the CLI exits the operator is left at a prompt in the folder. As with
   * `createTerminal`, main supplies both cwd and program — never the renderer.
   */
  createChat(chatId: string, cwd: string, program: string): void {
    if (this.#shells.has(chatId)) return;
    if (!cwd) throw new Error('a chat needs a working directory');
    this.ensureRoom();
    this.#spawnInto(chatId, cwd, true);
    this.#shells.get(chatId)?.pty.write(program + '\r');
  }

  /** Respawn a shell the operator exited, in the same directory. */
  restart(sessionId: string): void {
    const existing = this.#shells.get(sessionId);
    if (!existing) {
      this.create(sessionId);
      return;
    }
    if (existing.state === 'live') return;
    // A remote shell has no command to re-run. The renderer reconnects instead,
    // through the ssh path, which needs the connection id we do not hold.
    if (existing.adopted) return;
    const { cwd, sessionEnded, isTerminal } = existing;
    this.#shells.delete(sessionId);
    this.#spawnInto(sessionId, cwd, isTerminal);
    const fresh = this.#shells.get(sessionId);
    if (fresh) fresh.sessionEnded = sessionEnded;
  }

  write(sessionId: string, data: string): void {
    const s = this.#shells.get(sessionId);
    // Unknown or dead shells are ignored: an IPC call racing a shell's exit is
    // normal, and throwing here would surface as an unhandled rejection.
    if (!s || s.state !== 'live') return;
    s.pty.write(data);
  }

  /**
   * Resolves true once `marker` has appeared in the shell's output (ANSI and
   * whitespace stripped, everything since spawn — or, with `afterEcho`, only
   * what follows the shell's echo of that program) AND output has then been
   * quiet for `settleMs`. False on timeout, exit, kill or an unknown session;
   * with `afterEcho`, also when the echo never shows.
   *
   * Never timing alone: a shell banner, the echoed command and the prompt must
   * not count as an agent's input box being ready.
   */
  waitForOutput(
    sessionId: string,
    marker: RegExp,
    opts: { timeoutMs: number; settleMs: number; afterEcho?: string },
  ): Promise<boolean> {
    const s = this.#shells.get(sessionId);
    if (!s || s.state !== 'live') return Promise.resolve(false);

    return new Promise<boolean>((resolve) => {
      // Raw, not normalised per chunk: an escape sequence can straddle two chunks.
      let raw = s.scrollback;
      // Once the echo is found, `raw` is cut to what follows it, so the window
      // sliding on can never bring the prompt back into view.
      let pendingEcho = opts.afterEcho;
      const ready = (): boolean => {
        if (pendingEcho !== undefined) {
          const rest = afterEchoOf(raw, pendingEcho);
          if (rest === null) return false;
          raw = rest;
          pendingEcho = undefined;
        }
        return readyIn(raw, marker, undefined);
      };
      let matched = false;
      let settleTimer: ReturnType<typeof setTimeout> | undefined;
      const watcher = { data: onData, end: () => finish(false) };

      const finish = (ok: boolean) => {
        clearTimeout(settleTimer);
        clearTimeout(timeoutTimer);
        s.watchers.delete(watcher);
        resolve(ok);
      };
      const armSettle = () => {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => finish(true), opts.settleMs);
      };
      function onData(d: string) {
        if (!matched) {
          raw = (raw + d).slice(-WATCH_BUFFER_CHARS);
          matched = ready();
          if (!matched) return;
        }
        armSettle();
      }

      const timeoutTimer = setTimeout(() => finish(false), opts.timeoutMs);
      s.watchers.add(watcher);
      if (ready()) {
        matched = true;
        armSettle();
      }
    });
  }

  /**
   * Whether `marker` is in the shell's scrollback right now, under the same
   * rules as `waitForOutput` (normalised, and only past the echo of
   * `afterEcho`). False for an unknown or exited shell.
   */
  outputMatches(sessionId: string, marker: RegExp, opts: { afterEcho?: string }): boolean {
    const s = this.#shells.get(sessionId);
    if (!s || s.state !== 'live') return false;
    return readyIn(s.scrollback, marker, opts.afterEcho);
  }

  /**
   * Types text into a shell as one bracketed paste, then presses Enter.
   *
   * ESC is stripped from the text: left in, a pasted `ESC[201~` would end the
   * paste early and the rest would be read as keystrokes. Enter is a separate
   * write because a TUI that sees it fused to the paste may treat it as part of
   * the pasted text instead of a submit.
   *
   * False, with nothing written, for an unknown or exited shell.
   */
  paste(sessionId: string, text: string): boolean {
    const s = this.#shells.get(sessionId);
    if (!s || s.state !== 'live') return false;
    s.pty.write(PASTE_START + text.replace(/\x1b/g, '') + PASTE_END);
    setTimeout(() => {
      if (s.state === 'live' && this.#shells.get(sessionId) === s) s.pty.write('\r');
    }, PASTE_ENTER_DELAY_MS);
    return true;
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const s = this.#shells.get(sessionId);
    if (!s || s.state !== 'live') return;
    s.pty.resize(cols, rows);
  }

  /** Replays the scrollback immediately, then streams. Returns an unsubscribe. */
  onData(sessionId: string, cb: (data: string) => void): () => void {
    const s = this.#shells.get(sessionId);
    if (!s) return () => {};
    if (s.scrollback) cb(s.scrollback);
    s.dataSubs.add(cb);
    return () => {
      s.dataSubs.delete(cb);
      // Nothing is in flight to a tile that is gone. Carrying the debt over
      // would throttle — or permanently pause — the next tile to open on it.
      if (!s.dataSubs.size) {
        s.unacked = 0;
        this.#resume(s);
      }
    };
  }

  /**
   * The renderer reporting that xterm has finished parsing that many bytes.
   *
   * This is the half of flow control main cannot infer: delivery over IPC says
   * nothing about whether the terminal has caught up, and it is the terminal
   * falling behind that matters.
   */
  ack(sessionId: string, bytes: number): void {
    const s = this.#shells.get(sessionId);
    if (!s) return;
    s.unacked = Math.max(0, s.unacked - bytes);
    if (s.paused && s.unacked <= this.#lowWater) this.#resume(s);
  }

  /** Diagnostics only: whether flow control is currently holding this shell. */
  isPaused(sessionId: string): boolean {
    return this.#shells.get(sessionId)?.paused ?? false;
  }

  #resume(s: LiveShell): void {
    if (!s.paused) return;
    s.paused = false;
    this.#deps.traceNote?.(s.sessionId, `resumed at ${s.unacked}B unacked`);
    try { s.pty.resume?.(); } catch { /* already gone */ }
  }

  onExit(sessionId: string, cb: (code: number) => void): () => void {
    const s = this.#shells.get(sessionId);
    if (!s) return () => {};
    s.exitSubs.add(cb);
    return () => { s.exitSubs.delete(cb); };
  }

  /** The session finished; the shell deliberately stays so the work can be inspected. */
  markSessionEnded(sessionId: string): void {
    const s = this.#shells.get(sessionId);
    if (s) s.sessionEnded = true;
  }

  /** The operator closed the tile. This is the only path that kills a live shell. */
  kill(sessionId: string): void {
    const s = this.#shells.get(sessionId);
    if (!s) return;
    try { s.pty.kill(); } catch { /* already gone */ }
    this.#shells.delete(sessionId);
    for (const w of [...s.watchers]) w.end();
  }

  list(): ShellInfo[] {
    return [...this.#shells.values()].map((s) => ({
      sessionId: s.sessionId,
      state: s.state,
      sessionEnded: s.sessionEnded,
      cwd: s.cwd,
      label: s.label,
      kind: s.kind,
      isTerminal: s.isTerminal,
    }));
  }

  disposeAll(): void {
    for (const id of [...this.#shells.keys()]) this.kill(id);
  }

  #spawnInto(sessionId: string, cwd: string, isTerminal: boolean): void {
    const pty = this.#deps.spawn({ shell: this.#deps.shell, cwd, cols: 80, rows: 24 });
    this.#register({ sessionId, pty, cwd, label: cwd, kind: 'local', isTerminal, adopted: false });
  }

  /**
   * Takes over a shell that is already open — an SSH channel dialled by main.
   *
   * The manager stays synchronous: connecting is asynchronous and belongs to the
   * caller, which hands over a ready PtyLike. From here on a remote shell is
   * indistinguishable from a local one, which is the whole point.
   */
  adopt(id: string, pty: PtyLike, label: string): void {
    if (this.#shells.has(id)) throw new Error(`a shell is already open for ${id}`);
    this.#register({ sessionId: id, pty, cwd: '', label, kind: 'ssh', isTerminal: true, adopted: true });
  }

  #register(args: {
    sessionId: string; pty: PtyLike; cwd: string; label: string;
    kind: 'local' | 'ssh'; isTerminal: boolean; adopted: boolean;
  }): void {
    const shell: LiveShell = {
      ...args,
      state: 'live',
      sessionEnded: false,
      createdAt: Date.now(),
      scrollback: '',
      dataSubs: new Set(),
      exitSubs: new Set(),
      watchers: new Set(),
      unacked: 0,
      paused: false,
    };
    this.#shells.set(args.sessionId, shell);

    args.pty.onData((d) => {
      // First, before the ring truncates it or a subscriber transforms it: the
      // trace has to show what the shell sent, not what survived the plumbing.
      this.#deps.trace?.(args.sessionId, d);

      // Bounded ring: a tile remounts on navigation, on resize, and twice under
      // React StrictMode. Without replayable history every remount looks dead.
      shell.scrollback = (shell.scrollback + d).slice(-this.#scrollbackBytes);
      for (const w of [...shell.watchers]) w.data(d);
      for (const cb of shell.dataSubs) {
        try { cb(d); } catch { /* a bad subscriber must not break the shell */ }
      }

      // Only against a tile that is actually showing this shell. With none
      // open the bytes go to the scrollback ring and nothing is in flight.
      if (!shell.dataSubs.size) return;
      shell.unacked += d.length;
      if (!shell.paused && shell.unacked > this.#highWater) {
        shell.paused = true;
        this.#deps.traceNote?.(args.sessionId, `PAUSED at ${shell.unacked}B unacked`);
        // Pausing only stops us reading; the shell blocks on its own pipe and
        // no output is lost, which is the whole point of doing it here rather
        // than dropping chunks further down.
        try { shell.pty.pause?.(); } catch { /* already gone */ }
      }
    });

    args.pty.onExit(({ exitCode }) => {
      shell.state = 'exited';
      for (const w of [...shell.watchers]) w.end();
      for (const cb of shell.exitSubs) {
        try { cb(exitCode); } catch { /* as above */ }
      }
    });
  }

  /**
   * Makes room for one more shell, or throws.
   *
   * Public because dialling SSH is expensive and externally visible: main calls
   * this BEFORE opening a connection, so hitting the cap never leaves a stray
   * session on somebody's server.
   */
  ensureRoom(): void {
    if (this.#shells.size < this.#maxShells) return;

    const reapable = [...this.#shells.values()]
      .filter((s) => s.sessionEnded || s.state === 'exited')
      .sort((a, b) => a.createdAt - b.createdAt);

    if (!reapable.length) {
      throw new Error(
        `too many shells open (${this.#shells.size}); close a tile before starting another`,
      );
    }
    this.kill(reapable[0].sessionId);
  }
}
