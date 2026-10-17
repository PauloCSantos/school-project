export interface IFindLessonOutput {
  meetings?: import('../../domain/entity/lesson.entity').LessonMeeting[];
  id: string;
  name: string;
  duration: number;
  teacher: string;
  studentsList: string[];
  subject: string;
  days: string[];
  times: string[];
  semester: number;
  state: string;
}
