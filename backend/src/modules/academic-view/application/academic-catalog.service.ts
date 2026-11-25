import type { OfferingLessonReference } from '@/modules/schedule-lesson-management/application/public';
import type {
  AcademicOffering,
  AcademicShift,
} from '@/modules/subject-curriculum-management/application/public';

type Dates = { startsOn: string; endsOn: string };
type Occupation = {
  lesson: OfferingLessonReference;
  dates: Dates;
  teacher: boolean;
  studentIds: readonly string[];
};
type Conflicts = (
  first: OfferingLessonReference,
  firstDates: Dates,
  second: OfferingLessonReference,
  secondDates: Dates
) => boolean;
type WithinShift = (lesson: OfferingLessonReference, shift: AcademicShift) => boolean;

export class AcademicCatalogService {
  constructor(
    private readonly conflicts: Conflicts,
    private readonly withinShift: WithinShift
  ) {}

  accepts(
    lesson: OfferingLessonReference,
    dates: Dates,
    studentId: string,
    shifts: readonly AcademicShift[],
    occupations: readonly Occupation[]
  ): boolean {
    return (
      lesson.state === 'active' &&
      shifts.every(shift => this.withinShift(lesson, shift)) &&
      !occupations.some(
        row =>
          row.lesson.id !== lesson.id &&
          ((row.teacher && row.lesson.teacherId === lesson.teacherId) ||
            row.studentIds.includes(studentId)) &&
          this.conflicts(lesson, dates, row.lesson, row.dates)
      )
    );
  }

  project(offering: AcademicOffering, lesson: OfferingLessonReference) {
    const subject = offering.subjects.find(row => row.subjectId === lesson.subjectId);
    if (!subject) return undefined;
    return {
      offeringId: offering.id,
      lessonId: lesson.id,
      lessonName: lesson.name,
      subjectId: subject.subjectId,
      subjectName: subject.subjectName,
      gradeCeiling: subject.gradeCeiling,
      lessonVersion: lesson.version,
    };
  }
}
