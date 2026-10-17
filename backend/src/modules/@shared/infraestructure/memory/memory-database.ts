import { AsyncLocalStorage } from 'async_hooks';

type Transaction = {
  state: Map<string, unknown>;
  notifications: Map<string, () => void>;
  readOnly?: boolean;
};
/** Shared R1 snapshot: readers see one committed root; failures discard the candidate. */
export class MemoryDatabase {
  private state = new Map<string, unknown>();
  private readonly context = new AsyncLocalStorage<Transaction>();
  private queue: Promise<void> = Promise.resolve();
  collection<T>(name: string, create: () => T): T {
    const state = this.context.getStore()?.state ?? this.state;
    if (!state.has(name)) state.set(name, create());
    return state.get(name) as T;
  }
  afterCommit(key: string, notify: () => void): void {
    const transaction = this.context.getStore();
    if (transaction) transaction.notifications.set(key, notify);
    else notify();
  }
  async read<T>(work: () => Promise<T>): Promise<T> {
    if (this.context.getStore()) return work();
    return this.context.run(
      { state: this.state, notifications: new Map(), readOnly: true },
      work
    );
  }
  async write<T>(
    work: () => Promise<T>,
    commit: (result: T) => boolean = () => true
  ): Promise<T> {
    const active = this.context.getStore();
    if (active && !active.readOnly) return work();
    if (active?.readOnly) throw new Error('Cannot write inside a read snapshot');
    const previous = this.queue;
    let release!: () => void;
    this.queue = new Promise<void>(resolve => {
      release = resolve;
    });
    await previous;
    const candidate: Transaction = {
      state: structuredClone(this.state),
      notifications: new Map(),
    };
    try {
      const result = await this.context.run(candidate, work);
      if (commit(result)) {
        this.state = candidate.state;
        // Revocation is synchronous with publication, before another operation can run.
        for (const notification of candidate.notifications.values()) notification();
      }
      return result;
    } finally {
      release();
    }
  }
}
