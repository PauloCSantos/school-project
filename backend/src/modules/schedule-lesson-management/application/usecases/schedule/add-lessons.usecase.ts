import type UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type ScheduleGateway from '../../gateway/schedule.gateway';
import type {
  AddLessonsInputDto,
  AddLessonsOutputDto,
} from '../../dto/schedule-usecase.dto';
import { ScheduleCommands } from './schedule.commands';

/** Compatibility transport adapter using the same mutation rules as the canonical API. */
export default class AddLessons
  implements UseCaseInterface<AddLessonsInputDto, AddLessonsOutputDto>
{
  private readonly commands: ScheduleCommands;
  constructor(
    repository: ScheduleGateway,
    policies: PoliciesServiceInterface,
    commands?: ScheduleCommands
  ) {
    this.commands = commands ?? new ScheduleCommands(repository, policies);
  }
  async execute(
    input: AddLessonsInputDto,
    token: TokenData
  ): Promise<AddLessonsOutputDto> {
    return this.commands.lessons(token, input.id, input.newLessonsList, false);
  }
}
