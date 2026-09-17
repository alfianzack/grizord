/**
 * Starts and stops the two child processes the desktop app supervises: the Hono
 * backend and the Next production server.
 *
 * Spawning and probing are injected so the sequencing and shutdown logic — the
 * parts that leak orphaned servers when they are wrong — are testable without
 * starting anything real.
 */

export interface SpawnChildArgs {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface ChildHandle {
  stderr: string;
  kill(): void;
  onExit(cb: (code: number | null) => void): void;
}

export interface LauncherDeps {
  spawnChild: (args: SpawnChildArgs) => ChildHandle;
  probe: (url: string) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  /** How many times to probe before giving up on a stage. */
  attempts?: number;
}

export interface LaunchConfig {
  serverDir: string;
  webDir: string;
  apiPort: number;
  webPort: number;
  dbPath: string;
  nodeExec: string;
}

export interface ChildCrash {
  name: 'backend' | 'web';
  code: number | null;
  stderr: string;
}

interface Running {
  name: 'backend' | 'web';
  child: ChildHandle;
}

const DEFAULT_ATTEMPTS = 60;

export class Launcher {
  #deps: LauncherDeps;
  #running: Running[] = [];
  #stopping = false;
  #crashSubs = new Set<(c: ChildCrash) => void>();

  constructor(deps: LauncherDeps) {
    this.#deps = deps;
  }

  onChildCrash(cb: (c: ChildCrash) => void): () => void {
    this.#crashSubs.add(cb);
    return () => { this.#crashSubs.delete(cb); };
  }

  /**
   * Backend first, then the web server — each only after the previous one
   * answers. Creating the window before its dependencies are up produces a
   * failed-fetch flash on every launch.
   */
  async start(config: LaunchConfig): Promise<{ apiUrl: string; webUrl: string }> {
    const apiUrl = `http://localhost:${config.apiPort}`;
    const webUrl = `http://localhost:${config.webPort}`;

    try {
      await this.#startStage('backend', {
        command: config.nodeExec,
        args: ['--experimental-strip-types', 'src/main.ts'],
        cwd: config.serverDir,
        env: { PORT: String(config.apiPort), ROWAN_DB: config.dbPath },
      }, `${apiUrl}/api/agents`);

      await this.#startStage('web', {
        command: config.nodeExec,
        args: ['node_modules/next/dist/bin/next', 'start', '-p', String(config.webPort)],
        cwd: config.webDir,
        env: { PORT: String(config.webPort), NEXT_PUBLIC_ROWAN_API: apiUrl },
      }, `${webUrl}/`);
    } catch (err) {
      // A later stage failing must not leave an earlier one orphaned.
      await this.stop();
      throw err;
    }

    return { apiUrl, webUrl };
  }

  /** Reverse order: the web server depends on the backend, so it goes first. */
  async stop(): Promise<void> {
    this.#stopping = true;
    for (const { child } of [...this.#running].reverse()) {
      try { child.kill(); } catch { /* already gone */ }
    }
    this.#running = [];
    this.#stopping = false;
  }

  async #startStage(
    name: 'backend' | 'web',
    spawnArgs: Omit<SpawnChildArgs, 'env'> & { env: Record<string, string> },
    probeUrl: string,
  ): Promise<void> {
    const child = this.#deps.spawnChild({
      ...spawnArgs,
      env: { ...spawnArgs.env },
    });
    this.#running.push({ name, child });

    child.onExit((code) => {
      if (this.#stopping) return;
      const stillTracked = this.#running.some((r) => r.child === child);
      if (!stillTracked) return;
      for (const cb of this.#crashSubs) {
        try { cb({ name, code, stderr: child.stderr }); } catch { /* ignore */ }
      }
    });

    const attempts = this.#deps.attempts ?? DEFAULT_ATTEMPTS;
    for (let i = 0; i < attempts; i++) {
      if (await this.#deps.probe(probeUrl)) return;
      await this.#deps.sleep(500);
    }

    throw new Error(
      `${name} did not start in time (${probeUrl}).\n${child.stderr || '(no stderr captured)'}`,
    );
  }
}
