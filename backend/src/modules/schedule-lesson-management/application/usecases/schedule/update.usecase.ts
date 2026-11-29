import type UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type ScheduleGateway from '../../gateway/schedule.gateway';
import type {
  UpdateScheduleInputDto,
  UpdateScheduleOutputDto,
} from '../../dto/schedule-usecase.dto';
import { ScheduleCommands } from './schedule.commands';

/** Compatibility transport adapter using the same mutation rules as the canonical API. */
export default class UpdateSchedule
  implements UseCaseInterface<UpdateScheduleInputDto, UpdateScheduleOutputDto>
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
    input: UpdateScheduleInputDto,
    token: TokenData
  ): Promise<UpdateScheduleOutputDto> {
    const schedule = await this.commands.patch(token, input.id, input.curriculum, {
      confirmPending: true,
    });
    return { id: schedule.id.value, curriculum: schedule.curriculum };
  }
}
