/**
 * Holds the unsubscribes that main opens on a renderer's behalf.
 *
 * Every `onData`/`onSummary`/`onSessionEvent` hands back a release function, and
 * main used to drop it on the floor. Nothing then ever tore a subscription down:
 * the renderer's own cleanup only removes its `ipcRenderer.on` listener, which
 * main cannot see. A pane that remounted — a tab switch, a resize, twice under
 * React StrictMode — left the old main-side subscriber wired to the same
 * webContents, so one byte from a shell arrived N times and was written into
 * xterm N times, and every mount replayed the whole scrollback again. Output
 * came out garbled and the renderer eventually had no time left for keystrokes.
 *
 * The invariant that makes that impossible: ONE subscription per owner+topic.
 * Re-subscribing replaces, it never adds. This lives outside main for the same
 * reason `shortcuts.ts` does — main imports `electron`, so logic left inside it
 * cannot be tested.
 */
export class SubscriptionRegistry {
  /** owner (a webContents id) -> topic -> unsubscribe. */
  #byOwner = new Map<string | number, Map<string, () => void>>();

  /**
   * Opens `subscribe()` for this owner and topic, after releasing whatever that
   * pair already held.
   *
   * The old one goes first on purpose: a source that replays history to each new
   * subscriber — `PtyManager.onData` replays the scrollback — would otherwise
   * deliver that replay down both, which is the duplication this class exists to
   * prevent.
   */
  add(owner: string | number, topic: string, subscribe: () => () => void): void {
    this.release(owner, topic);
    let topics = this.#byOwner.get(owner);
    if (!topics) {
      topics = new Map();
      this.#byOwner.set(owner, topics);
    }
    topics.set(topic, subscribe());
  }

  release(owner: string | number, topic: string): void {
    const topics = this.#byOwner.get(owner);
    if (!topics) return;
    const off = topics.get(topic);
    if (!off) return;
    topics.delete(topic);
    if (!topics.size) this.#byOwner.delete(owner);
    this.#call(off);
  }

  /** Everything one renderer holds — call it when its webContents goes away. */
  releaseOwner(owner: string | number): void {
    const topics = this.#byOwner.get(owner);
    if (!topics) return;
    this.#byOwner.delete(owner);
    for (const off of topics.values()) this.#call(off);
  }

  releaseAll(): void {
    for (const owner of [...this.#byOwner.keys()]) this.releaseOwner(owner);
  }

  get size(): number {
    let n = 0;
    for (const topics of this.#byOwner.values()) n += topics.size;
    return n;
  }

  #call(off: () => void): void {
    // A source that is already gone must not strand the rest of the registry.
    try { off(); } catch { /* already released */ }
  }
}
