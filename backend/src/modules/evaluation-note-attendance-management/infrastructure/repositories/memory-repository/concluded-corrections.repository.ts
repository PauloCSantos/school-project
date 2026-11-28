import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type {
  ConcludedCorrection,
  ConcludedCorrectionsGateway,
} from '../../../application/gateway/concluded-corrections.gateway';

export class MemoryConcludedCorrectionsRepository implements ConcludedCorrectionsGateway {
  constructor(private readonly database: MemoryDatabase) {}

  private histories() {
    return this.database.collection(
      'academic.results.concluded-corrections',
      () => new Map<string, ConcludedCorrection[]>()
    );
  }

  list(schoolId: string, offeringId: string) {
    return structuredClone(
      this.histories().get(JSON.stringify([schoolId, offeringId])) ?? []
    );
  }

  append(schoolId: string, event: ConcludedCorrection) {
    const key = JSON.stringify([schoolId, event.offeringId]);
    const rows = this.histories().get(key) ?? [];
    this.histories().set(key, [...rows, structuredClone(event)]);
  }
}
