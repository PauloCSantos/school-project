import { InternalError } from '@/modules/@shared/application/errors/internal.error';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import Subject from '../../domain/entity/subject.entity';
import Curriculum from '../../domain/entity/curriculum.entity';
import SubjectGateway from '../gateway/subject.gateway';
import CurriculumGateway from '../gateway/curriculum.gateway';
import type { AcademicStateGateway } from '../gateway/academic-state.gateway';
import { AcademicHistory } from '../gateway/academic-history.gateway';
import { AcademicError } from '../errors/academic.error';

/** Shared command implementation. The caller owns authorization and the unit of work. */
export class AcademicMutations {
  constructor(
    private readonly subjects?: SubjectGateway,
    private readonly curricula?: CurriculumGateway,
    private readonly history?: AcademicHistory,
    private readonly version?: (organization: string, id: string) => number,
    private readonly structure?: AcademicStateGateway
  ) {}

  private async validateSubjects(t: TokenData, ids: string[], curriculum?: Curriculum) {
    if (!this.subjects && ids.length)
      throw new InternalError('Subject references are not configured');
    for (const id of ids) {
      const subject = await this.subjects!.find(t.masterId, id);
      if (!subject)
        throw new AcademicError(
          ErrorKindEnum.NOT_FOUND,
          'NOT_FOUND',
          'Recurso não encontrado.'
        );
      if (subject.state !== 'active' || (curriculum && curriculum.state !== 'active'))
        throw new AcademicError(
          ErrorKindEnum.VALIDATION,
          'INACTIVE_REFERENCE',
          'Nova associação exige registros ativos.'
        );
    }
  }

  async createSubject(
    t: TokenData,
    input: { name: string; description: string; gradeCeiling?: string }
  ) {
    const entity = new Subject(input);
    const id = await this.subjects!.create(t.masterId, entity);
    return { entity, id };
  }
  async createCurriculum(
    t: TokenData,
    input: { name: string; yearsToComplete: number; subjectsList: string[] }
  ) {
    const entity = new Curriculum(input);
    await this.validateSubjects(t, input.subjectsList);
    const id = await this.curricula!.create(t.masterId, entity);
    return { entity, id };
  }
  async updateSubject(
    t: TokenData,
    entity: Subject,
    input: { name?: string; description?: string; gradeCeiling?: string },
    verifyPending = true
  ) {
    if (input.name !== undefined) entity.name = input.name;
    if (input.description !== undefined) entity.description = input.description;
    if (input.gradeCeiling !== undefined) entity.gradeCeiling = input.gradeCeiling;
    if (verifyPending && entity.isPending) entity.markVerified();
    return this.subjects!.update(t.masterId, entity);
  }
  private rejectLegacyComposition(): never {
    throw new AcademicError(
      ErrorKindEnum.VALIDATION,
      'ACADEMIC_MAPPING_REQUIRED',
      'Use a operação acadêmica versionada para o currículo vinculado.'
    );
  }
  async updateCurriculum(
    t: TokenData,
    entity: Curriculum,
    input: { name?: string; yearsToComplete?: number },
    verifyPending = true
  ) {
    if (
      this.structure?.findStructure(t.masterId, entity.id.value) &&
      (verifyPending ||
        (input.yearsToComplete !== undefined &&
          input.yearsToComplete !== entity.yearsToComplete))
    )
      this.rejectLegacyComposition();
    if (input.name !== undefined) entity.name = input.name;
    if (input.yearsToComplete !== undefined) entity.year = input.yearsToComplete;
    if (verifyPending && entity.isPending) entity.markVerified();
    return this.curricula!.update(t.masterId, entity);
  }
  async deactivateSubject(t: TokenData, entity: Subject) {
    if (!entity.isActive) return 'Operation completed successfully';
    entity.deactivate();
    return this.subjects!.delete(t.masterId, entity);
  }
  async deactivateCurriculum(t: TokenData, entity: Curriculum, legacy = true) {
    if (legacy && this.structure?.findStructure(t.masterId, entity.id.value))
      this.rejectLegacyComposition();
    if (!entity.isActive) return 'Operation completed successfully';
    entity.deactivate();
    return this.curricula!.delete(t.masterId, entity);
  }
  /** Canonical relationship commands are idempotent; legacy batch DTOs preserve strict duplicate semantics. */
  async changeSubjects(
    t: TokenData,
    entity: Curriculum,
    ids: string[],
    remove: boolean,
    idempotent = false
  ) {
    const previousVersion = this.version?.(t.masterId, entity.id.value);
    const changed = idempotent
      ? ids.filter(id => remove === entity.subjectList.includes(id))
      : ids;
    if (!changed.length) return 'Operation completed successfully';
    if (this.structure?.findStructure(t.masterId, entity.id.value))
      this.rejectLegacyComposition();
    if (remove && (!this.history || previousVersion === undefined))
      throw new InternalError('Relationship history is not configured');
    for (const id of changed) {
      if (remove) entity.removeSubject(id);
      else entity.addSubject(id);
    }
    if (!remove) await this.validateSubjects(t, changed, entity);
    const result = idempotent
      ? (await this.curricula!.update(t.masterId, entity),
        'Operation completed successfully')
      : await this.curricula![remove ? 'removeSubjects' : 'addSubjects'](
          t.masterId,
          entity.id.value,
          entity
        );
    if (remove && this.history && previousVersion !== undefined) {
      for (const subjectId of changed)
        this.history.recordRemoval({
          organizationId: t.masterId,
          curriculumId: entity.id.value,
          subjectId,
          actor: { email: t.email, role: t.role },
          previousVersion,
          version: this.version!(t.masterId, entity.id.value),
          removedAt: new Date().toISOString(),
        });
    }
    return result;
  }
}
