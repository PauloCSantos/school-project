import { UnitOfWork } from '../../application/unit-of-work';
import { MemoryDatabase } from './memory-database';

/** The composition shares this adapter and its database across all participants. */
export class MemoryUnitOfWork implements UnitOfWork {
  constructor(private readonly database: MemoryDatabase) {}

  read<T>(work: () => Promise<T>): Promise<T> {
    return this.database.read(work);
  }

  write<T>(work: () => Promise<T>): Promise<T> {
    return this.database.write(work);
  }
}
