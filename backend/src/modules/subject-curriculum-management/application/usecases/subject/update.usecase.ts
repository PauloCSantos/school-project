import { AcademicMutations } from '../../services/academic-mutations';
import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  UpdateSubjectInputDto,
  UpdateSubjectOutputDto,
} from '../../dto/subject-usecase.dto';
import SubjectGateway from '@/modules/subject-curriculum-management/application/gateway/subject.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { SubjectNotFoundError } from '../../errors/subject-not-found.error';

export default class UpdateSubject
  implements UseCaseInterface<UpdateSubjectInputDto, UpdateSubjectOutputDto>
{
  private _subjectRepository: SubjectGateway;

  constructor(
    subjectRepository: SubjectGateway,
    private readonly policiesService: PoliciesServiceInterface
  ) {
    this._subjectRepository = subjectRepository;
  }
  async execute(
    { id, name, description }: UpdateSubjectInputDto,
    token: TokenData
  ): Promise<UpdateSubjectOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.SUBJECT,
      FunctionCalledEnum.UPDATE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.SUBJECT,
      FunctionCalledEnum.UPDATE,
      { id, name, description },
      token
    );

    const subject = await this._subjectRepository.find(token.masterId, id);
    if (!subject) throw new SubjectNotFoundError(id);

    const result = await new AcademicMutations(this._subjectRepository).updateSubject(
      token,
      subject,
      { name, description }
    );

    return {
      id: result.id.value,
      name: result.name,
      description: result.description,
    };
  }
}
