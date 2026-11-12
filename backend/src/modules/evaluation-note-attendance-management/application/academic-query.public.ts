import type { TokenData } from '@/modules/@shared/type/sharedTypes';

export interface AttendanceOccurrenceQuery {
  lessonId: string;
  dateFrom: string;
  dateTo: string;
}

export interface AcademicRoutineQueryFacade {
  countAttendanceOccurrences(
    context: TokenData,
    input: AttendanceOccurrenceQuery
  ): Promise<number>;
}
