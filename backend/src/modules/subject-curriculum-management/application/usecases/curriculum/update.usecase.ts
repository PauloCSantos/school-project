import type { AcademicStateGateway } from '../../gateway/academic-state.gateway';
import { AcademicHistory } from '../../gateway/academic-history.gateway';
import SubjectGateway from '../../gateway/subject.gateway';
import { AcademicMutations } from '../../services/academic-mutations';
import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  UpdateCurriculumInputDto,
  UpdateCurriculumOutputDto,
} from '../../dto/curriculum-usecase.dto';
import CurriculumGateway from '@/modules/subject-curriculum-management/application/gateway/curriculum.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { CurriculumNotFoundError } from '../../errors/curriculum-not-found.error';

export default class UpdateCurriculum
  implements UseCaseInterface<UpdateCurriculumInputDto, UpdateCurriculumOutputDto>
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
    { id, name, yearsToComplete }: UpdateCurriculumInputDto,
    token: TokenData
  ): Promise<UpdateCurriculumOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.CURRICULUM,
      FunctionCalledEnum.UPDATE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.CURRICULUM,
      FunctionCalledEnum.UPDATE,
      { id, name, yearsToComplete },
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
    ).updateCurriculum(token, curriculum, { name, yearsToComplete });

    return {
      id: result.id.value,
      name: result.name,
      yearsToComplete: result.yearsToComplete,
    };
  }
}
