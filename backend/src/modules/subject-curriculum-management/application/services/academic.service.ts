import { ModulesNameEnum, FunctionCalledEnum } from '@/modules/@shared/enums/enums';
import { createHmac, randomBytes } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import Subject from '../../domain/entity/subject.entity';
import Curriculum from '../../domain/entity/curriculum.entity';
import MemorySubjectRepository from '../../infrastructure/repositories/memory-repository/subject.repository';
import MemoryCurriculumRepository from '../../infrastructure/repositories/memory-repository/curriculum.repository';
import { validId } from '@/modules/@shared/utils/validations';

export class AcademicError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
export type AcademicKind = 'subjects' | 'curricula';
type Entity = Subject | Curriculum;
type Data = {
  id: string;
  name: string;
  state: string;
  version: number;
  description?: string;
  yearsToComplete?: number;
  subjectIds?: string[];
};
type Envelope = { data: Data; meta: { version: number } };
type Retry = { fingerprint: string; result: Envelope; expires: number };
const bad = (): never => {
  throw new AcademicError(400, 'BAD_REQUEST', 'Pedido inválido.');
};
const missing = (): never => {
  throw new AcademicError(404, 'NOT_FOUND', 'Recurso não encontrado.');
};
const inactive = (): never => {
  throw new AcademicError(
    422,
    'INACTIVE_REFERENCE',
    'Nova associação exige registros ativos.'
  );
};

/** All adapters share these repositories and the same snapshot/publication coordinator. */
export class AcademicService {
  private readonly cursorSecret = randomBytes(32);
  constructor(
    private readonly database: MemoryDatabase,
    private readonly subjects: MemorySubjectRepository,
    private readonly curricula: MemoryCurriculumRepository,
    private readonly policies: PoliciesService
  ) {}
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
    return {
      id: e.id.value,
      name: e.name,
      state: e.state,
      version: this.repo(kind).version(t.masterId, e.id.value),
      ...(e instanceof Subject
        ? { description: e.description }
        : { yearsToComplete: e.yearsToComplete, subjectIds: [...e.subjectList] }),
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
        ? ['name', 'description']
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
        409,
        'VERSION_CONFLICT',
        'Versão desatualizada. Consulte novamente.'
      );
  }
  async get(t: TokenData, kind: AcademicKind, id: string): Promise<Envelope> {
    await this.authorize(t, kind, false);
    return this.envelope(t, kind, await this.find(t, kind, id));
  }
  async list(t: TokenData, kind: AcademicKind, query: Record<string, unknown>) {
    await this.authorize(t, kind, false);
    if (Object.keys(query).some(k => !['page[size]', 'page[after]', 'state'].includes(k)))
      bad();
    const sizeRaw = query['page[size]'] ?? '25';
    if (typeof sizeRaw !== 'string' || !/^[1-9][0-9]*$/.test(sizeRaw)) bad();
    const size = Number(sizeRaw);
    if (size > 100) bad();
    const state = query.state;
    if (state !== undefined && !['active', 'inactive', 'pending'].includes(String(state)))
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
          createHmac('sha256', this.cursorSecret).update(payload).digest('base64url') !==
            signature
        )
          return bad();
        const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString());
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
  }
  async create(
    t: TokenData,
    kind: AcademicKind,
    raw: unknown,
    key: unknown
  ): Promise<Envelope> {
    return this.database.write(async () => {
      await this.authorize(t, kind, true);
      const b = this.input(kind, raw);
      if (typeof key !== 'string' || key.length < 16 || key.length > 128) return bad();
      const fingerprint = JSON.stringify(
        Object.keys(b)
          .sort()
          .map(k => [k, b[k]])
      );
      const retries = this.database.collection<Map<string, Retry>>(
        'academic.retries',
        () => new Map()
      );
      const scope = JSON.stringify([t.masterId, t.email, t.role, kind, key]);
      const previous = retries.get(scope);
      if (previous && previous.expires > Date.now()) {
        if (previous.fingerprint !== fingerprint)
          throw new AcademicError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Chave já utilizada com outro pedido.'
          );
        return structuredClone(previous.result);
      }
      let entity: Entity;
      if (kind === 'subjects') {
        entity = new Subject({
          name: b.name as string,
          description: b.description as string,
        });
        await this.subjects.create(t.masterId, entity);
      } else {
        const ids = (b.subjectIds ?? []) as string[];
        for (const id of ids)
          if ((await this.find(t, 'subjects', id)).state !== 'active') inactive();
        entity = new Curriculum({
          name: b.name as string,
          yearsToComplete: b.yearsToComplete as number,
          subjectsList: [...ids],
        });
        await this.curricula.create(t.masterId, entity);
      }
      const result = this.envelope(t, kind, entity);
      retries.set(scope, {
        fingerprint,
        result: structuredClone(result),
        expires: Date.now() + 86400000,
      });
      return result;
    });
  }
  async patch(
    t: TokenData,
    kind: AcademicKind,
    id: string,
    raw: unknown,
    match: unknown
  ): Promise<Envelope> {
    return this.database.write(async () => {
      await this.authorize(t, kind, true);
      const b = this.input(kind, raw, true);
      const e = await this.find(t, kind, id);
      this.match(this.repo(kind).version(t.masterId, id), match);
      if (b.name !== undefined) e.name = b.name as string;
      if (e instanceof Subject) {
        if (b.description !== undefined) e.description = b.description as string;
        await this.subjects.update(t.masterId, e);
      } else {
        if (b.yearsToComplete !== undefined) e.year = b.yearsToComplete as number;
        await this.curricula.update(t.masterId, e);
      }
      return this.envelope(t, kind, e);
    });
  }
  async deactivate(
    t: TokenData,
    kind: AcademicKind,
    id: string,
    match: unknown
  ): Promise<void> {
    return this.database.write(async () => {
      await this.authorize(t, kind, true);
      const e = await this.find(t, kind, id);
      this.match(this.repo(kind).version(t.masterId, id), match);
      if (!e.isActive) return;
      e.deactivate();
      if (e instanceof Subject) await this.subjects.delete(t.masterId, e);
      else await this.curricula.delete(t.masterId, e);
    });
  }
  async associate(
    t: TokenData,
    curriculumId: string,
    subjectId: string,
    match: unknown,
    remove = false
  ): Promise<void> {
    return this.database.write(async () => {
      await this.authorize(t, 'curricula', true);
      const c = (await this.find(t, 'curricula', curriculumId)) as Curriculum;
      const s = await this.find(t, 'subjects', subjectId);
      this.match(this.curricula.version(t.masterId, curriculumId), match);
      const exists = c.subjectList.includes(subjectId);
      if (remove ? !exists : exists) return;
      if (!remove && (c.state !== 'active' || s.state !== 'active')) inactive();
      if (remove) c.removeSubject(subjectId);
      else c.addSubject(subjectId);
      await this.curricula.update(t.masterId, c);
    });
  }
}
