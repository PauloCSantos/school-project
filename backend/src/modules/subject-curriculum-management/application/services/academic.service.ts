import type { AcademicReceiptCommand } from '@/modules/@shared/application/operation-receipts';
import type { AcademicStructureOperations } from './academic-structure-operations';
import { AcademicMutations } from './academic-mutations';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { ModulesNameEnum, FunctionCalledEnum } from '@/modules/@shared/enums/enums';
import { createHmac, randomBytes } from 'crypto';
import { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import Subject, { isAcademicScaleMaximum } from '../../domain/entity/subject.entity';
import type { AcademicStateGateway } from '../gateway/academic-state.gateway';
import Curriculum from '../../domain/entity/curriculum.entity';
import {
  AcademicSubjects,
  AcademicCurricula,
  AcademicReplays,
} from '../gateway/academic-store.gateway';
import {
  AcademicData,
  AcademicEnvelope,
  AcademicKind,
  AcademicStructureFacade,
} from '../public';
import { AcademicError } from '../errors/academic.error';
import { AcademicHistory } from '../gateway/academic-history.gateway';
import { validId } from '@/modules/@shared/utils/validations';

export { AcademicError } from '../errors/academic.error';
export type { AcademicKind } from '../public';
type Entity = Subject | Curriculum;
type Data = AcademicData;
type Envelope = AcademicEnvelope;
const bad = (): never => {
  throw new AcademicError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
};
const missing = (): never => {
  throw new AcademicError(
    ErrorKindEnum.NOT_FOUND,
    'NOT_FOUND',
    'Recurso não encontrado.'
  );
};

/** All adapters share these repositories and the same snapshot/publication coordinator. */
export class AcademicService implements AcademicStructureFacade {
  private readonly cursorSecret = randomBytes(32);
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly subjects: AcademicSubjects,
    private readonly curricula: AcademicCurricula,
    private readonly policies: PoliciesServiceInterface,
    private readonly replays: AcademicReplays,
    history: AcademicHistory,
    private readonly state?: AcademicStateGateway,
    private readonly operations?: AcademicStructureOperations
  ) {
    this.mutations = new AcademicMutations(
      subjects,
      curricula,
      history,
      (organization, id) => curricula.version(organization, id),
      state
    );
    for (const operation of [
      'updateCurriculum',
      'deactivateCurriculum',
      'addSubjectToCurriculum',
      'removeSubjectFromCurriculum',
    ]) {
      operations?.register(operation, async (context, [curriculumId, subjectId]) => {
        await this.authorize(context, 'curricula', true);
        await this.find(context, 'curricula', curriculumId);
        if (subjectId) await this.find(context, 'subjects', subjectId);
      });
    }
  }
  private readonly mutations: AcademicMutations;
  private async authorize(
    t: TokenData,
    kind: AcademicKind,
    write: boolean
  ): Promise<void> {
    await this.policies.verifyPolicies(
      kind === 'subjects' ? ModulesNameEnum.SUBJECT : ModulesNameEnum.CURRICULUM,
      write ? FunctionCalledEnum.UPDATE : FunctionCalledEnum.FIND,
      t
    );
  }
  private repo(kind: AcademicKind) {
    return kind === 'subjects' ? this.subjects : this.curricula;
  }
  private async find(t: TokenData, kind: AcademicKind, id: string): Promise<Entity> {
    if (!validId(id)) bad();
    return (await this.repo(kind).find(t.masterId, id)) ?? missing();
  }
  private data(t: TokenData, kind: AcademicKind, e: Entity): Data {
    const structure =
      e instanceof Curriculum
        ? this.state?.findStructure(t.masterId, e.id.value)
        : undefined;
    return {
      id: e.id.value,
      name: e.name,
      state: e.state,
      version: this.repo(kind).version(t.masterId, e.id.value),
      ...(e instanceof Subject
        ? {
            description: e.description,
            ...(e.gradeCeiling === undefined ? {} : { gradeCeiling: e.gradeCeiling }),
          }
        : {
            yearsToComplete: e.yearsToComplete,
            subjectIds: [...e.subjectList],
            ...(structure ? { academicStructureId: structure.id } : {}),
          }),
    };
  }
  private envelope(t: TokenData, kind: AcademicKind, e: Entity): Envelope {
    const data = this.data(t, kind, e);
    return { data, meta: { version: data.version } };
  }
  private input(
    kind: AcademicKind,
    raw: unknown,
    patch = false
  ): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad();
    const b = raw as Record<string, unknown>;
    const allowed =
      kind === 'subjects'
        ? ['name', 'description', 'gradeCeiling']
        : ['name', 'yearsToComplete', ...(!patch ? ['subjectIds'] : [])];
    if (!Object.keys(b).length || Object.keys(b).some(k => !allowed.includes(k)))
      return bad();
    if (
      (!patch || b.name !== undefined) &&
      (typeof b.name !== 'string' || b.name.length < 1 || b.name.length > 160)
    )
      return bad();
    if (
      kind === 'subjects' &&
      (!patch || b.description !== undefined) &&
      (typeof b.description !== 'string' || b.description.length > 1000)
    )
      return bad();
    if (
      kind === 'subjects' &&
      'gradeCeiling' in b &&
      !isAcademicScaleMaximum(b.gradeCeiling)
    )
      throw new AcademicError(
        ErrorKindEnum.VALIDATION,
        'ACADEMIC_SCALE_INVALID',
        'O teto deve ser positivo e ter até duas casas decimais.'
      );
    if (
      kind === 'curricula' &&
      (!patch || b.yearsToComplete !== undefined) &&
      (typeof b.yearsToComplete !== 'number' ||
        !Number.isInteger(b.yearsToComplete) ||
        b.yearsToComplete < 1 ||
        b.yearsToComplete > 20)
    )
      return bad();
    if (
      b.subjectIds !== undefined &&
      (!Array.isArray(b.subjectIds) ||
        b.subjectIds.some(id => typeof id !== 'string' || !validId(id)) ||
        new Set(b.subjectIds).size !== b.subjectIds.length)
    )
      return bad();
    return b;
  }
  private match(version: number, header: unknown): void {
    if (typeof header !== 'string' || !/^"[1-9][0-9]*"$/.test(header)) bad();
    if (header !== '"' + version + '"')
      throw new AcademicError(
        ErrorKindEnum.CONFLICT,
        'VERSION_CONFLICT',
        'Versão desatualizada. Consulte novamente.'
      );
  }
  async get(t: TokenData, kind: AcademicKind, id: string): Promise<Envelope> {
    return this.unitOfWork.read(async () => {
      await this.authorize(t, kind, false);
      return this.envelope(t, kind, await this.find(t, kind, id));
    });
  }
  async list(t: TokenData, kind: AcademicKind, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      await this.authorize(t, kind, false);
      if (
        Object.keys(query).some(k => !['page[size]', 'page[after]', 'state'].includes(k))
      )
        bad();
      const sizeRaw = query['page[size]'] ?? '25';
      if (typeof sizeRaw !== 'string' || !/^[1-9][0-9]*$/.test(sizeRaw)) bad();
      const size = Number(sizeRaw);
      if (size > 100) bad();
      const state = query.state;
      if (
        state !== undefined &&
        (typeof state !== 'string' || !['active', 'inactive', 'pending'].includes(state))
      )
        bad();
      const scope = createHmac('sha256', this.cursorSecret)
        .update(JSON.stringify([t.masterId, t.email, t.role, kind, state ?? null]))
        .digest('base64url');
      let after: string | undefined;
      const cursor = query['page[after]'];
      if (cursor !== undefined) {
        if (typeof cursor !== 'string' || cursor.length > 512) bad();
        try {
          const [payload, signature, extra] = (cursor as string).split('.');
          if (
            extra ||
            createHmac('sha256', this.cursorSecret)
              .update(payload)
              .digest('base64url') !== signature
          )
            return bad();
          const parsed: unknown = JSON.parse(
            Buffer.from(payload, 'base64url').toString()
          );
          if (
            !Array.isArray(parsed) ||
            parsed[0] !== scope ||
            typeof parsed[1] !== 'string'
          )
            return bad();
          after = parsed[1];
        } catch {
          return bad();
        }
      }
      const all = (await this.repo(kind).findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0))
        .filter(e => state === undefined || e.state === state)
        .sort((a, b) => a.id.value.localeCompare(b.id.value));
      if (after && !all.some(e => e.id.value === after)) bad();
      const remaining = all.filter(e => !after || e.id.value.localeCompare(after) > 0);
      const data = remaining.slice(0, size).map(e => this.data(t, kind, e));
      let next: string | null = null;
      if (remaining.length > size) {
        const payload = Buffer.from(
          JSON.stringify([scope, data[data.length - 1].id])
        ).toString('base64url');
        next =
          payload +
          '.' +
          createHmac('sha256', this.cursorSecret).update(payload).digest('base64url');
      }
      return { data, page: { next } };
    });
  }
  async create(
    t: TokenData,
    kind: AcademicKind,
    raw: unknown,
    key: unknown
  ): Promise<Envelope> {
    return this.unitOfWork.write(async () => {
      await this.authorize(t, kind, true);
      const b = this.input(kind, raw);
      if (typeof key !== 'string' || key.length < 16 || key.length > 128) return bad();
      const fingerprint = JSON.stringify(
        Object.keys(b)
          .sort()
          .map(k => [k, b[k]])
      );
      const scope = JSON.stringify([t.masterId, t.email, t.role, kind, key]);
      const previous = this.replays.find(scope);
      if (previous && previous.expires > Date.now()) {
        if (previous.fingerprint !== fingerprint)
          throw new AcademicError(
            ErrorKindEnum.CONFLICT,
            'IDEMPOTENCY_CONFLICT',
            'Chave já utilizada com outro pedido.'
          );
        return structuredClone(previous.result);
      }
      const { entity } =
        kind === 'subjects'
          ? await this.mutations.createSubject(t, {
              name: b.name as string,
              description: b.description as string,
              gradeCeiling: b.gradeCeiling as string | undefined,
            })
          : await this.mutations.createCurriculum(t, {
              name: b.name as string,
              yearsToComplete: b.yearsToComplete as number,
              subjectsList: (b.subjectIds ?? []) as string[],
            });
      const result = this.envelope(t, kind, entity);
      this.replays.save(scope, {
        fingerprint,
        result: structuredClone(result),
        expires: Date.now() + 86400000,
      });
      return result;
    });
  }
  private linked(context: TokenData, kind: AcademicKind, id: string): boolean {
    return kind === 'curricula' && !!this.state?.findStructure(context.masterId, id);
  }

  private bumpAffectedOfferingVersions(context: TokenData, curriculumId: string): void {
    if (!this.state) return;
    const affected = this.state
      .listOfferings(context.masterId)
      .filter(offering => offering.curriculumId === curriculumId);
    if (affected.some(offering => offering.state === 'concluded'))
      throw new AcademicError(
        ErrorKindEnum.CONFLICT,
        'OFFERING_CONCLUDED',
        'A realização concluída permanece preservada.'
      );
    for (const offering of affected)
      this.state.saveOffering(context.masterId, {
        ...offering,
        version: offering.version + 1,
      });
  }

  private publishCurriculum<
    T extends Awaited<ReturnType<AcademicReceiptCommand['apply']>>['result'],
  >(
    context: TokenData,
    curriculumId: string,
    command: {
      operationId: string;
      method: AcademicReceiptCommand['address']['method'];
      payload: AcademicReceiptCommand['payload'];
      match: unknown;
      key: unknown;
      subjectId?: string;
      apply: () => Promise<T>;
    }
  ) {
    const subjectId = command.subjectId;
    return this.operations!.publish(context, {
      ...command,
      path:
        '/api/v1/curricula/' + curriculumId + (subjectId ? '/subjects/' + subjectId : ''),
      authorize: async active => {
        await this.authorize(active, 'curricula', true);
        await this.find(active, 'curricula', curriculumId);
        if (subjectId) await this.find(active, 'subjects', subjectId);
      },
      apply: async () => ({
        resourceIds: subjectId ? [curriculumId, subjectId] : [curriculumId],
        result: await command.apply(),
      }),
    });
  }
  async patch(
    t: TokenData,
    kind: AcademicKind,
    id: string,
    raw: unknown,
    match: unknown,
    key?: unknown
  ): Promise<Envelope & { receiptId?: string }> {
    return this.unitOfWork.write(async () => {
      await this.authorize(t, kind, true);
      const b = this.input(kind, raw, true);
      const entity = await this.find(t, kind, id);
      const apply = async () => {
        this.match(this.repo(kind).version(t.masterId, id), match);
        if (entity instanceof Subject)
          await this.mutations.updateSubject(
            t,
            entity,
            {
              name: b.name as string | undefined,
              description: b.description as string | undefined,
              gradeCeiling: b.gradeCeiling as string | undefined,
            },
            false
          );
        else {
          this.bumpAffectedOfferingVersions(t, id);
          await this.mutations.updateCurriculum(
            t,
            entity,
            {
              name: b.name as string | undefined,
              yearsToComplete: b.yearsToComplete as number | undefined,
            },
            false
          );
        }
        return this.data(t, kind, entity);
      };
      if (!this.linked(t, kind, id)) {
        const data = await apply();
        return { data, meta: { version: data.version } };
      }
      const { data, receiptId } = await this.publishCurriculum(t, id, {
        operationId: 'updateCurriculum',
        method: 'PATCH',
        payload: b as AcademicReceiptCommand['payload'],
        match,
        key,
        apply,
      });
      return { data, meta: { version: data.version }, receiptId };
    });
  }
  async deactivate(
    t: TokenData,
    kind: AcademicKind,
    id: string,
    match: unknown,
    key?: unknown
  ): Promise<{ receiptId?: string } | void> {
    return this.unitOfWork.write(async () => {
      await this.authorize(t, kind, true);
      const entity = await this.find(t, kind, id);
      const apply = async () => {
        this.match(this.repo(kind).version(t.masterId, id), match);
        if (entity instanceof Subject) {
          await this.mutations.deactivateSubject(t, entity);
        } else {
          if (entity.isActive) this.bumpAffectedOfferingVersions(t, id);
          await this.mutations.deactivateCurriculum(t, entity, false);
        }
        return this.data(t, kind, entity);
      };
      if (!this.linked(t, kind, id)) {
        await apply();
        return;
      }
      const receipt = await this.publishCurriculum(t, id, {
        operationId: 'deactivateCurriculum',
        method: 'DELETE',
        payload: null,
        match,
        key,
        apply,
      });
      return { receiptId: receipt.receiptId };
    });
  }
  async associate(
    t: TokenData,
    curriculumId: string,
    subjectId: string,
    match: unknown,
    remove = false,
    key?: unknown
  ): Promise<{ receiptId?: string } | void> {
    return this.unitOfWork.write(async () => {
      await this.authorize(t, 'curricula', true);
      const curriculum = (await this.find(t, 'curricula', curriculumId)) as Curriculum;
      await this.find(t, 'subjects', subjectId);
      const apply = async () => {
        this.match(this.curricula.version(t.masterId, curriculumId), match);
        await this.mutations.changeSubjects(t, curriculum, [subjectId], remove, true);
        return this.data(t, 'curricula', curriculum);
      };
      if (!this.linked(t, 'curricula', curriculumId)) {
        await apply();
        return;
      }
      const receipt = await this.publishCurriculum(t, curriculumId, {
        operationId: remove ? 'removeSubjectFromCurriculum' : 'addSubjectToCurriculum',
        method: remove ? 'DELETE' : 'PUT',
        payload: null,
        match,
        key,
        subjectId,
        apply,
      });
      return { receiptId: receipt.receiptId };
    });
  }
}
