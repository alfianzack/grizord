/**
 * Keeps the window from closing over unsaved editor files.
 *
 * `beforeunload` cannot do this in Electron: returning a value there cancels
 * the close silently, with no dialog, so the window just refuses to go away.
 * Instead the renderer reports how many files are unsaved, and main asks in
 * its own dialog from the window's `close` event.
 *
 * Electron's `close` must be cancelled synchronously, but the question is
 * async — so the first close is always cancelled, and a confirmed answer
 * closes the window again with the guard lifted.
 */
export class UnsavedGuard {
  private unsaved = 0;
  private allowed = false;
  private asking = false;

  report(count: number): void {
    this.unsaved = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  }

  shouldBlockClose(): boolean {
    return !this.allowed && this.unsaved > 0;
  }

  async confirm(ask: (unsaved: number) => Promise<boolean>, close: () => void): Promise<void> {
    if (this.asking) return;
    this.asking = true;
    try {
      if (!(await ask(this.unsaved))) return;
      this.allowed = true;
      close();
    } finally {
      this.asking = false;
    }
  }
}
