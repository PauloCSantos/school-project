import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  FindAllLessonInputDto,
  FindAllLessonOutputDto,
} from '../../dto/lesson-usecase.dto';
import LessonGateway from '@/modules/schedule-lesson-management/application/gateway/lesson.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { LessonMapper } from '@/modules/schedule-lesson-management/infrastructure/mapper/lesson-usecase.mapper';

/**
 * Use case responsible for retrieving all lessons with pagination.
 */
export default class FindAllLesson
  implements UseCaseInterface<FindAllLessonInputDto, FindAllLessonOutputDto>
{
  private _lessonRepository: LessonGateway;

  constructor(
    lessonRepository: LessonGateway,
    private readonly policiesService: PoliciesServiceInterface
  ) {
    this._lessonRepository = lessonRepository;
  }

  /**
   * Fetches all lessons using offset and quantity.
   */
  async execute(
    input: FindAllLessonInputDto,
    token: TokenData
  ): ReturnType<FindAllLesson['executeInUnit']> {
    const work = () => this.executeInUnit(input, token);
    return this._lessonRepository.read ? this._lessonRepository.read!(work) : work();
  }
  async executeInUnit(
    { offset, quantity }: FindAllLessonInputDto,
    token: TokenData
  ): Promise<FindAllLessonOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.LESSON,
      FunctionCalledEnum.FIND_ALL,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.LESSON,
      FunctionCalledEnum.FIND_ALL,
      { offset, quantity },
      token
    );
    const needsScope =
      !!this.policiesService.hasResourceAuthorization &&
      ['teacher', 'student'].includes(token.role);
    let results = await this._lessonRepository.findAll(
      token.masterId,
      needsScope ? Number.MAX_SAFE_INTEGER : quantity,
      needsScope ? 0 : offset
    );

    if (needsScope) {
      results = await this.policiesService.scopeResources!(
        ModulesNameEnum.LESSON,
        results,
        token
      );
      results = results.slice(offset ?? 0, (offset ?? 0) + (quantity ?? 10));
    }
    return this.policiesService.scopeOutput
      ? this.policiesService.scopeOutput(
          ModulesNameEnum.LESSON,
          LessonMapper.toObjList(results),
          token
        )
      : LessonMapper.toObjList(results);
  }
}
