import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { Weekday } from '@/modules/schedule-lesson-management/application/public';

export type EvaluationReference = {
  id: string;
  version: number;
  state: string;
  lessonId: string;
  teacherId: string;
  type: string;
  maxScore: number;
};
export type GradeReference = {
  id: string;
  version: number;
  state: string;
  evaluationId: string;
  studentId: string;
  score: number;
};
export type AttendanceInput = {
  lessonId: string;
  studentId: string;
  occurredOn: string;
  weekday: Weekday;
  startTime: string;
  present: boolean;
};
export type AttendanceRecord = AttendanceInput & {
  id: string;
  version: number;
  state: string;
  student: { id: string; displayName: string | null };
};
/** Target individual attendance contract; a collective legacy facade is not an implementation. */
export interface AcademicRoutineFacade {
  listEvaluations(context: TokenData): Promise<EvaluationReference[]>;
  listGrades(context: TokenData): Promise<GradeReference[]>;
  listAttendance(context: TokenData): Promise<AttendanceRecord[]>;
  transferTeacher(
    context: TokenData,
    input: { lessonId: string; teacherId: string }
  ): Promise<void>;
}
export type { default as LegacyEvaluationFacade } from '../facade/interface/evaluation.interface';
export type { default as LegacyNoteFacade } from '../facade/interface/note.interface';

/** Narrow coordination surface implemented before the remaining routine operations. */
export type EvaluationTeacherTransferFacade = Pick<
  AcademicRoutineFacade,
  'transferTeacher'
>;
