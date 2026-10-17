import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  FindEvaluationInputDto,
  FindEvaluationOutputDto,
} from '../../dto/evaluation-usecase.dto';
import EvaluationGateway from '@/modules/evaluation-note-attendance-management/application/gateway/evaluation.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { EvaluationMapper } from '@/modules/evaluation-note-attendance-management/infrastructure/mapper/evaluation.mapper';

/**
 * Use case responsible for finding an evaluation record by id.
 *
 * Retrieves evaluation information from the repository and maps it to the appropriate output format.
 */
export default class FindEvaluation
  implements UseCaseInterface<FindEvaluationInputDto, FindEvaluationOutputDto | null>
{
  /** Repository for persisting and retrieving evaluation records */
  private readonly _evaluationRepository: EvaluationGateway;

  /**
   * Constructs a new instance of the FindEvaluation use case.
   *
   * @param evaluationRepository - Gateway implementation for data persistence
   */
  constructor(
    evaluationRepository: EvaluationGateway,
    private readonly policiesService: PoliciesServiceInterface
  ) {
    this._evaluationRepository = evaluationRepository;
  }

  /**
   * Executes the search for an evaluation record by id.
   *
   * @param input - Input data containing the id to search for
   * @returns Evaluation data if found, null otherwise
   */
  async execute(
    input: FindEvaluationInputDto,
    token: TokenData
  ): ReturnType<FindEvaluation['executeInUnit']> {
    const work = () => this.executeInUnit(input, token);
    return this._evaluationRepository.read
      ? this._evaluationRepository.read!(work)
      : work();
  }
  async executeInUnit(
    { id }: FindEvaluationInputDto,
    token: TokenData
  ): Promise<FindEvaluationOutputDto | null> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.EVALUATION,
      FunctionCalledEnum.FIND,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.EVALUATION,
      FunctionCalledEnum.FIND,
      { id },
      token
    );

    const response = await this._evaluationRepository.find(token.masterId, id);

    if (response) {
      const mapped = {
        ...EvaluationMapper.toObj(response),
        ...(this._evaluationRepository.version
          ? { version: this._evaluationRepository.version(token.masterId, id) }
          : {}),
      };
      return this.policiesService.scopeOutput
        ? this.policiesService.scopeOutput(ModulesNameEnum.EVALUATION, mapped, token)
        : mapped;
    }

    return null;
  }
}
