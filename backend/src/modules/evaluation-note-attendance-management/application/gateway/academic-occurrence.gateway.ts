import type { AcademicOccurrenceSnapshot } from '../../domain/entity/realized-academic-occurrence.entity';

export interface AcademicOccurrenceGateway {
  find(schoolId: string, occurrenceId: string): AcademicOccurrenceSnapshot | undefined;
  list(schoolId: string, lessonId?: string): AcademicOccurrenceSnapshot[];
  save(schoolId: string, occurrence: AcademicOccurrenceSnapshot): void;
}
