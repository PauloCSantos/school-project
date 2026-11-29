import type { OfferingLessonReference } from '@/modules/schedule-lesson-management/application/public';
import type {
  AcademicOffering,
  AcademicShift,
} from '@/modules/subject-curriculum-management/application/public';

type Dates = { startsOn: string; endsOn: string };
export type CatalogOccupation = {
  lesson: OfferingLessonReference;
  dates: Dates | null;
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

export type LegacyGrade = Readonly<{
  student: string;
  lessonsList: readonly string[];
  state: string;
}>;

export function legacyGradeStudents(grades: readonly LegacyGrade[]) {
  const studentsByLesson = new Map<string, Set<string>>();
  for (const grade of grades) {
    if (grade.state !== 'active') continue;
    for (const lessonId of grade.lessonsList) {
      const students = studentsByLesson.get(lessonId) ?? new Set<string>();
      students.add(grade.student);
      studentsByLesson.set(lessonId, students);
    }
  }
  return studentsByLesson;
}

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
    occupations: readonly CatalogOccupation[]
  ): boolean {
    return (
      lesson.state === 'active' &&
      shifts.every(shift => this.withinShift(lesson, shift)) &&
      !occupations.some(
        row =>
          row.lesson.id !== lesson.id &&
          ((row.teacher && row.lesson.teacherId === lesson.teacherId) ||
            row.studentIds.includes(studentId)) &&
          this.conflicts(lesson, dates, row.lesson, row.dates ?? dates)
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
