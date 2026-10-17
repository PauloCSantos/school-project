import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import Lesson from '@/modules/schedule-lesson-management/domain/entity/lesson.entity';
import {
  CreateLessonInputDto,
  CreateLessonOutputDto,
} from '../../dto/lesson-usecase.dto';
import LessonGateway from '@/modules/schedule-lesson-management/application/gateway/lesson.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';

/**
 * Use case responsible for creating a new lesson.
 *
 * Validates duplication and persists the lesson entity.
 */
export default class CreateLesson
  implements UseCaseInterface<CreateLessonInputDto, CreateLessonOutputDto>
{
  /** Repository for lesson persistence and retrieval */
  private readonly _lessonRepository: LessonGateway;

  /**
   * Constructs a new instance of the CreateLesson use case.
   *
   * @param lessonRepository - Gateway used for lesson operations
   */
  constructor(
    lessonRepository: LessonGateway,
    private readonly policiesService: PoliciesServiceInterface
  ) {
    this._lessonRepository = lessonRepository;
  }

  /**
   * Executes the creation of a lesson.
   *
   * @param input - Lesson data to be created
   * @returns Output DTO containing the lesson ID
   * @throws Error if a lesson with the same ID already exists
   */
  async execute(
    input: CreateLessonInputDto,
    token: TokenData
  ): ReturnType<CreateLesson['executeInUnit']> {
    const work = () => this.executeInUnit(input, token);
    return this._lessonRepository.write ? this._lessonRepository.write!(work) : work();
  }
  async executeInUnit(
    {
      days,
      duration,
      name,
      semester,
      studentsList,
      subject,
      teacher,
      times,
    }: CreateLessonInputDto,
    token: TokenData
  ): Promise<CreateLessonOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.LESSON,
      FunctionCalledEnum.CREATE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.LESSON,
      FunctionCalledEnum.CREATE,
      { days, duration, name, semester, studentsList, subject, teacher, times },
      token
    );

    const lesson = new Lesson({
      days,
      duration,
      name,
      semester,
      studentsList,
      subject,
      teacher,
      times,
    });

    const result = await this._lessonRepository.create(token.masterId, lesson);

    return { id: result };
  }
}
