import type { TokenData } from '@/modules/@shared/type/sharedTypes';

export type CurriculumSubjectRemoval = {
  organizationId: string;
  curriculumId: string;
  subjectId: string;
  actor: Pick<TokenData, 'email' | 'role'>;
  previousVersion: number;
  version: number;
  removedAt: string;
};
/** Functional removal history is published or discarded with the relationship change. */
export interface AcademicHistory {
  recordRemoval(entry: CurriculumSubjectRemoval): void;
}
