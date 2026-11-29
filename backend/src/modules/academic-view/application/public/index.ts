import type { AcademicFulfillmentService } from '../academic-fulfillment.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { LessonMeeting } from '@/modules/schedule-lesson-management/application/public';

export type AcademicQueryRow = {
  rowId: string;
  lesson: { id: string; name: string; semester: 1 | 2; meetings: LessonMeeting[] };
  student: { id: string; displayName: string } | null;
  evaluation: { id: string; type: string; maxScore: number } | null;
  grade: { id: string; score: number } | null;
  attendance: { occurrenceCount: number; presentCount: number };
};
export type AcademicQueryResult = {
  data: AcademicQueryRow[];
  page: { next: string | null };
  period: { dateFrom: string; dateTo: string; scope: 'attendance-only' };
};
export interface AcademicQueryFacade {
  list(context: TokenData, query: Record<string, unknown>): Promise<AcademicQueryResult>;
}
export class ExistingAcademicQueryFacade implements AcademicQueryFacade {
  constructor(private readonly query: AcademicQueryFacade) {}
  list(context: TokenData, query: Record<string, unknown>): Promise<AcademicQueryResult> {
    return this.query.list(context, query);
  }
}

export type AcademicFulfillmentQueryFacade = Pick<AcademicFulfillmentService, 'calculate'>;
