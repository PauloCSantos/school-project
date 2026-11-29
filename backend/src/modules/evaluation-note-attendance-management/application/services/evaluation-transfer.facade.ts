import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicStructureFacade } from '@/modules/schedule-lesson-management/application/public';
import { ValidationError } from '@/modules/@shared/application/errors/validation.error';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import type { EvaluationTeacherTransferFacade } from '../public';
import type EvaluationGateway from '../gateway/evaluation.gateway';

/** Routine changes only its own evaluations, inside the coordinator's candidate. */
export class EvaluationTransferFacade implements EvaluationTeacherTransferFacade {
  constructor(
    private readonly evaluations: EvaluationGateway &
      Required<Pick<EvaluationGateway, 'findByLesson'>>,
    private readonly structure: AcademicStructureFacade,
    private readonly unitOfWork: UnitOfWork,
    private readonly policies: PoliciesServiceInterface
  ) {}
  transferTeacher(
    context: TokenData,
    input: { lessonId: string; teacherId: string }
  ): Promise<void> {
    return this.unitOfWork.write(async () => {
      await this.policies.verifyPolicies(
        ModulesNameEnum.LESSON,
        FunctionCalledEnum.UPDATE,
        context
      );
      const lesson = await this.structure.getLesson(context, input.lessonId);
      if (lesson.teacherId !== input.teacherId)
        throw new ValidationError('Professor não corresponde à aula.');
      const linked = await this.evaluations.findByLesson(
        context.masterId,
        input.lessonId
      );
      for (const evaluation of linked) {
        if (evaluation.teacher === input.teacherId) continue;
        evaluation.teacher = input.teacherId;
        await this.evaluations.update(context.masterId, evaluation);
      }
    });
  }
}
