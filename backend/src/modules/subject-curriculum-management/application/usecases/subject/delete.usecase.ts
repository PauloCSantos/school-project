import { AcademicMutations } from '../../services/academic-mutations';
import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  DeleteSubjectInputDto,
  DeleteSubjectOutputDto,
} from '../../dto/subject-usecase.dto';
import SubjectGateway from '@/modules/subject-curriculum-management/application/gateway/subject.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { SubjectNotFoundError } from '../../errors/subject-not-found.error';

export default class DeleteSubject
  implements UseCaseInterface<DeleteSubjectInputDto, DeleteSubjectOutputDto>
{
  private _subjectRepository: SubjectGateway;

  constructor(
    subjectRepository: SubjectGateway,
    private readonly policiesService: PoliciesServiceInterface
  ) {
    this._subjectRepository = subjectRepository;
  }
  async execute(
    { id }: DeleteSubjectInputDto,
    token: TokenData
  ): Promise<DeleteSubjectOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.SUBJECT,
      FunctionCalledEnum.DELETE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.SUBJECT,
      FunctionCalledEnum.DELETE,
      { id },
      token
    );
    const subject = await this._subjectRepository.find(token.masterId, id);
    if (!subject) throw new SubjectNotFoundError(id);
    const result = await new AcademicMutations(this._subjectRepository).deactivateSubject(
      token,
      subject
    );

    return { message: result };
  }
}
