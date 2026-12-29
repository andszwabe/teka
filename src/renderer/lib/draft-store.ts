/**
 * Unsaved form text that outlives the form. The App owns the store; a form reads its entry when it opens
 * and attaches a writer, which runs when the form goes away and whenever somebody asks what is unsaved.
 */
export class DraftStore<T> {
  private readonly entries = new Map<string, T>();
  private readonly writers = new Set<() => void>();

  get(key: string): T | undefined {
    return this.entries.get(key);
  }

  set(key: string, draft: T): void {
    this.entries.set(key, draft);
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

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
