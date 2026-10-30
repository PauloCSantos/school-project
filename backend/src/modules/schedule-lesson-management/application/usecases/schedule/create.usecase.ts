import type UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type ScheduleGateway from '../../gateway/schedule.gateway';
import type {
  CreateScheduleInputDto,
  CreateScheduleOutputDto,
} from '../../dto/schedule-usecase.dto';
import { ScheduleCommands } from './schedule.commands';

/** Compatibility transport adapter using the same mutation rules as the canonical API. */
export default class CreateSchedule
  implements UseCaseInterface<CreateScheduleInputDto, CreateScheduleOutputDto>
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
    input: CreateScheduleInputDto,
    token: TokenData
  ): Promise<CreateScheduleOutputDto> {
    const { id } = await this.commands.create(token, {
      student: input.student,
      curriculum: input.curriculum,
      lessonsList: input.lessonsList,
    });
    return { id };
  }
}
