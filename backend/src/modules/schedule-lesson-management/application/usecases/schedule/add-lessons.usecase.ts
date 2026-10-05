import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import { AddLessonsInputDto, AddLessonsOutputDto } from '../../dto/schedule-usecase.dto';
import ScheduleGateway from '@/modules/schedule-lesson-management/application/gateway/schedule.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { ScheduleNotFoundError } from '../../errors/schedule-not-found.error';

/**
 * Use case responsible for adding lessons to a schedule.
 */
export default class AddLessons
  implements UseCaseInterface<AddLessonsInputDto, AddLessonsOutputDto>
{
  private _scheduleRepository: ScheduleGateway;

  constructor(
    scheduleRepository: ScheduleGateway,
    private readonly policiesService: PoliciesServiceInterface
  ) {
    this._scheduleRepository = scheduleRepository;
  }
  /**
   * Adds lessons to the specified schedule.
   */
  async execute(
    { id, newLessonsList }: AddLessonsInputDto,
    token: TokenData
  ): Promise<AddLessonsOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.SCHEDULE,
      FunctionCalledEnum.ADD,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.SCHEDULE,
      FunctionCalledEnum.ADD,
      { id, newLessonsList },
      token
    );

    const schedule = await this._scheduleRepository.find(token.masterId, id);
    if (!schedule) throw new ScheduleNotFoundError(id);

    newLessonsList.forEach(lessonId => {
      schedule.addLesson(lessonId);
    });
    const result = await this._scheduleRepository.addLessons(
      token.masterId,
      id,
      schedule
    );

    return { message: result };
  }
}
