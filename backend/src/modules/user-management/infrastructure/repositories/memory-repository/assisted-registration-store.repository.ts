import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type {
  AssistedFirstAccessAttempt,
  AssistedProfile,
  AssistedReceipt,
  AssistedRegistrationStore,
  PreparationOrigin,
  StoredPreparation,
} from '../../../application/gateway/assisted-registration-store.gateway';

export class MemoryAssistedRegistrationStore implements AssistedRegistrationStore {
  constructor(private readonly database: MemoryDatabase) {
    this.preparationRecords();
    this.profileRecords();
    this.receiptRecords();
    this.attemptRecords();
  }

  private preparationRecords() {
    return this.database.collection(
      'personPreRegistrations',
      () => new Map<string, StoredPreparation>()
    );
  }

  private profileRecords() {
    return this.database.collection(
      'assistedRegistrationProfiles',
      () => new Map<string, AssistedProfile>()
    );
  }

  private receiptRecords() {
    return this.database.collection(
      'assistedRegistrationReceipts',
      () => new Map<string, AssistedReceipt>()
    );
  }

  private attemptRecords() {
    return this.database.collection(
      'assistedFirstAccessAttempts',
      () => new Map<string, AssistedFirstAccessAttempt>()
    );
  }

  attempt(id: string) {
    return this.attemptRecords().get(id);
  }

  saveAttempt(attempt: AssistedFirstAccessAttempt) {
    this.attemptRecords().set(attempt.id, attempt);
  }

  purgeAttempts(now: number) {
    const records = this.attemptRecords();
    for (const [id, attempt] of records)
      if (attempt.expiresAt <= now) records.delete(id);
  }

  private receiptKey(origin: PreparationOrigin, key: string) {
    return JSON.stringify([origin.organizationId, origin.personId, origin.role, key]);
  }

  profile(id: string) {
    return this.profileRecords().get(id);
  }

  profiles() {
    return [...this.profileRecords().values()];
  }

  saveProfile(profile: AssistedProfile) {
    this.profileRecords().set(profile.id, profile);
  }

  receipt(origin: PreparationOrigin, key: string) {
    return this.receiptRecords().get(this.receiptKey(origin, key));
  }

  saveReceipt(receipt: AssistedReceipt, now: number) {
    const records = this.receiptRecords();
    for (const [key, prior] of records)
      if (prior.expiresAt <= now) records.delete(key);
    records.set(this.receiptKey(receipt.origin, receipt.key), receipt);
  }

  preparation(id: string) {
    return this.preparationRecords().get(id);
  }

  preparations() {
    return [...this.preparationRecords().values()];
  }

  savePreparation(preparation: StoredPreparation) {
    this.preparationRecords().set(preparation.current.id, preparation);
  }

  removePreparation(id: string) {
    this.preparationRecords().delete(id);
  }
}
