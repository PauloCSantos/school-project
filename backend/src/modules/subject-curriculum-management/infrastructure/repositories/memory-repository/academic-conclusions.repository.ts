import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type {
  AcademicConclusion,
  AcademicConclusionsGateway,
} from '../../../application/public';

type FulfillmentRecord = { version: number; history: AcademicConclusion[] };

export class MemoryAcademicConclusionsRepository implements AcademicConclusionsGateway {
  constructor(private readonly database: MemoryDatabase) {
    this.schools();
  }

  private schools(): Map<string, Map<string, FulfillmentRecord>> {
    return this.database.collection('academicConclusionsBySchool', () => new Map());
  }

  private recordForWrite(schoolId: string, journeyId: string): FulfillmentRecord {
    const schools = this.schools();
    const journeys = schools.get(schoolId) ?? new Map<string, FulfillmentRecord>();
    schools.set(schoolId, journeys);
    const record = journeys.get(journeyId) ?? { version: 1, history: [] };
    journeys.set(journeyId, record);
    return record;
  }

  version(schoolId: string, journeyId: string): number {
    return this.schools().get(schoolId)?.get(journeyId)?.version ?? 1;
  }

  advance(schoolId: string, journeyId: string): number {
    const record = this.recordForWrite(schoolId, journeyId);
    record.version += 1;
    return record.version;
  }

  list(schoolId: string, journeyId: string): readonly AcademicConclusion[] {
    return structuredClone(this.schools().get(schoolId)?.get(journeyId)?.history ?? []);
  }

  append(schoolId: string, event: AcademicConclusion): void {
    this.recordForWrite(schoolId, event.journeyId).history.push(structuredClone(event));
  }
}
