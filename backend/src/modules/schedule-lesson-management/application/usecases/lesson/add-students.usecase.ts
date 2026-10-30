import type UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type LessonGateway from '../../gateway/lesson.gateway';
import type {
  AddStudentsInputDto,
  AddStudentsOutputDto,
} from '../../dto/lesson-usecase.dto';
import { LessonCommands } from './lesson.commands';

/** Legacy transport adapter; mutation rules are shared with the canonical API. */
export default class AddStudents
  implements UseCaseInterface<AddStudentsInputDto, AddStudentsOutputDto>
{
  private readonly commands: LessonCommands;
  constructor(repository: LessonGateway, policies: PoliciesServiceInterface) {
    this.commands = new LessonCommands(repository, policies);
  }
  async execute(
    input: AddStudentsInputDto,
    token: TokenData
  ): Promise<AddStudentsOutputDto> {
    return this.commands.participants(token, input.id, input.newStudentsList, false, {
      idempotent: false,
    });
  }
}
