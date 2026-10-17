import { LessonTeacherCoordinator } from './teacher-coordinator';
import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  UpdateLessonInputDto,
  UpdateLessonOutputDto,
} from '../../dto/lesson-usecase.dto';
import LessonGateway from '@/modules/schedule-lesson-management/application/gateway/lesson.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { LessonNotFoundError } from '../../errors/lesson-not-found.error';
import { LessonMapper } from '@/modules/schedule-lesson-management/infrastructure/mapper/lesson-usecase.mapper';

/**
 * Use case responsible for updating an existing lesson.
 */
export default class UpdateLesson
  implements UseCaseInterface<UpdateLessonInputDto, UpdateLessonOutputDto>
{
  private _lessonRepository: LessonGateway;

  constructor(
    lessonRepository: LessonGateway,
    private readonly policiesService: PoliciesServiceInterface,
    private readonly coordinator?: LessonTeacherCoordinator
  ) {
    this._lessonRepository = lessonRepository;
  }

  /**
   * Updates lesson fields and persists changes.
   */
  async execute(
    input: UpdateLessonInputDto,
    token: TokenData
  ): ReturnType<UpdateLesson['executeInUnit']> {
    const work = () => this.executeInUnit(input, token);
    return this._lessonRepository.write ? this._lessonRepository.write!(work) : work();
  }
  async executeInUnit(
    { id, duration, name, semester, subject, teacher }: UpdateLessonInputDto,
    token: TokenData
  ): Promise<UpdateLessonOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.LESSON,
      FunctionCalledEnum.UPDATE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.LESSON,
      FunctionCalledEnum.UPDATE,
      { id, duration, name, semester, subject, teacher },
      token
    );

    const lesson = await this._lessonRepository.find(token.masterId, id);
    if (!lesson) throw new LessonNotFoundError(id);

    const previous = LessonMapper.toInstance(LessonMapper.toObjRepository(lesson));
    duration !== undefined && (lesson.duration = duration);
    name !== undefined && (lesson.name = name);
    semester !== undefined && (lesson.semester = semester);
    subject !== undefined && (lesson.subject = subject);
    teacher !== undefined && (lesson.teacher = teacher);

    if (lesson.isPending) {
      lesson.markVerified();
    }

    if (
      previous &&
      lesson.name === previous.name &&
      lesson.duration === previous.duration &&
      lesson.teacher === previous.teacher &&
      lesson.subject === previous.subject &&
      lesson.semester === previous.semester &&
      lesson.state === previous.state
    )
      return LessonMapper.toObjUsecase(lesson);
    if (previous) await this.coordinator?.transfer(token.masterId, previous, lesson);
    const result = await this._lessonRepository.update(
      token.masterId,
      lesson.id.value,
      lesson
    );

    return LessonMapper.toObjUsecase(result);
  }
}
