import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  FindAllScheduleInputDto,
  FindAllScheduleOutputDto,
} from '../../dto/schedule-usecase.dto';
import ScheduleGateway from '@/modules/schedule-lesson-management/application/gateway/schedule.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { ScheduleOutputMapper as ScheduleMapper } from './schedule.mapper';

/**
 * Use case responsible for retrieving a schedule by ID.
 */
export default class FindAllSchedule
  implements UseCaseInterface<FindAllScheduleInputDto, FindAllScheduleOutputDto>
{
  private _scheduleRepository: ScheduleGateway;

  constructor(
    scheduleRepository: ScheduleGateway,
    private readonly policiesService: PoliciesServiceInterface
  ) {
    this._scheduleRepository = scheduleRepository;
  }
  /**
   * Fetches a schedule by its unique identifier.
   */
  async execute(
    { quantity, offset }: FindAllScheduleInputDto,
    token: TokenData
  ): Promise<FindAllScheduleOutputDto> {
    const read =
      this._scheduleRepository.read?.bind(this._scheduleRepository) ??
      (async <T>(work: () => Promise<T>) => work());
    return read(async () => {
      await this.policiesService.verifyPolicies(
        ModulesNameEnum.SCHEDULE,
        FunctionCalledEnum.FIND_ALL,
        token
      );
      await this.policiesService.authorizeResource?.(
        ModulesNameEnum.SCHEDULE,
        FunctionCalledEnum.FIND_ALL,
        { quantity, offset },
        token
      );

      const needsScope =
        !!this.policiesService.hasResourceAuthorization &&
        ['teacher', 'student'].includes(token.role);
      let results = await this._scheduleRepository.findAll(
        token.masterId,
        needsScope ? Number.MAX_SAFE_INTEGER : quantity,
        needsScope ? 0 : offset
      );

      if (needsScope) {
        results = await this.policiesService.scopeResources!(
          ModulesNameEnum.SCHEDULE,
          results,
          token
        );
        results = results.slice(offset ?? 0, (offset ?? 0) + (quantity ?? 10));
      }
      return this.policiesService.scopeOutput
        ? this.policiesService.scopeOutput(
            ModulesNameEnum.SCHEDULE,
            ScheduleMapper.toObjList(results),
            token
          )
        : ScheduleMapper.toObjList(results);
    });
  }
}
