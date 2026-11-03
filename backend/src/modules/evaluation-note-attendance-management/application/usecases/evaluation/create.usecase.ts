import type { EvaluationCommands } from '../../services/legacy-evaluation.commands';
import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import Evaluation from '@/modules/evaluation-note-attendance-management/domain/entity/evaluation.entity';
import {
  CreateEvaluationInputDto,
  CreateEvaluationOutputDto,
} from '../../dto/evaluation-usecase.dto';
import EvaluationGateway from '@/modules/evaluation-note-attendance-management/application/gateway/evaluation.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';

/**
 * Use case responsible for creating a new evaluation record.
 *
 * Checks for evaluation uniqueness and persists the record in the repository.
 */
export default class CreateEvaluation
  implements UseCaseInterface<CreateEvaluationInputDto, CreateEvaluationOutputDto>
{
  /** Repository for persisting and retrieving evaluation records */
  private readonly _evaluationRepository: EvaluationGateway;

  /**
   * Constructs a new instance of the CreateEvaluation use case.
   *
   * @param evaluationRepository - Gateway implementation for data persistence
   */
  constructor(
    evaluationRepository: EvaluationGateway,
    private readonly policiesService: PoliciesServiceInterface,
    private readonly commands?: EvaluationCommands
  ) {
    this._evaluationRepository = evaluationRepository;
  }

  /**
   * Executes the creation of a new evaluation record.
   *
   * @param input - Input data including lesson, teacher, type, and value
   * @returns Output data with the id of the created evaluation record
   * @throws Error if an evaluation record with the same id already exists
   * @throws ValidationError if any of the input data fails validation during entity creation
   */
  async execute(
    input: CreateEvaluationInputDto,
    token: TokenData
  ): ReturnType<CreateEvaluation['executeInUnit']> {
    if (this.commands) return this.commands.create(input, token);
    const work = () => this.executeInUnit(input, token);
    return this._evaluationRepository.write
      ? this._evaluationRepository.write!(work)
      : work();
  }
  async executeInUnit(
    { lesson, teacher, type, value }: CreateEvaluationInputDto,
    token: TokenData
  ): Promise<CreateEvaluationOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.EVALUATION,
      FunctionCalledEnum.CREATE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.EVALUATION,
      FunctionCalledEnum.CREATE,
      { lesson, teacher, type, value },
      token
    );

    const evaluation = new Evaluation({
      lesson,
      teacher,
      type,
      value,
    });

    const result = await this._evaluationRepository.create(token.masterId, evaluation);

    return { id: result };
  }
}
