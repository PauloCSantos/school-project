import { AsyncLocalStorage } from 'async_hooks';

type Transaction = {
  state: Map<string, unknown>;
  notifications: Map<string, () => void>;
  settlements: Set<() => void>;
  readOnly?: boolean;
  failed?: boolean;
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
  /** Clear request-local state when the outer candidate commits or is discarded. */
  afterWriteSettled(settle: () => void): void {
    const transaction = this.context.getStore();
    if (!transaction || transaction.readOnly) throw new Error('No active write candidate');
    transaction.settlements.add(settle);
  }
  async read<T>(work: () => Promise<T>): Promise<T> {
    if (this.context.getStore()) return work();
    return this.context.run(
      { state: this.state, notifications: new Map(), settlements: new Set(), readOnly: true },
      work
    );
  }
  async write<T>(
    work: () => Promise<T>,
    commit: (result: T) => boolean = () => true
  ): Promise<T> {
    return this.runWrite(work, commit, false);
  }

  /** Legacy onboarding publishes in order even after a partial failure; it promises no rollback. */
  async publishInOrder<T>(
    work: () => Promise<T>,
    accept: (result: T) => boolean = () => true
  ): Promise<T> {
    return this.runWrite(work, accept, true);
  }

  private async runWrite<T>(
    work: () => Promise<T>,
    commit: (result: T) => boolean,
    preservePartialFailure: boolean
  ): Promise<T> {
    const active = this.context.getStore();
    if (active && !active.readOnly) {
      try {
        return await work();
      } catch (error) {
        active.failed = true;
        throw error;
      }
    }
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
      settlements: new Set(),
    };
    let published = false;
    try {
      const result = await this.context.run(candidate, work);
      if (candidate.failed) throw new Error('Unit of work participant failed');
      if (commit(result)) {
        this.state = candidate.state;
        published = true;
        // Revocation is synchronous with publication, before another operation can run.
        for (const notification of candidate.notifications.values()) notification();
      }
      return result;
    } catch (error) {
      if (preservePartialFailure && !published) {
        this.state = candidate.state;
        published = true;
        for (const notification of candidate.notifications.values()) notification();
      }
      throw error;
    } finally {
      try {
        for (const settle of candidate.settlements) settle();
      } finally {
        release();
      }
    }
  }
}
