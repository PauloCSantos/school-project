/** Publication boundary shared by R1 repositories and application coordinators. */
export interface SnapshotGateway {
  collection<T>(name: string, create: () => T): T;
  write<T>(work: () => Promise<T>, commit?: (result: T) => boolean): Promise<T>;
}
