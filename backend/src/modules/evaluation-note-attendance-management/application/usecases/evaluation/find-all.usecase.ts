import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  FindAllEvaluationInputDto,
  FindAllEvaluationOutputDto,
} from '../../dto/evaluation-usecase.dto';
import EvaluationGateway from '@/modules/evaluation-note-attendance-management/application/gateway/evaluation.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { EvaluationMapper } from '@/modules/evaluation-note-attendance-management/infrastructure/mapper/evaluation.mapper';

/**
 * Use case responsible for retrieving all evaluation records with pagination.
 *
 * Retrieves evaluation records from the repository and maps them to the appropriate output format.
 */
export default class FindAllEvaluation
  implements UseCaseInterface<FindAllEvaluationInputDto, FindAllEvaluationOutputDto>
{
  /** Repository for persisting and retrieving evaluation records */
  private readonly _evaluationRepository: EvaluationGateway;

  /**
   * Constructs a new instance of the FindAllEvaluation use case.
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
   * Executes the retrieval of all evaluation records with pagination.
   *
   * @param input - Input data containing offset and quantity for pagination
   * @returns Array of evaluation records
   */
  async execute(
    input: FindAllEvaluationInputDto,
    token: TokenData
  ): ReturnType<FindAllEvaluation['executeInUnit']> {
    const work = () => this.executeInUnit(input, token);
    return this._evaluationRepository.read
      ? this._evaluationRepository.read!(work)
      : work();
  }
  async executeInUnit(
    { offset, quantity }: FindAllEvaluationInputDto,
    token: TokenData
  ): Promise<FindAllEvaluationOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.EVALUATION,
      FunctionCalledEnum.FIND_ALL,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.EVALUATION,
      FunctionCalledEnum.FIND_ALL,
      { offset, quantity },
      token
    );

    const needsScope =
      !!this.policiesService.hasResourceAuthorization &&
      ['teacher', 'student'].includes(token.role);
    let results = await this._evaluationRepository.findAll(
      token.masterId,
      needsScope ? Number.MAX_SAFE_INTEGER : quantity,
      needsScope ? 0 : offset
    );

    if (needsScope) {
      results = await this.policiesService.scopeResources!(
        ModulesNameEnum.EVALUATION,
        results,
        token
      );
      results = results.slice(offset ?? 0, (offset ?? 0) + (quantity ?? 10));
    }
    const mapped = results.map(e => ({
      ...EvaluationMapper.toObj(e),
      ...(this._evaluationRepository.version
        ? { version: this._evaluationRepository.version(token.masterId, e.id.value) }
        : {}),
    }));
    return this.policiesService.scopeOutput
      ? this.policiesService.scopeOutput(ModulesNameEnum.EVALUATION, mapped, token)
      : mapped;
  }
}
