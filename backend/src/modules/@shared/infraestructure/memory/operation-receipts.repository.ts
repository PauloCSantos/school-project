import type {
  AcademicReceiptRepository,
  StoredAcademicReceipt,
} from '../../application/operation-receipts';
import { MemoryDatabase } from './memory-database';

type Store = {
  byId: Map<string, StoredAcademicReceipt>;
  byAddress: Map<string, string>;
};

/** A receipt is part of the same MemoryDatabase candidate as the command effect. */
export class MemoryAcademicReceiptRepository implements AcademicReceiptRepository {
  constructor(private readonly database: MemoryDatabase) {
    this.store();
  }

  private store(): Store {
    return this.database.collection('academicOperationReceipts', () => ({
      byId: new Map<string, StoredAcademicReceipt>(),
      byAddress: new Map<string, string>(),
    }));
  }

  findById(id: string): StoredAcademicReceipt | undefined {
    return this.store().byId.get(id);
  }

  findByAddress(addressHash: string): StoredAcademicReceipt | undefined {
    const id = this.store().byAddress.get(addressHash);
    return id === undefined ? undefined : this.findById(id);
  }

  save(record: StoredAcademicReceipt): void {
    const { byAddress, byId } = this.store();
    byId.set(record.receipt.receiptId, record);
    byAddress.set(record.addressHash, record.receipt.receiptId);
  }

  removeExpired(now: number): void {
    const { byAddress, byId } = this.store();
    for (const [id, record] of byId) {
      if (record.expiresAt <= now) {
        byId.delete(id);
        byAddress.delete(record.addressHash);
      }
    }
  }

  afterWriteSettled(settle: () => void): void {
    this.database.afterWriteSettled(settle);
  }
}
