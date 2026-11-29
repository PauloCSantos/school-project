import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type { AcademicRecoveryGateway } from '../../../application/gateway/academic-recovery.gateway';
import type { AcademicRecoveryRecord } from '../../../domain/entity/academic-recovery.entity';

export class MemoryAcademicRecoveryRepository implements AcademicRecoveryGateway {
  constructor(private readonly database: MemoryDatabase) {}

  private histories(): Map<string, AcademicRecoveryRecord[]> {
    return this.database.collection('academic.results.recoveries', () => new Map());
  }

  list(schoolId: string, attemptId: string): readonly AcademicRecoveryRecord[] {
    const key = JSON.stringify([schoolId, attemptId]);
    return structuredClone(this.histories().get(key) ?? []);
  }

  append(schoolId: string, record: AcademicRecoveryRecord): void {
    const key = JSON.stringify([schoolId, record.attemptId]);
    const history = this.histories().get(key) ?? [];
    history.push(structuredClone(record));
    this.histories().set(key, history);
  }
}
