import Schedule from '../../../domain/entity/schedule.entity';
import type { IFindScheduleOutput } from '../../dto/base-schedule.dto';
export class ScheduleOutputMapper {
  static toObj(schedule: Schedule): IFindScheduleOutput {
    return {
      id: schedule.id.value,
      student: schedule.student,
      curriculum: schedule.curriculum,
      lessonsList: [...schedule.lessonsList],
    };
  }
  static toObjList(schedules: Schedule[]): IFindScheduleOutput[] {
    return schedules.map(schedule => this.toObj(schedule));
  }
}
