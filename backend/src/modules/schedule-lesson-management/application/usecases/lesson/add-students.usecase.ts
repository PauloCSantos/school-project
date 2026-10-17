import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import { AddStudentsInputDto, AddStudentsOutputDto } from '../../dto/lesson-usecase.dto';
import LessonGateway from '@/modules/schedule-lesson-management/application/gateway/lesson.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { LessonNotFoundError } from '../../errors/lesson-not-found.error';

/**
 * Use case responsible for adding students to a lesson.
 */
export default class AddStudents
  implements UseCaseInterface<AddStudentsInputDto, AddStudentsOutputDto>
{
  private _lessonRepository: LessonGateway;

  constructor(
    lessonRepository: LessonGateway,
    private readonly policiesService: PoliciesServiceInterface
  ) {
    this._lessonRepository = lessonRepository;
  }

  /**
   * Adds a list of students to the specified lesson.
   */
  async execute(
    input: AddStudentsInputDto,
    token: TokenData
  ): ReturnType<AddStudents['executeInUnit']> {
    const work = () => this.executeInUnit(input, token);
    return this._lessonRepository.write ? this._lessonRepository.write!(work) : work();
  }
  async executeInUnit(
    { id, newStudentsList }: AddStudentsInputDto,
    token: TokenData
  ): Promise<AddStudentsOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.LESSON,
      FunctionCalledEnum.ADD,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.LESSON,
      FunctionCalledEnum.ADD,
      { id, newStudentsList },
      token
    );

    const lesson = await this._lessonRepository.find(token.masterId, id);
    if (!lesson) throw new LessonNotFoundError(id);

    newStudentsList.forEach(studentId => {
      lesson.addStudent(studentId);
    });
    const result = await this._lessonRepository.addStudents(token.masterId, id, lesson);

    return { message: result };
  }
}
