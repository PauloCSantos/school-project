import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type {
  ClosedOfferingResultsGateway,
  ClosedOfferingSnapshot,
} from '../../../application/gateway/closed-offering-results.gateway';

export class MemoryClosedOfferingResultsRepository
  implements ClosedOfferingResultsGateway
{
  constructor(private readonly database: MemoryDatabase) {}

  private snapshots() {
    return this.database.collection(
      'academic.results.closed-offerings',
      () => new Map<string, Map<string, ClosedOfferingSnapshot>>()
    );
  }

  find(schoolId: string, offeringId: string, attemptId: string) {
    return structuredClone(
      this.snapshots()
        .get(JSON.stringify([schoolId, offeringId]))
        ?.get(attemptId)
    );
  }

  list(schoolId: string, offeringId: string) {
    const rows = this.snapshots().get(JSON.stringify([schoolId, offeringId]));
    return structuredClone(rows ? [...rows.values()] : []);
  }

  save(schoolId: string, offeringId: string, snapshot: ClosedOfferingSnapshot) {
    const key = JSON.stringify([schoolId, offeringId]);
    const snapshots = this.snapshots();
    const offering = snapshots.get(key) ?? new Map<string, ClosedOfferingSnapshot>();
    offering.set(snapshot.result.attemptId, structuredClone(snapshot));
    snapshots.set(key, offering);
  }
}
