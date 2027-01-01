/**
 * Unsaved form text that outlives the form. The App owns the store; a form reads its entry when it opens
 * and attaches a writer, which runs when the form goes away and whenever somebody asks what is unsaved.
 */
export class DraftStore<T> {
  private readonly entries = new Map<string, T>();
  private readonly writers = new Set<() => void>();

  private readonly listeners = new Set<() => void>();

  get(key: string): T | undefined {
    return this.entries.get(key);
  }

  set(key: string, draft: T): void {
    this.entries.set(key, draft);
    for (const listener of this.listeners) listener();
  }

  delete(key: string): void {
    this.entries.delete(key);
    for (const listener of this.listeners) listener();
  }

  /** Hears of every `set` and `delete`; bound, so it can be handed to `useSyncExternalStore`. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The writer puts the open form's unsaved state in the store, or removes its entry when it is clean. */
  attach(write: () => void): () => void {
    this.writers.add(write);
    return () => {
      this.writers.delete(write);
      write();
    };
  }

  /** Everything unsaved right now, including what the open form holds. */
  unsaved(): T[] {
    for (const write of this.writers) write();
    return [...this.entries.values()];
  }

  /** The keys of everything unsaved right now. */
  unsavedKeys(): string[] {
    for (const write of this.writers) write();
    return [...this.entries.keys()];
  }
}
