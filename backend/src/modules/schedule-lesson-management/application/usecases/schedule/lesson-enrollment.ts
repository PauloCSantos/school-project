import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type LessonGateway from '../../gateway/lesson.gateway';
import type { AcademicEnrollmentLessons } from '../../public';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';

export interface LessonEnrollment {
  enroll(context: TokenData, lessonId: string, studentId: string): Promise<void>;
}
/** Structure's internal participant command, called only after grade authority and final eligibility validation. */
export class StructureLessonEnrollment
  implements LessonEnrollment, AcademicEnrollmentLessons
{
  constructor(
    private readonly lessons: LessonGateway,
    private readonly unitOfWork: UnitOfWork
  ) {}
  listEnrollmentLessons(context: TokenData) {
    return this.unitOfWork.read(async () => {
      const lessons = await this.lessons.findAll(
        context.masterId,
        Number.MAX_SAFE_INTEGER,
        0
      );
      return lessons.map(lesson => ({
        id: lesson.id.value,
        version: this.lessons.version?.(context.masterId, lesson.id.value) ?? 0,
        state: lesson.state,
        teacherId: lesson.teacher,
        studentIds: [...lesson.studentsList],
        meetings: lesson.meetings,
        name: lesson.name,
        subjectId: lesson.subject,
        durationMinutes: lesson.duration,
        semester: lesson.semester,
      }));
    });
  }

  enroll(context: TokenData, lessonId: string, studentId: string): Promise<void> {
    return this.unitOfWork.write(async () => {
      const lesson = await this.lessons.find(context.masterId, lessonId);
      if (!lesson) throw new Error('Validated lesson disappeared in the shared write');
      if (lesson.studentsList.includes(studentId)) return;
      lesson.addStudent(studentId);
      await this.lessons.update(context.masterId, lessonId, lesson);
    });
  }

  withdraw(context: TokenData, lessonId: string, studentId: string): Promise<void> {
    return this.unitOfWork.write(async () => {
      const lesson = await this.lessons.find(context.masterId, lessonId);
      if (!lesson) throw new Error('Validated lesson disappeared in the shared write');
      if (!lesson.studentsList.includes(studentId)) return;
      lesson.removeStudent(studentId);
      await this.lessons.update(context.masterId, lessonId, lesson);
    });
  }
}
