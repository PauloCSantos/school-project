import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { LessonContext } from './public';

/** Complete authorized lesson projection for academic query consumers. */
export interface AcademicLessonContext extends LessonContext {
  name: string;
  semester: 1 | 2;
}

/** Read-only academic queries, separate from the minimal mutation references. */
export interface AcademicStructureQueryFacade {
  getAcademicLesson(context: TokenData, id: string): Promise<AcademicLessonContext>;
  listAcademicLessons(context: TokenData): Promise<AcademicLessonContext[]>;
}
