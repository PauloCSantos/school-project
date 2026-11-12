import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type {
  AcademicRoutineFacade,
  EvaluationReference,
  GradeReference,
  AttendanceRecord,
  EvaluationTeacherTransferFacade,
} from '../public';
import type {
  AcademicRoutineQueryFacade,
  AttendanceOccurrenceQuery,
} from '../academic-query.public';
import type { AcademicRecordsService } from './academic-records.service';
import type { Weekday } from '@/modules/schedule-lesson-management/application/public';

/** Routine exposes complete authorized DTO sets; persistence and entities stay private. */
export class AcademicRoutineService
  implements AcademicRoutineFacade, AcademicRoutineQueryFacade
{
  constructor(
    private readonly records: AcademicRecordsService,
    private readonly transfers: EvaluationTeacherTransferFacade
  ) {}
  countAttendanceOccurrences(
    context: TokenData,
    input: AttendanceOccurrenceQuery
  ): Promise<number> {
    return this.records.countAttendanceOccurrences(context, input);
  }
  async listEvaluations(context: TokenData): Promise<EvaluationReference[]> {
    return (await this.records.all('evaluation', context)).map(row => ({
      id: row.id,
      version: row.version,
      state: row.state,
      lessonId: row.lessonId!,
      teacherId: row.teacherId!,
      type: row.type!,
      maxScore: row.maxScore!,
    }));
  }
  async listGrades(context: TokenData): Promise<GradeReference[]> {
    return (await this.records.all('note', context)).map(row => ({
      id: row.id,
      version: row.version,
      state: row.state,
      evaluationId: row.evaluationId!,
      studentId: row.studentId!,
      score: row.score!,
    }));
  }
  async listAttendance(context: TokenData): Promise<AttendanceRecord[]> {
    return (await this.records.all('attendance', context)).map(row => ({
      id: row.id,
      version: row.version,
      state: row.state,
      lessonId: row.lessonId!,
      studentId: row.studentId!,
      student: row.student!,
      occurredOn: row.occurredOn!,
      weekday: row.weekday! as Weekday,
      startTime: row.startTime!,
      present: row.present!,
    }));
  }
  transferTeacher(
    context: TokenData,
    input: { lessonId: string; teacherId: string }
  ): Promise<void> {
    return this.transfers.transferTeacher(context, input);
  }
}
