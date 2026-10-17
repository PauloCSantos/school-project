import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import Evaluation from '@/modules/evaluation-note-attendance-management/domain/entity/evaluation.entity';
import EvaluationGateway from '../../../application/gateway/evaluation.gateway';
import { EvaluationMapper, EvaluationMapperProps } from '../../mapper/evaluation.mapper';
import { EvaluationNotFoundError } from '@/modules/evaluation-note-attendance-management/application/errors/evaluation-not-found.error';

/**
 * In-memory implementation of EvaluationGateway.
 * Stores and manipulates evaluation records in memory.
 */
export default class MemoryEvaluationRepository implements EvaluationGateway {
  private get _evaluations(): Map<string, Map<string, EvaluationMapperProps>> {
    return this.database.collection('evaluation.records', () => new Map());
  }
  write<T>(work: () => Promise<T>): Promise<T> {
    return this.database.write(work);
  }
  read<T>(work: () => Promise<T>): Promise<T> {
    return this.database.read(work);
  }
  version(tenant: string, id: string): number {
    return (
      this.database
        .collection<Map<string, number>>('evaluation.versions', () => new Map())
        .get(JSON.stringify([tenant, id])) ?? 1
    );
  }
  private bump(tenant: string, id: string): void {
    this.database
      .collection<Map<string, number>>('evaluation.versions', () => new Map())
      .set(JSON.stringify([tenant, id]), this.version(tenant, id) + 1);
  }

  /**
   * Creates a new in-memory repository.
   * @param evaluationsRecords - Optional initial grouped array of evaluation records
   * Ex.: new MemoryEvaluationRepository([{ masterId, records: [e1, e2] }])
   */
  constructor(
    evaluationsRecords?: Array<{ masterId: string; records: Evaluation[] }>,
    private readonly database = new MemoryDatabase()
  ) {
    if (evaluationsRecords?.length) {
      for (const { masterId, records } of evaluationsRecords) {
        const evaluations = this.getOrCreateBucket(masterId);
        for (const evaluation of records) {
          evaluations.set(
            evaluation.id.value,
            EvaluationMapper.toObjRepository(evaluation)
          );
        }
      }
    }
  }

  /**
   * Finds an evaluation by its unique identifier.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier to search for
   * @returns Promise resolving to the found Evaluation or null if not found
   */
  async find(masterId: string, id: string): Promise<Evaluation | null> {
    const obj = this._evaluations.get(masterId)?.get(id);
    return obj ? EvaluationMapper.toInstance(structuredClone(obj)) : null;
  }

  /**
   * Retrieves a collection of evaluations records with pagination support.
   * @param masterId - The tenant unique identifier
   * @param quantity - Optional limit on the number of records to return (defaults to 10)
   * @param offSet - Optional number of records to skip for pagination (defaults to 0)
   * @returns Promise resolving to an array of Evaluation entities
   */
  async findAll(
    masterId: string,
    quantity?: number,
    offSet?: number
  ): Promise<Evaluation[]> {
    const offS = offSet ? offSet : 0;
    const qtd = quantity ? quantity : 10;
    const evaluations = this._evaluations.get(masterId);
    if (!evaluations) return [];
    const page = Array.from(evaluations.values()).slice(offS, offS + qtd);
    return EvaluationMapper.toInstanceList(structuredClone(page));
  }

  async findByLesson(masterId: string, lessonId: string): Promise<Evaluation[]> {
    return EvaluationMapper.toInstanceList(
      structuredClone(
        Array.from(this._evaluations.get(masterId)?.values() ?? []).filter(
          e => e.lesson === lessonId
        )
      )
    );
  }
  /**
   * Creates a new evaluation record in memory.
   * @param masterId - The tenant unique identifier
   * @param evaluation - The evaluation entity to be created
   * @returns Promise resolving to the created evaluation id
   */
  async create(masterId: string, evaluation: Evaluation): Promise<string> {
    const evaluations = this.getOrCreateBucket(masterId);
    evaluations.set(evaluation.id.value, EvaluationMapper.toObjRepository(evaluation));
    return evaluation.id.value;
  }

  /**
   * Updates an existing evaluation.
   * @param masterId - The tenant unique identifier
   * @param evaluation - The evaluation entity with updated values
   * @returns Promise resolving to the updated Evaluation entity
   * @throws Error if the evaluation is not found
   */
  async update(masterId: string, evaluation: Evaluation): Promise<Evaluation> {
    const evaluations = this._evaluations.get(masterId);
    if (!evaluations || !evaluations.has(evaluation.id.value)) {
      throw new EvaluationNotFoundError(evaluation.id.value);
    }
    this.bump(masterId, evaluation.id.value);
    evaluations.set(evaluation.id.value, EvaluationMapper.toObjRepository(evaluation));
    return evaluation;
  }

  /**
   * Deletes an evaluation by id
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier to delete
   * @returns Promise resolving to a success message
   * @throws Error if the evaluation is not found
   */
  async delete(masterId: string, evaluation: Evaluation): Promise<string> {
    const evaluations = this._evaluations.get(masterId);
    if (!evaluations || !evaluations.has(evaluation.id.value)) {
      throw new EvaluationNotFoundError(evaluation.id.value);
    }
    this.bump(masterId, evaluation.id.value);
    evaluations.set(evaluation.id.value, EvaluationMapper.toObjRepository(evaluation));
    return 'Operation completed successfully';
  }

  private getOrCreateBucket(masterId: string): Map<string, EvaluationMapperProps> {
    let evaluations = this._evaluations.get(masterId);
    if (!evaluations) {
      evaluations = new Map<string, EvaluationMapperProps>();
      this._evaluations.set(masterId, evaluations);
    }
    return evaluations;
  }
}
