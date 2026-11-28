import type { AcademicConclusion } from '../public';

export interface AcademicConclusionsGateway {
  version(schoolId: string, journeyId: string): number;
  advance(schoolId: string, journeyId: string): number;
  list(schoolId: string, journeyId: string): readonly AcademicConclusion[];
  append(schoolId: string, event: AcademicConclusion): void;
}
