import { randomUUID } from 'crypto';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  FunctionCalledEnum as Action,
  ModulesNameEnum as Module,
} from '@/modules/@shared/enums/enums';
import type { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import Lesson, { LessonProps } from '../../../domain/entity/lesson.entity';
import type LessonGateway from '../../gateway/lesson.gateway';
import { LessonNotFoundError } from '../../errors/lesson-not-found.error';
import type { UpdateLessonInputDto } from '../../dto/lesson-usecase.dto';
import { AcessDeniedError } from '@/modules/@shared/domain/errors/access-denied.error';

type Guard = () => void;
type PatchCompatibility = {
  /** Historical legacy PATCH confirms pending lessons; canonical PATCH does not. */
  confirmPending?: boolean;
  renewMeetings?: boolean;
  beforeChange?: Guard;
};
type ParticipantCompatibility = {
  /** PUT/DELETE canonical associations are idempotent; legacy list commands are strict. */
  idempotent: boolean;
  beforeChange?: Guard;
};

/** One mutation implementation per lesson operation, shared by all transport adapters. */
export class LessonCommands {
  constructor(
    private readonly lessons: LessonGateway,
    private readonly policies: PoliciesServiceInterface,
    private readonly absent: (id: string) => never = id => {
      throw new LessonNotFoundError(id);
    }
  ) {}
  private write<T>(work: () => Promise<T>): Promise<T> {
    return this.lessons.write ? this.lessons.write(work) : work();
  }
  async authorize(
    context: TokenData,
    action: Action,
    input: Record<string, unknown>
  ): Promise<void> {
    await this.policies.verifyPolicies(Module.LESSON, action, context);
    const participants = input.studentsList;
    if (
      context.role !== 'master' &&
      context.role !== 'administrator' &&
      Array.isArray(participants) &&
      (action === Action.ADD ||
        action === Action.REMOVE ||
        (action === Action.CREATE && participants.length > 0))
    ) {
      throw new AcessDeniedError('Ação não permitida.');
    }
    await this.policies.authorizeResource?.(Module.LESSON, action, input, context);
  }
  private async find(context: TokenData, id: string): Promise<Lesson> {
    return (await this.lessons.find(context.masterId, id)) ?? this.absent(id);
  }
  create(
    context: TokenData,
    props: LessonProps
  ): Promise<{ lesson: Lesson; id: string }> {
    return this.write(async () => {
      await this.authorize(context, Action.CREATE, { ...props });
      const lesson = new Lesson(props);
      const id = await this.lessons.create(context.masterId, lesson);
      return { lesson, id };
    });
  }
  patch(
    context: TokenData,
    input: UpdateLessonInputDto,
    compatibility: PatchCompatibility = {}
  ): Promise<Lesson> {
    return this.write(async () => {
      await this.authorize(context, Action.UPDATE, { ...input });
      const lesson = await this.find(context, input.id);
      compatibility.beforeChange?.();
      const before = JSON.stringify([
        lesson.name,
        lesson.duration,
        lesson.teacher,
        lesson.subject,
        lesson.semester,
        lesson.state,
      ]);
      if (input.name !== undefined) lesson.name = input.name;
      if (input.duration !== undefined && input.duration !== lesson.duration) {
        lesson.duration = input.duration;
        if (compatibility.renewMeetings) {
          for (const meeting of lesson.meetings) {
            lesson.removeMeeting(meeting.id);
            lesson.addMeeting({ ...meeting, id: randomUUID() });
          }
        }
      }
      if (input.teacher !== undefined) lesson.teacher = input.teacher;
      if (input.subject !== undefined) lesson.subject = input.subject;
      if (input.semester !== undefined) lesson.semester = input.semester;
      if (compatibility.confirmPending && lesson.isPending) lesson.markVerified();
      const after = JSON.stringify([
        lesson.name,
        lesson.duration,
        lesson.teacher,
        lesson.subject,
        lesson.semester,
        lesson.state,
      ]);
      if (before === after) return lesson;
      return this.lessons.update(context.masterId, input.id, lesson);
    });
  }
  deactivate(
    context: TokenData,
    id: string,
    beforeChange?: Guard
  ): Promise<{ message: string }> {
    return this.write(async () => {
      // Deactivating a lesson is never the permission for removing a participant.
      await this.authorize(context, Action.DELETE, { id });
      const lesson = await this.find(context, id);
      beforeChange?.();
      if (!lesson.isActive) return { message: 'Operation completed successfully' };
      lesson.deactivate();
      return { message: await this.lessons.delete(context.masterId, lesson) };
    });
  }
  participants(
    context: TokenData,
    id: string,
    ids: string[],
    remove: boolean,
    compatibility: ParticipantCompatibility
  ): Promise<{ message: string }> {
    return this.write(async () => {
      await this.authorize(context, remove ? Action.REMOVE : Action.ADD, {
        id,
        studentsList: ids,
      });
      const lesson = await this.find(context, id);
      compatibility.beforeChange?.();
      let changed = false;
      for (const studentId of ids) {
        const exists = lesson.studentsList.includes(studentId);
        if (compatibility.idempotent && (remove ? !exists : exists)) continue;
        if (remove) lesson.removeStudent(studentId);
        else lesson.addStudent(studentId);
        changed = true;
      }
      if (compatibility.idempotent && !changed)
        return { message: 'Operation completed successfully' };
      const message = remove
        ? await this.lessons.removeStudents(context.masterId, id, lesson)
        : await this.lessons.addStudents(context.masterId, id, lesson);
      return { message };
    });
  }
}
