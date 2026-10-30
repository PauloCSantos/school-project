import type UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type LessonGateway from '../../gateway/lesson.gateway';
import type {
  CreateLessonInputDto,
  CreateLessonOutputDto,
} from '../../dto/lesson-usecase.dto';
import { LessonCommands } from './lesson.commands';

/** Legacy transport adapter; mutation rules are shared with the canonical API. */
export default class CreateLesson
  implements UseCaseInterface<CreateLessonInputDto, CreateLessonOutputDto>
{
  private readonly commands: LessonCommands;
  constructor(repository: LessonGateway, policies: PoliciesServiceInterface) {
    this.commands = new LessonCommands(repository, policies);
  }
  async execute(
    input: CreateLessonInputDto,
    token: TokenData
  ): Promise<CreateLessonOutputDto> {
    const { days, duration, name, semester, studentsList, subject, teacher, times } =
      input;
    const result = await this.commands.create(token, {
      days,
      duration,
      name,
      semester,
      studentsList,
      subject,
      teacher,
      times,
    });
    return { id: result.id };
  }
}
