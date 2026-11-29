/** Application consistency boundary. Storage and publication remain infrastructure concerns. */
export interface UnitOfWork {
  read<T>(work: () => Promise<T>): Promise<T>;
  write<T>(work: () => Promise<T>): Promise<T>;
}
