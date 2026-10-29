export type { default as SubjectFacade } from '../facade/interface/subject.interface';
export type { default as CurriculumFacade } from '../facade/interface/curriculum.interface';

import type { TokenData } from '@/modules/@shared/type/sharedTypes';

export type AcademicKind = 'subjects' | 'curricula';
export type AcademicData = {
  id: string;
  name: string;
  state: string;
  version: number;
  description?: string;
  yearsToComplete?: number;
  subjectIds?: string[];
};
export type AcademicEnvelope = { data: AcademicData; meta: { version: number } };
/** Complete authorized DTO surface. No repository or entity crosses the boundary. */
export interface AcademicStructureFacade {
  get(context: TokenData, kind: AcademicKind, id: string): Promise<AcademicEnvelope>;
  list(
    context: TokenData,
    kind: AcademicKind,
    query: Record<string, unknown>
  ): Promise<{
    data: AcademicData[];
    page: { next: string | null };
  }>;
  create(
    context: TokenData,
    kind: AcademicKind,
    input: unknown,
    key: unknown
  ): Promise<AcademicEnvelope>;
  patch(
    context: TokenData,
    kind: AcademicKind,
    id: string,
    input: unknown,
    version: unknown
  ): Promise<AcademicEnvelope>;
  deactivate(
    context: TokenData,
    kind: AcademicKind,
    id: string,
    version: unknown
  ): Promise<void>;
  associate(
    context: TokenData,
    curriculumId: string,
    subjectId: string,
    version: unknown,
    remove?: boolean
  ): Promise<void>;
}
/** Session authority is supplied by the composition, without an Identity infrastructure import. */
export interface AcademicSessions {
  validateToken(token: string): Promise<TokenData | null>;
}
