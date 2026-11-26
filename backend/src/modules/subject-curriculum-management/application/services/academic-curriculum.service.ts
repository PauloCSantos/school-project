import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type Curriculum from '../../domain/entity/curriculum.entity';
import {
  type AcademicCurriculumSubject,
  type AcademicStructure,
  type AcademicStructureDefinition,
  missingCurriculumOrdinals,
} from '../../domain/entity/academic-structure.entity';
import type { AcademicOfferingSubject } from '../../domain/entity/academic-offering.entity';
import type { AcademicStateGateway } from '../gateway/academic-state.gateway';
import type {
  AcademicCurricula,
  AcademicSubjects,
} from '../gateway/academic-store.gateway';
import {
  type AcademicStructureOperations,
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  academicNotFound,
  checkVersion,
  curriculumStructurePath,
  integerInRange,
  recordWithFields,
} from './academic-structure-operations';

import type { AcademicCurriculumActivationFacade } from '../public';

type StructureInput = { shiftId?: string; subjects: AcademicCurriculumSubject[] };
type ResolvePolicy = (context: TokenData) => Promise<string>;

function structureInput(raw: unknown): StructureInput | null {
  const input = recordWithFields(raw, ['shiftId', 'subjects']);
  if (!input || !Array.isArray(input.subjects)) return null;
  const shiftId = input.shiftId;
  if (shiftId !== undefined && !academicId(shiftId)) return null;
  const subjects: AcademicCurriculumSubject[] = [];
  for (const rawSubject of input.subjects) {
    const subject = recordWithFields(rawSubject, ['subjectId', 'ordinal']);
    if (
      !subject ||
      !academicId(subject.subjectId) ||
      !integerInRange(subject.ordinal, 1, 40)
    )
      return null;
    subjects.push({
      subjectId: subject.subjectId.toLowerCase(),
      ordinal: subject.ordinal,
    });
  }
  return {
    subjects,
    ...(shiftId === undefined ? {} : { shiftId: shiftId.toLowerCase() }),
  };
}

export class AcademicCurriculumService implements AcademicCurriculumActivationFacade {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly curricula: AcademicCurricula,
    private readonly subjects: AcademicSubjects,
    private readonly state: AcademicStateGateway,
    private readonly operations: AcademicStructureOperations
  ) {
    this.operations.register(
      'configureAcademicStructure',
      async (context, [curriculumId]) => {
        await this.curriculum(context, curriculumId);
      }
    );
  }

  private async curriculum(context: TokenData, id: string) {
    if (!academicId(id)) return academicBadRequest();
    return (
      (await this.curricula.find(context.masterId, id.toLowerCase())) ??
      academicNotFound()
    );
  }

  private definition(
    context: TokenData,
    curriculum: Curriculum
  ): AcademicStructureDefinition {
    const id = curriculum.id.value;
    return (
      this.state.findStructure(context.masterId, id) ?? {
        id,
        curriculumId: id,
        subjects: [],
        shiftLocked: false,
      }
    );
  }

  private async view(
    context: TokenData,
    curriculum: Curriculum,
    definition: AcademicStructureDefinition
  ): Promise<AcademicStructure> {
    const ids = new Set(curriculum.subjectList);
    const subjects = definition.subjects.filter(subject => ids.has(subject.subjectId));
    const active = await Promise.all(
      subjects.map(row => this.subjects.find(context.masterId, row.subjectId))
    );
    // A previous mapping remains visible, but cannot make an invalid curriculum ready.
    const complete = subjects.filter(
      (row, index) =>
        active[index]?.state === 'active' && row.ordinal <= curriculum.yearsToComplete * 2
    );
    const missingOrdinals = missingCurriculumOrdinals(
      curriculum.yearsToComplete,
      complete
    );
    const ready =
      definition.shiftId !== undefined &&
      this.state.findShift(context.masterId, definition.shiftId) !== undefined &&
      missingOrdinals.length === 0 &&
      complete.length === ids.size;
    return {
      ...definition,
      subjects,
      readiness: ready ? 'ready' : 'partial',
      missingOrdinals,
      version: this.curricula.version(context.masterId, curriculum.id.value),
    };
  }

  get(context: TokenData, id: string): Promise<AcademicStructure> {
    return this.unitOfWork.read(async () => {
      await this.operations.management(context);
      const curriculum = await this.curriculum(context, id);
      return this.view(context, curriculum, this.definition(context, curriculum));
    });
  }

  /** Eligibility fact for the enrollment coordinator after it authorizes the journey. */
  isReadyForEnrollment(context: TokenData, curriculumId: string): Promise<boolean> {
    return this.unitOfWork.read(async () => {
      const curriculum = await this.curricula.find(context.masterId, curriculumId);
      if (!curriculum?.isActive) return false;
      const structure = await this.view(
        context,
        curriculum,
        this.definition(context, curriculum)
      );
      return structure.readiness === 'ready';
    });
  }

  listReady(context: TokenData, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      const person = await this.operations.management(context);
      const curricula = await this.curricula.findAll(
        context.masterId,
        Number.MAX_SAFE_INTEGER,
        0
      );
      const rows = [];
      for (const curriculum of curricula) {
        if (curriculum.state !== 'active') continue;
        const structure = await this.view(
          context,
          curriculum,
          this.definition(context, curriculum)
        );
        if (structure.readiness !== 'ready' || !structure.shiftId) continue;
        rows.push({
          curriculumId: curriculum.id.value,
          name: curriculum.name,
          yearsToComplete: curriculum.yearsToComplete,
          structureId: structure.id,
          shiftId: structure.shiftId,
          readiness: 'ready' as const,
        });
      }
      rows.sort(
        (a, b) =>
          a.name.localeCompare(b.name) || a.curriculumId.localeCompare(b.curriculumId)
      );
      return this.operations.page(rows, query, [
        person,
        context.masterId,
        context.role,
        'curriculum-options',
      ]);
    });
  }

  configure(
    context: TokenData,
    id: string,
    raw: unknown,
    match: unknown,
    key: unknown,
    policyForFirstActivation: ResolvePolicy
  ) {
    return this.unitOfWork.write(async () => {
      await this.operations.management(context);
      const curriculum = await this.curriculum(context, id);
      const input = structureInput(raw);
      return this.operations.publish(context, {
        operationId: 'configureAcademicStructure',
        method: 'PUT',
        path: curriculumStructurePath(id),
        key,
        payload: input,
        match,
        authorize: async active => {
          await this.curriculum(active, id);
        },
        apply: async () => {
          if (!input) return academicBadRequest();
          checkVersion(
            match,
            this.curricula.version(context.masterId, curriculum.id.value)
          );
          const definition = this.definition(context, curriculum);
          const next = await this.replaceComposition(
            context,
            curriculum,
            definition,
            input
          );
          const view = await this.view(context, curriculum, next);
          if (
            !next.policyId &&
            view.readiness === 'ready' &&
            curriculum.state === 'active'
          )
            next.policyId = await policyForFirstActivation(context);
          await this.curricula.update(context.masterId, curriculum);
          this.state.saveStructure(context.masterId, next);
          return {
            resourceIds: [curriculum.id.value],
            result: await this.view(context, curriculum, next),
          };
        },
      });
    });
  }

  private async replaceComposition(
    context: TokenData,
    curriculum: Curriculum,
    definition: AcademicStructureDefinition,
    input: StructureInput
  ): Promise<AcademicStructureDefinition> {
    if (definition.shiftLocked && definition.shiftId !== input.shiftId)
      academicConflict(
        'SHIFT_LOCKED',
        'O turno de um currículo utilizado permanece fixo.'
      );
    if (input.shiftId && !this.state.findShift(context.masterId, input.shiftId))
      return academicNotFound();

    const mapped = new Set(input.subjects.map(subject => subject.subjectId));
    if (mapped.size !== input.subjects.length)
      academicInvalid(
        'DUPLICATE_SUBJECT',
        'Vincule cada disciplina a um único período deste currículo.'
      );
    const previouslyMapped = new Set(
      definition.subjects.map(subject => subject.subjectId)
    );
    if (
      curriculum.subjectList.some(
        subjectId => !previouslyMapped.has(subjectId) && !mapped.has(subjectId)
      )
    )
      academicInvalid(
        'CURRICULUM_MAPPING_REQUIRED',
        'Mapeie explicitamente as disciplinas legadas.'
      );
    for (const row of input.subjects) {
      if (row.ordinal > curriculum.yearsToComplete * 2)
        academicInvalid(
          'INVALID_ORDINAL',
          'O período não pertence à duração do currículo.'
        );
      const subject =
        (await this.subjects.find(context.masterId, row.subjectId)) ?? academicNotFound();
      if (subject.state !== 'active')
        academicInvalid('INACTIVE_REFERENCE', 'A composição exige disciplinas ativas.');
    }
    curriculum.setCompositionSubjectIds([...mapped]);
    return {
      id: definition.id,
      curriculumId: definition.curriculumId,
      shiftLocked: definition.shiftLocked,
      subjects: input.subjects,
      ...(definition.policyId === undefined ? {} : { policyId: definition.policyId }),
      ...(input.shiftId === undefined ? {} : { shiftId: input.shiftId }),
    };
  }

  async bindForOffering(
    context: TokenData,
    id: string,
    ordinal: number,
    policyForFirstUse: ResolvePolicy
  ): Promise<{ policyId: string; shiftId: string; subjects: AcademicOfferingSubject[] }> {
    await this.operations.management(context);
    const curriculum = await this.curriculum(context, id);
    const definition = this.definition(context, curriculum);
    const structure = await this.view(context, curriculum, definition);
    if (
      curriculum.state !== 'active' ||
      structure.readiness !== 'ready' ||
      !structure.shiftId
    )
      return academicInvalid('CURRICULUM_NOT_READY', 'Use um currículo ativo e pronto.');
    const members = structure.subjects.filter(row => row.ordinal === ordinal);
    if (!members.length)
      return academicInvalid(
        'INVALID_ORDINAL',
        'O período não pertence à duração do currículo.'
      );

    const snapshots: AcademicOfferingSubject[] = [];
    for (const member of members) {
      const subject =
        (await this.subjects.find(context.masterId, member.subjectId)) ??
        academicNotFound();
      if (!subject.gradeCeiling)
        return academicInvalid(
          'ACADEMIC_SCALE_MAPPING_REQUIRED',
          'Configure o teto das disciplinas da realização.'
        );
      snapshots.push({
        subjectId: member.subjectId,
        subjectName: subject.name,
        gradeCeiling: subject.gradeCeiling,
      });
    }
    const policyId = definition.policyId ?? (await policyForFirstUse(context));
    if (!definition.shiftLocked || !definition.policyId) {
      const shift =
        this.state.findShift(context.masterId, structure.shiftId) ?? academicNotFound();
      if (!shift.frozen)
        this.state.saveShift(context.masterId, {
          ...shift,
          frozen: true,
          version: shift.version + 1,
        });
      this.state.saveStructure(context.masterId, {
        ...definition,
        policyId,
        shiftLocked: true,
      });
      await this.curricula.update(context.masterId, curriculum);
    }
    return { policyId, shiftId: structure.shiftId, subjects: snapshots };
  }
}
