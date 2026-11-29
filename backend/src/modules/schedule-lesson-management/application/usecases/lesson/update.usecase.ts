import type UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type LessonGateway from '../../gateway/lesson.gateway';
import type {
  UpdateLessonInputDto,
  UpdateLessonOutputDto,
} from '../../dto/lesson-usecase.dto';
import { LessonCommands } from './lesson.commands';
import { LessonOutputMapper } from './lesson.mapper';

/** Legacy transport adapter; mutation rules are shared with the canonical API. */
export default class UpdateLesson
  implements UseCaseInterface<UpdateLessonInputDto, UpdateLessonOutputDto>
{
  private readonly commands: LessonCommands;
  constructor(repository: LessonGateway, policies: PoliciesServiceInterface) {
    this.commands = new LessonCommands(repository, policies);
  }
  async execute(
    input: UpdateLessonInputDto,
    token: TokenData
  ): Promise<UpdateLessonOutputDto> {
    const { id, name, duration, semester, subject, teacher } = input;
    return LessonOutputMapper.toObjUsecase(
      await this.commands.patch(
        token,
        { id, name, duration, semester, subject, teacher },
        { confirmPending: true }
      )
    );
  }
}
