import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type { AcademicOccurrenceGateway } from '../../../application/gateway/academic-occurrence.gateway';
import type { AcademicOccurrenceSnapshot } from '../../../domain/entity/realized-academic-occurrence.entity';

export class MemoryAcademicOccurrenceRepository implements AcademicOccurrenceGateway {
  constructor(private readonly database: MemoryDatabase) {
    this.schools();
  }

  private schools(): Map<string, Map<string, AcademicOccurrenceSnapshot>> {
    return this.database.collection('academic.occurrences', () => new Map());
  }

  find(schoolId: string, occurrenceId: string): AcademicOccurrenceSnapshot | undefined {
    const occurrence = this.schools().get(schoolId)?.get(occurrenceId);
    return occurrence && structuredClone(occurrence);
  }

  list(schoolId: string, lessonId?: string): AcademicOccurrenceSnapshot[] {
    return Array.from(this.schools().get(schoolId)?.values() ?? [])
      .filter(occurrence => lessonId === undefined || occurrence.lessonId === lessonId)
      .map(occurrence => structuredClone(occurrence));
  }

  save(schoolId: string, occurrence: AcademicOccurrenceSnapshot): void {
    const schools = this.schools();
    const occurrences =
      schools.get(schoolId) ?? new Map<string, AcademicOccurrenceSnapshot>();
    occurrences.set(occurrence.id, structuredClone(occurrence));
    schools.set(schoolId, occurrences);
  }
}
