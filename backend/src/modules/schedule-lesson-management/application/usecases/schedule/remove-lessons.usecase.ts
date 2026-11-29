import type UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type ScheduleGateway from '../../gateway/schedule.gateway';
import type {
  RemoveLessonsInputDto,
  RemoveLessonsOutputDto,
} from '../../dto/schedule-usecase.dto';
import { ScheduleCommands } from './schedule.commands';

/** Compatibility transport adapter using the same mutation rules as the canonical API. */
export default class RemoveLessons
  implements UseCaseInterface<RemoveLessonsInputDto, RemoveLessonsOutputDto>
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
    input: RemoveLessonsInputDto,
    token: TokenData
  ): Promise<RemoveLessonsOutputDto> {
    return this.commands.lessons(token, input.id, input.lessonsListToRemove, true);
  }
}
