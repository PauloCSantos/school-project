import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type {
  LessonMutationFacade,
  LessonEnvelope,
  UpdateLessonInputDto,
  UpdateLessonOutputDto,
} from '@/modules/schedule-lesson-management/application/public';
import type { CanonicalLessonService } from '@/modules/schedule-lesson-management/application/public';
import type { EvaluationTeacherTransferFacade } from '@/modules/evaluation-note-attendance-management/application/public';

/** Neutral application boundary: structure and routine publish through one unit of work. */
export class TeacherTransferCoordinator {
  constructor(
    private readonly structure: LessonMutationFacade & {
      replaceSchedule: CanonicalLessonService['replaceSchedule'];
    },
    private readonly routine: EvaluationTeacherTransferFacade,
    private readonly unitOfWork: UnitOfWork
  ) {}
  patch(
    context: TokenData,
    id: string,
    raw: unknown,
    match: unknown,
    renewMeetings?: boolean
  ): Promise<LessonEnvelope> {
    return this.unitOfWork.write(async () => {
      const before = await this.structure.getLesson(context, id);
      const result = await this.structure.patchLesson(
        context,
        id,
        raw,
        match,
        renewMeetings
      );
      if (before.teacherId !== result.data.teacherId)
        await this.routine.transferTeacher(context, {
          lessonId: id,
          teacherId: result.data.teacherId,
        });
      return result;
    });
  }
  replaceSchedule: CanonicalLessonService['replaceSchedule'] = (
    context,
    id,
    teacherId,
    duration,
    meetings,
    match
  ) =>
    this.unitOfWork.write(async () => {
      const before = await this.structure.getLesson(context, id);
      const result = await this.structure.replaceSchedule(
        context,
        id,
        teacherId,
        duration,
        meetings,
        match
      );
      if (before.teacherId !== teacherId)
        await this.routine.transferTeacher(context, { lessonId: id, teacherId });
      return result;
    });

  execute(
    input: UpdateLessonInputDto,
    context: TokenData
  ): Promise<UpdateLessonOutputDto> {
    return this.unitOfWork.write(async () => {
      const before = await this.structure.getLesson(context, input.id);
      const result = await this.structure.updateLegacyLesson(context, input);
      const after = await this.structure.getLesson(context, input.id);
      if (before.teacherId !== after.teacherId)
        await this.routine.transferTeacher(context, {
          lessonId: input.id,
          teacherId: after.teacherId,
        });
      return result;
    });
  }
}
