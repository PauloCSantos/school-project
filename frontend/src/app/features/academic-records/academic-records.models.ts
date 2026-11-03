import { DisplayReference } from '../users';

export type Kind = 'evaluations' | 'grades' | 'attendance-occurrences';
type Resource = { id: string; version: number; state: 'active' | 'inactive' };
export type EvaluationWrite = {
  lessonId: string;
  teacherId: string;
  type: string;
  maxScore: number;
};
export type EvaluationPatch = Partial<EvaluationWrite>;
export type Evaluation = Resource & EvaluationWrite & { teacher: DisplayReference };
export type GradeWrite = { evaluationId: string; studentId: string; score: number };
export type GradePatch = { score: number; reason?: string };
export type Grade = Resource & GradeWrite & { student: DisplayReference };
export type AttendanceWrite = {
  lessonId: string;
  studentId: string;
  occurredOn: string;
  weekday: string;
  startTime: string;
  present: boolean;
};
export type AttendancePatch = Partial<
  Pick<AttendanceWrite, 'occurredOn' | 'weekday' | 'startTime' | 'present'>
>;
export type AttendanceOccurrence = Resource & AttendanceWrite & { student: DisplayReference };
export type Records = {
  evaluations: Evaluation;
  grades: Grade;
  'attendance-occurrences': AttendanceOccurrence;
};
export type Writes = {
  evaluations: EvaluationWrite;
  grades: GradeWrite;
  'attendance-occurrences': AttendanceWrite;
};
export type Patches = {
  evaluations: EvaluationPatch;
  grades: GradePatch;
  'attendance-occurrences': AttendancePatch;
};
export type AcademicRecord = Records[Kind];
export type Envelope<T> = { data: T; meta: { version: number } };
export const isEvaluation = (x: AcademicRecord): x is Evaluation => 'maxScore' in x;
export const isGrade = (x: AcademicRecord): x is Grade => 'score' in x;
export const isAttendance = (x: AcademicRecord): x is AttendanceOccurrence => 'present' in x;
