import Lesson from '../../../domain/entity/lesson.entity';
import { IFindLessonOutput } from '../../dto/base-lesson.dto';

export class LessonOutputMapper {
  static toObj(lesson: Lesson): IFindLessonOutput {
    return {
      id: lesson.id.value,
      name: lesson.name,
      duration: lesson.duration,
      teacher: lesson.teacher,
      studentsList: lesson.studentsList,
      subject: lesson.subject,
      days: lesson.days,
      times: lesson.times,
      semester: lesson.semester,
    };
  }
  static toObjList(lessons: Lesson[]): IFindLessonOutput[] {
    return lessons.map(lesson => this.toObj(lesson));
  }
  static toObjUsecase = LessonOutputMapper.toObj;
}
