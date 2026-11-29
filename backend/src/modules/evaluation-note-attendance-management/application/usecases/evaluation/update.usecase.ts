import type { EvaluationCommands } from '../../services/legacy-evaluation.commands';
import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  UpdateEvaluationInputDto,
  UpdateEvaluationOutputDto,
} from '../../dto/evaluation-usecase.dto';
import EvaluationGateway from '@/modules/evaluation-note-attendance-management/application/gateway/evaluation.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { EvaluationMapper } from '@/modules/evaluation-note-attendance-management/application/mappers/evaluation.mapper';
import { EvaluationNotFoundError } from '../../errors/evaluation-not-found.error';

/**
 * Use case responsible for updating an evaluation record.
 *
 * Verifies evaluation existence, applies updates, and persists changes.
 */
export default class UpdateEvaluation
  implements UseCaseInterface<UpdateEvaluationInputDto, UpdateEvaluationOutputDto>
{
  /** Repository for persisting and retrieving evaluation records */
  private readonly _evaluationRepository: EvaluationGateway;

  /**
   * Constructs a new instance of the UpdateEvaluation use case.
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
   * Executes the update of an evaluation record.
   *
   * @param input - Input data containing the evaluation id and fields to update
   * @returns Output data of the updated evaluation record
   * @throws Error if the evaluation record with the specified id does not exist
   * @throws ValidationError if any of the updated data fails validation
   */
  async execute(
    input: UpdateEvaluationInputDto,
    token: TokenData
  ): ReturnType<UpdateEvaluation['executeInUnit']> {
    if (this.commands) return this.commands.update(input, token);
    const work = () => this.executeInUnit(input, token);
    return this._evaluationRepository.write
      ? this._evaluationRepository.write!(work)
      : work();
  }
  async executeInUnit(
    { id, lesson, teacher, type, value }: UpdateEvaluationInputDto,
    token: TokenData
  ): Promise<UpdateEvaluationOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.EVALUATION,
      FunctionCalledEnum.UPDATE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.EVALUATION,
      FunctionCalledEnum.UPDATE,
      { id, lesson, teacher, type, value },
      token
    );
    const evaluation = await this._evaluationRepository.find(token.masterId, id);

    if (!evaluation) {
      throw new EvaluationNotFoundError(id);
    }

    lesson !== undefined && (evaluation.lesson = lesson);
    teacher !== undefined && (evaluation.teacher = teacher);
    type !== undefined && (evaluation.type = type);
    value !== undefined && (evaluation.value = value);

    if (evaluation.isPending) {
      evaluation.markVerified();
    }

    const result = await this._evaluationRepository.update(token.masterId, evaluation);

    return EvaluationMapper.toObj(result);
  }
}
