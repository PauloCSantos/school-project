import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicPolicyFacade } from '@/modules/evaluation-note-attendance-management/application/public';
import type { AcademicCurriculumActivationFacade } from '@/modules/subject-curriculum-management/application/public';

export class CurriculumActivationCoordinator {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly curricula: AcademicCurriculumActivationFacade,
    private readonly policies: AcademicPolicyFacade
  ) {}

  configure(
    context: TokenData,
    curriculumId: string,
    input: unknown,
    match: unknown,
    key: unknown
  ) {
    return this.unitOfWork.write(() =>
      this.curricula.configure(
        context,
        curriculumId,
        input,
        match,
        key,
        async active => (await this.policies.current(active)).id
      )
    );
  }

  async prepareOffering(context: TokenData, curriculumId: string, ordinal: number) {
    return this.unitOfWork.write(() =>
      this.curricula.bindForOffering(
        context,
        curriculumId,
        ordinal,
        async active => (await this.policies.current(active)).id
      )
    );
  }
}
