import type UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type ScheduleGateway from '../../gateway/schedule.gateway';
import type {
  DeleteScheduleInputDto,
  DeleteScheduleOutputDto,
} from '../../dto/schedule-usecase.dto';
import { ScheduleCommands } from './schedule.commands';

/** Compatibility transport adapter using the same mutation rules as the canonical API. */
export default class DeleteSchedule
  implements UseCaseInterface<DeleteScheduleInputDto, DeleteScheduleOutputDto>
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
    input: DeleteScheduleInputDto,
    token: TokenData
  ): Promise<DeleteScheduleOutputDto> {
    return this.commands.deactivate(token, input.id);
  }
}
