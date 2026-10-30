import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type LessonGateway from '../../gateway/lesson.gateway';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';

export interface LessonEnrollment {
  enroll(context: TokenData, lessonId: string, studentId: string): Promise<void>;
}
/** Structure's internal participant command, called only after grade authority and final eligibility validation. */
export class StructureLessonEnrollment implements LessonEnrollment {
  constructor(
    private readonly lessons: LessonGateway,
    private readonly unitOfWork: UnitOfWork
  ) {}
  enroll(context: TokenData, lessonId: string, studentId: string): Promise<void> {
    return this.unitOfWork.write(async () => {
      const lesson = await this.lessons.find(context.masterId, lessonId);
      if (!lesson) throw new Error('Validated lesson disappeared in the shared write');
      if (lesson.studentsList.includes(studentId)) return;
      lesson.addStudent(studentId);
      await this.lessons.update(context.masterId, lessonId, lesson);
    });
  }
}
