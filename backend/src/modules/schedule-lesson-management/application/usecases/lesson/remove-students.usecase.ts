import type UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type LessonGateway from '../../gateway/lesson.gateway';
import type {
  RemoveStudentsInputDto,
  RemoveStudentsOutputDto,
} from '../../dto/lesson-usecase.dto';
import { LessonCommands } from './lesson.commands';

/** Legacy transport adapter; mutation rules are shared with the canonical API. */
export default class RemoveStudents
  implements UseCaseInterface<RemoveStudentsInputDto, RemoveStudentsOutputDto>
{
  private readonly commands: LessonCommands;
  constructor(repository: LessonGateway, policies: PoliciesServiceInterface) {
    this.commands = new LessonCommands(repository, policies);
  }
  async execute(
    input: RemoveStudentsInputDto,
    token: TokenData
  ): Promise<RemoveStudentsOutputDto> {
    return this.commands.participants(token, input.id, input.studentsListToRemove, true, {
      idempotent: false,
    });
  }
}
