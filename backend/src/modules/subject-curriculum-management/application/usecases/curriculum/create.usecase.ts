import { AcademicHistory } from '../../gateway/academic-history.gateway';
import SubjectGateway from '../../gateway/subject.gateway';
import { AcademicMutations } from '../../services/academic-mutations';
import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  CreateCurriculumInputDto,
  CreateCurriculumOutputDto,
} from '../../dto/curriculum-usecase.dto';
import CurriculumGateway from '@/modules/subject-curriculum-management/application/gateway/curriculum.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';

export default class CreateCurriculum
  implements UseCaseInterface<CreateCurriculumInputDto, CreateCurriculumOutputDto>
{
  private _curriculumRepository: CurriculumGateway;

  constructor(
    curriculumRepository: CurriculumGateway,
    private readonly policiesService: PoliciesServiceInterface,
    private readonly subjects: SubjectGateway,
    private readonly history?: AcademicHistory,
    private readonly version?: (organization: string, id: string) => number
  ) {
    this._curriculumRepository = curriculumRepository;
  }
  async execute(
    { name, subjectsList, yearsToComplete }: CreateCurriculumInputDto,
    token: TokenData
  ): Promise<CreateCurriculumOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.CURRICULUM,
      FunctionCalledEnum.CREATE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.CURRICULUM,
      FunctionCalledEnum.CREATE,
      { name, subjectsList, yearsToComplete },
      token
    );

    const result = await new AcademicMutations(
      this.subjects,
      this._curriculumRepository,
      this.history,
      this.version
    ).createCurriculum(token, { name, subjectsList, yearsToComplete });
    return { id: result.id };
  }
}
