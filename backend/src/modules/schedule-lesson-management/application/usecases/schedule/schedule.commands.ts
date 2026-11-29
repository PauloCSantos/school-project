import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  FunctionCalledEnum as Action,
  ModulesNameEnum as Module,
} from '@/modules/@shared/enums/enums';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import Schedule, { ScheduleProps } from '../../../domain/entity/schedule.entity';
import type ScheduleGateway from '../../gateway/schedule.gateway';
import { ScheduleNotFoundError } from '../../errors/schedule-not-found.error';

type Options = {
  beforeChange?: () => void;
  confirmPending?: boolean;
  idempotent?: boolean;
};
/** Shared mutation rules for canonical and compatibility transports. */
export class ScheduleCommands {
  constructor(
    private readonly schedules: ScheduleGateway,
    private readonly policies: PoliciesServiceInterface,
    private readonly validate: (
      context: TokenData,
      schedule: Schedule
    ) => Promise<void> = async () => {},
    private readonly absent: (id: string) => never = id => {
      throw new ScheduleNotFoundError(id);
    },
    private readonly verifyUnmapped: (
      context: TokenData,
      ids: readonly string[]
    ) => void = () => {}
  ) {}
  private write<T>(work: () => Promise<T>): Promise<T> {
    return this.schedules.write ? this.schedules.write(work) : work();
  }
  async authorize(
    context: TokenData,
    action: Action,
    input: Record<string, unknown>
  ): Promise<void> {
    await this.policies.verifyPolicies(Module.SCHEDULE, action, context);
    await this.policies.authorizeResource?.(Module.SCHEDULE, action, input, context);
  }
  private async find(context: TokenData, id: string): Promise<Schedule> {
    return (await this.schedules.find(context.masterId, id)) ?? this.absent(id);
  }
  create(
    context: TokenData,
    props: ScheduleProps
  ): Promise<{ id: string; schedule: Schedule }> {
    return this.write(async () => {
      await this.authorize(context, Action.CREATE, { ...props });
      const schedule = new Schedule(props);
      this.verifyUnmapped(context, schedule.lessonsList);
      await this.validate(context, schedule);
      const id = await this.schedules.create(context.masterId, schedule);
      return { id, schedule };
    });
  }
  patch(
    context: TokenData,
    id: string,
    curriculum?: string,
    options: Options = {}
  ): Promise<Schedule> {
    return this.write(async () => {
      await this.authorize(context, Action.UPDATE, { id, curriculum });
      const schedule = await this.find(context, id);
      options.beforeChange?.();
      const before = JSON.stringify([schedule.curriculum, schedule.state]);
      if (curriculum !== undefined) schedule.curriculum = curriculum;
      if (options.confirmPending && schedule.isPending) schedule.markVerified();
      this.verifyUnmapped(context, schedule.lessonsList);
      await this.validate(context, schedule);
      if (before !== JSON.stringify([schedule.curriculum, schedule.state]))
        await this.schedules.update(context.masterId, schedule);
      return schedule;
    });
  }
  deactivate(
    context: TokenData,
    id: string,
    options: Options = {}
  ): Promise<{ message: string }> {
    return this.write(async () => {
      await this.authorize(context, Action.DELETE, { id });
      const schedule = await this.find(context, id);
      options.beforeChange?.();
      this.verifyUnmapped(context, schedule.lessonsList);
      if (!schedule.isActive) return { message: 'Operation completed successfully' };
      schedule.deactivate();
      return { message: await this.schedules.delete(context.masterId, schedule) };
    });
  }
  lessons(
    context: TokenData,
    id: string,
    ids: string[],
    remove: boolean,
    options: Options = {}
  ): Promise<{ message: string }> {
    return this.write(async () => {
      await this.authorize(context, remove ? Action.REMOVE : Action.ADD, {
        id,
        // Canonical removal authorizes the grade only: historical or already absent targets remain removable.
        ...(remove
          ? options.idempotent
            ? {}
            : { lessonsListToRemove: ids }
          : { newLessonsList: ids }),
      });
      const schedule = await this.find(context, id);
      options.beforeChange?.();
      this.verifyUnmapped(context, [...schedule.lessonsList, ...ids]);
      let changed = false;
      for (const lessonId of ids) {
        const exists = schedule.lessonsList.includes(lessonId);
        if (options.idempotent && (remove ? !exists : exists)) continue;
        if (remove) schedule.removeLesson(lessonId);
        else schedule.addLesson(lessonId);
        changed = true;
      }
      if (!remove) await this.validate(context, schedule);
      if (!changed && options.idempotent)
        return { message: 'Operation completed successfully' };
      return {
        message: remove
          ? await this.schedules.removeLessons(context.masterId, id, schedule)
          : await this.schedules.addLessons(context.masterId, id, schedule),
      };
    });
  }
}
