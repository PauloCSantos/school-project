import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import Curriculum from '@/modules/subject-curriculum-management/domain/entity/curriculum.entity';
import CurriculumGateway from '../../../application/gateway/curriculum.gateway';
import { CurriculumMapper, CurriculumMapperProps } from '../../mapper/curriculum.mapper';
import { CurriculumNotFoundError } from '@/modules/subject-curriculum-management/application/errors/curriculum-not-found.error';

/**
 * In-memory implementation of CurriculumGateway.
 * Stores and manipulates curriculum records in memory.
 */
export default class MemoryCurriculumRepository implements CurriculumGateway {
  private get _curriculums(): Map<string, Map<string, CurriculumMapperProps>> {
    return this.database.collection('academic.curriculum', () => new Map());
  }
  version(tenant: string, id: string): number {
    return (
      this.database
        .collection<Map<string, number>>('academic.curriculum.versions', () => new Map())
        .get(tenant + ':' + id) ?? 1
    );
  }
  private bump(tenant: string, id: string): void {
    const versions = this.database.collection<Map<string, number>>(
      'academic.curriculum.versions',
      () => new Map()
    );
    const key = tenant + ':' + id;
    versions.set(key, (versions.get(key) ?? 0) + 1);
  }

  /**
   * Creates a new in-memory repository.
   * @param curriculumsRecords - Optional initial array of curriculum records
   *  Ex.: new MemoryCurriculumRepository([{ masterId, records: [c1, c2] }])
   */
  constructor(
    curriculumsRecords?: Array<{ masterId: string; records: Curriculum[] }>,
    private readonly database = new MemoryDatabase()
  ) {
    if (curriculumsRecords) {
      for (const { masterId, records } of curriculumsRecords) {
        let curriculums = this._curriculums.get(masterId);
        if (!curriculums) {
          curriculums = new Map<string, CurriculumMapperProps>();
          this._curriculums.set(masterId, curriculums);
        }
        for (const curriculum of records) {
          curriculums.set(
            curriculum.id.value,
            CurriculumMapper.toObjRepository(curriculum)
          );
        }
      }
    }
  }

  /**
   * Finds a curriculum record by its unique identifier.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier to search for
   * @returns Promise resolving to the found Curriculum or null if not found
   */
  async find(masterId: string, id: string): Promise<Curriculum | null> {
    const obj = this._curriculums.get(masterId)?.get(id);
    return obj ? CurriculumMapper.toInstance(obj) : null;
  }

  /**
   * Retrieves a collection of curriculum records with pagination support.
   * @param masterId - The tenant unique identifier
   * @param quantity - Optional limit on the number of records to return (defaults to 10)
   * @param offSet - Optional number of records to skip for pagination (defaults to 0)
   * @returns Promise resolving to an array of Curriculum entities
   */
  async findAll(
    masterId: string,
    quantity?: number,
    offSet?: number
  ): Promise<Curriculum[]> {
    const offS = offSet ? offSet : 0;
    const qtd = quantity ? quantity : 10;
    const curriculums = this._curriculums.get(masterId);
    if (!curriculums) return [];
    const page = Array.from(curriculums.values()).slice(offS, offS + qtd);
    return CurriculumMapper.toInstanceList(page);
  }

  /**
   * Creates a new curriculum record.
   * @param masterId - The tenant unique identifier
   * @param curriculum - The curriculum entity to create
   * @returns Promise resolving to the id of the created curriculum
   */
  async create(masterId: string, curriculum: Curriculum): Promise<string> {
    const curriculums = this.getOrCreateBucket(masterId);
    curriculums.set(curriculum.id.value, CurriculumMapper.toObjRepository(curriculum));
    this.bump(masterId, curriculum.id.value);
    return curriculum.id.value;
  }

  /**
   * Updates an existing curriculum.
   * @param masterId - The tenant unique identifier
   * @param curriculum - The curriculum entity with updated information
   * @returns Promise resolving to the updated Curriculum entity
   * @throws Error if the curriculum record is not found
   */
  async update(masterId: string, curriculum: Curriculum): Promise<Curriculum> {
    const curriculums = this._curriculums.get(masterId);
    if (!curriculums || !curriculums.has(curriculum.id.value)) {
      throw new CurriculumNotFoundError(curriculum.id.value);
    }
    curriculums.set(curriculum.id.value, CurriculumMapper.toObjRepository(curriculum));
    this.bump(masterId, curriculum.id.value);
    return curriculum;
  }

  /**
   * Deletes a curriculum record by its unique identifier.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier of the curriculum record to delete
   * @returns Promise resolving to a success message
   * @throws Error if the curriculum record is not found
   */
  async delete(masterId: string, curriculum: Curriculum): Promise<string> {
    const curriculums = this._curriculums.get(masterId);
    if (!curriculums || !curriculums.has(curriculum.id.value)) {
      throw new CurriculumNotFoundError(curriculum.id.value);
    }
    curriculums.set(curriculum.id.value, CurriculumMapper.toObjRepository(curriculum));
    this.bump(masterId, curriculum.id.value);
    return 'Operation completed successfully';
  }

  /**
   * Adds multiple subjects to an existing curriculum record.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier of the curriculum record
   * @param curriculum - The curriculum entity with updated subjects
   * @returns Promise resolving to a success message indicating number of subjects added
   * @throws Error if the curriculum record is not found or subject addition fails
   */
  async addSubjects(
    masterId: string,
    id: string,
    curriculum: Curriculum
  ): Promise<string> {
    const curriculums = this._curriculums.get(masterId);
    const obj = curriculums?.get(id);
    if (!obj) {
      throw new CurriculumNotFoundError(id);
    }

    curriculums!.set(id, CurriculumMapper.toObjRepository(curriculum));
    this.bump(masterId, id);

    const previousCount = obj.subjectsList.length;
    const nextCount = curriculum.subjectList.length;
    const total = nextCount - previousCount;

    return `${total} ${total === 1 ? 'value was' : 'values were'} entered`;
  }

  /**
   * Removes multiple subjects from an existing curriculum record.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier of the curriculum record
   * @param curriculum - The curriculum entity with updated subjects
   * @returns Promise resolving to a success message indicating number of subjects removed
   * @throws Error if the curriculum record is not found or subject removal fails
   */
  async removeSubjects(
    masterId: string,
    id: string,
    curriculum: Curriculum
  ): Promise<string> {
    const curriculums = this._curriculums.get(masterId);
    const obj = curriculums?.get(id);
    if (!obj) {
      throw new CurriculumNotFoundError(id);
    }

    curriculums!.set(id, CurriculumMapper.toObjRepository(curriculum));
    this.bump(masterId, id);

    const previousCount = obj.subjectsList.length;
    const nextCount = curriculum.subjectList.length;
    const total = previousCount - nextCount;

    return `${total} ${total === 1 ? 'value was' : 'values were'} removed`;
  }

  private getOrCreateBucket(masterId: string): Map<string, CurriculumMapperProps> {
    let curriculums = this._curriculums.get(masterId);
    if (!curriculums) {
      curriculums = new Map<string, CurriculumMapperProps>();
      this._curriculums.set(masterId, curriculums);
    }
    return curriculums;
  }
}
