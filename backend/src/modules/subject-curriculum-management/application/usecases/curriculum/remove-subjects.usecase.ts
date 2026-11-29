import type { AcademicStateGateway } from '../../gateway/academic-state.gateway';
import { AcademicHistory } from '../../gateway/academic-history.gateway';
import SubjectGateway from '../../gateway/subject.gateway';
import { AcademicMutations } from '../../services/academic-mutations';
import {
  RemoveSubjectsInputDto,
  RemoveSubjectsOutputDto,
} from '../../dto/curriculum-usecase.dto';
import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import CurriculumGateway from '@/modules/subject-curriculum-management/application/gateway/curriculum.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { CurriculumNotFoundError } from '../../errors/curriculum-not-found.error';

export default class RemoveSubjects
  implements UseCaseInterface<RemoveSubjectsInputDto, RemoveSubjectsOutputDto>
{
  private _curriculumRepository: CurriculumGateway;

  constructor(
    curriculumRepository: CurriculumGateway,
    private readonly policiesService: PoliciesServiceInterface,
    private readonly subjects?: SubjectGateway,
    private readonly history?: AcademicHistory,
    private readonly version?: (organization: string, id: string) => number,
    private readonly structure?: AcademicStateGateway
  ) {
    this._curriculumRepository = curriculumRepository;
  }
  async execute(
    { id, subjectsListToRemove }: RemoveSubjectsInputDto,
    token: TokenData
  ): Promise<RemoveSubjectsOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.CURRICULUM,
      FunctionCalledEnum.REMOVE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.CURRICULUM,
      FunctionCalledEnum.REMOVE,
      { id, subjectsListToRemove },
      token
    );

    const curriculum = await this._curriculumRepository.find(token.masterId, id);
    if (!curriculum) throw new CurriculumNotFoundError(id);

    const result = await new AcademicMutations(
      this.subjects,
      this._curriculumRepository,
      this.history,
      this.version,
      this.structure
    ).changeSubjects(token, curriculum, subjectsListToRemove, true);

    return { message: result };
  }
}
