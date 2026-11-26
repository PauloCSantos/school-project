import { TokenData } from '@/modules/@shared/type/sharedTypes';

export type Weekday =
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday'
  | 'sunday';
export type LessonMeeting = { id: string; weekday: Weekday; startTime: string };
export type LessonContext = {
  id: string;
  version: number;
  state: string;
  teacherId: string;
  studentIds: string[];
  meetings: LessonMeeting[];
};
/** Complete authorized read set, not an implicit first page. Implemented by the owning B1. */
export interface AcademicStructureFacade {
  getLesson(context: TokenData, id: string): Promise<LessonContext>;
  listLessons(context: TokenData): Promise<LessonContext[]>;
  changeTeacher(
    context: TokenData,
    input: { lessonId: string; teacherId: string; version: number }
  ): Promise<LessonContext>;
}
export type { default as LegacyLessonFacade } from '../facade/interface/lesson.interface';
export type { default as LegacyScheduleFacade } from '../facade/interface/schedule.interface';

export type { Envelope as LessonEnvelope } from '../usecases/lesson/canonical.service';
export type {
  UpdateLessonInputDto,
  UpdateLessonOutputDto,
} from '../dto/lesson-usecase.dto';
export interface LessonMutationFacade extends AcademicStructureFacade {
  patchLesson(
    context: TokenData,
    id: string,
    raw: unknown,
    match: unknown,
    renewMeetings?: boolean
  ): Promise<import('../usecases/lesson/canonical.service').Envelope>;
  updateLegacyLesson(
    context: TokenData,
    input: import('../dto/lesson-usecase.dto').UpdateLessonInputDto
  ): Promise<import('../dto/lesson-usecase.dto').UpdateLessonOutputDto>;
}

export type OfferingLessonReference = LessonContext & {
  name: string;
  subjectId: string;
  durationMinutes: number;
};

/** Current lesson facts for the coordinator; a lesson can serve multiple realizations. */
export interface OfferingLessonFacade {
  getOfferingLesson(
    context: TokenData,
    lessonId: string
  ): Promise<OfferingLessonReference>;
  listOfferingLessons(context: TokenData): Promise<OfferingLessonReference[]>;
  initializeOfferingMeetings(
    context: TokenData,
    lessonId: string,
    version: number,
    meetings: ReadonlyArray<Omit<LessonMeeting, 'id'>>
  ): Promise<OfferingLessonReference>;
}

/** Internal lesson facts and enrollment used after the coordinator authorizes the journey. */
export interface AcademicEnrollmentLessons {
  listEnrollmentLessons(
    context: TokenData
  ): Promise<(OfferingLessonReference & { semester: 1 | 2 })[]>;
  enroll(context: TokenData, lessonId: string, studentId: string): Promise<void>;
  withdraw(context: TokenData, lessonId: string, studentId: string): Promise<void>;
}

export type { CanonicalLessonService } from '../usecases/lesson/canonical.service';
export type AcademicSchedulingLessons = Pick<
  import('../usecases/lesson/canonical.service').CanonicalLessonService,
  | 'get'
  | 'authorize'
  | 'input'
  | 'meeting'
  | 'addMeeting'
  | 'addScheduleMeeting'
  | 'removeMeeting'
  | 'student'
>;
export { MEETING_WEEKDAYS } from '../../domain/entity/lesson.entity';
export {
  academicInterval,
  academicIntervalsOverlap,
  type AcademicInterval,
  type CivilDateRange,
} from '../../domain/value-object/academic-interval.value-object';
export {
  academicMeetingOptions,
  fitsAcademicShifts,
  hasAcademicOccupation,
  weeklyIntervalsOverlap,
  type DatedOccupation,
} from '../services/academic-meeting-options.service';
