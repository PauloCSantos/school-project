import { createHmac, randomBytes } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import {
  DisplayReference,
  DisplayReferenceService,
} from '@/modules/@shared/application/services/display-reference.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  FunctionCalledEnum as Action,
  ModulesNameEnum as Module,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { validId } from '@/modules/@shared/utils/validations';
import Schedule from '../../../domain/entity/schedule.entity';
import Lesson from '../../../domain/entity/lesson.entity';
import MemoryScheduleRepository from '../../../infrastructure/repositories/memory-repository/schedule.repository';
import MemoryLessonRepository from '../../../infrastructure/repositories/memory-repository/lesson.repository';
import CurriculumGateway from '@/modules/subject-curriculum-management/application/gateway/curriculum.gateway';
import SubjectGateway from '@/modules/subject-curriculum-management/application/gateway/subject.gateway';

export class ScheduleHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
const bad = (): never => {
  throw new ScheduleHttpError(400, 'BAD_REQUEST', 'Pedido inválido.');
};
const missing = (): never => {
  throw new ScheduleHttpError(404, 'NOT_FOUND', 'Recurso não encontrado.');
};
const forbidden = (): never => {
  throw new ScheduleHttpError(403, 'FORBIDDEN', 'Ação não permitida.');
};
const ineligible = (): never => {
  throw new ScheduleHttpError(
    422,
    'INELIGIBLE_LESSON',
    'Aula ou currículo inelegível para esta grade.'
  );
};
type Data = {
  id: string;
  studentId: string;
  student: DisplayReference;
  curriculumId: string;
  lessonIds: string[];
  state: string;
  version: number;
};
type Envelope = { data: Data; meta: { version: number } };
type Retry = { fingerprint: string; result: Envelope; expires: number };
type Write = { studentId: string; curriculumId: string; lessonIds?: string[] };

/** Coordinates the student's own enrollment in one shared candidate, never through lesson administration. */
export class CanonicalScheduleService {
  private readonly cursorSecret = randomBytes(32);
  constructor(
    private readonly database: MemoryDatabase,
    private readonly schedules: MemoryScheduleRepository,
    private readonly lessons: MemoryLessonRepository,
    private readonly curricula: CurriculumGateway,
    private readonly subjects: SubjectGateway,
    private readonly policies: PoliciesService,
    private readonly clock: () => Date = () => new Date(),
    private readonly display = new DisplayReferenceService(database)
  ) {}
  private id(value: unknown): string {
    if (typeof value !== 'string' || !validId(value)) return bad();
    return value;
  }
  private object(raw: unknown): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad();
    return raw as Record<string, unknown>;
  }
  private input(raw: unknown, patch = false): Partial<Write> {
    const b = this.object(raw),
      fields = patch ? ['curriculumId'] : ['studentId', 'curriculumId', 'lessonIds'];
    if (!Object.keys(b).length || Object.keys(b).some(k => !fields.includes(k)))
      return bad();
    if (!patch) this.id(b.studentId);
    this.id(b.curriculumId);
    if (
      b.lessonIds !== undefined &&
      (!Array.isArray(b.lessonIds) ||
        b.lessonIds.some(id => typeof id !== 'string' || !validId(id)) ||
        new Set(b.lessonIds).size !== b.lessonIds.length)
    )
      bad();
    return b as Partial<Write>;
  }
  private manager(t: TokenData): void {
    if (!['master', 'administrator'].includes(t.role)) forbidden();
  }
  private async authorize(
    t: TokenData,
    action: Action,
    input: Record<string, unknown> = {}
  ): Promise<void> {
    if (input.id !== undefined) this.id(input.id);
    await this.policies.verifyPolicies(Module.SCHEDULE, action, t);
    await this.policies.authorizeResource(Module.SCHEDULE, action, input, t);
  }
  private async find(t: TokenData, id: string): Promise<Schedule> {
    this.id(id);
    return (await this.schedules.find(t.masterId, id)) ?? missing();
  }
  private async envelope(t: TokenData, e: Schedule): Promise<Envelope> {
    const scoped = await this.policies.scopeOutput(
      Module.SCHEDULE,
      { lessonsList: [...e.lessonsList] },
      t
    );
    const version = this.schedules.version(t.masterId, e.id.value);
    return {
      data: {
        id: e.id.value,
        studentId: e.student,
        student: this.display.profiles(t.masterId, RoleUsersEnum.STUDENT, [e.student])[0],
        curriculumId: e.curriculum,
        lessonIds: scoped.lessonsList,
        state: e.state,
        version,
      },
      meta: { version },
    };
  }
  private match(t: TokenData, id: string, header: unknown): void {
    if (typeof header !== 'string' || !/^"[1-9][0-9]*"$/.test(header)) bad();
    if (header !== '"' + this.schedules.version(t.masterId, id) + '"')
      throw new ScheduleHttpError(
        409,
        'VERSION_CONFLICT',
        'Versão desatualizada. Consulte novamente.'
      );
  }
  private period() {
    const now = this.clock();
    return {
      year: now.getUTCFullYear(),
      semester: (now.getUTCMonth() < 6 ? 1 : 2) as 1 | 2,
    };
  }
  private async curriculum(t: TokenData, e: Schedule) {
    const c = await this.curricula.find(t.masterId, e.curriculum);
    if (!c) return missing();
    if (c.state !== 'active' || e.state !== 'active') return ineligible();
    // Also revalidate the profile and membership at enrollment/list time, not only the token's identity.
    await this.policies.authorizeResource(
      Module.SCHEDULE,
      Action.FIND,
      { id: e.id.value, student: e.student },
      t
    );
    return c;
  }
  private async validateFinal(t: TokenData, e: Schedule): Promise<void> {
    await this.authorize(t, Action.UPDATE, {
      id: e.id.value,
      curriculum: e.curriculum,
      student: e.student,
      lessonsList: e.lessonsList,
    });
    await this.validateCurriculumCombination(t, e);
  }
  private async validateCurriculumCombination(t: TokenData, e: Schedule): Promise<void> {
    const c = await this.curriculum(t, e);
    for (const id of e.lessonsList) {
      const lesson = await this.lessons.find(t.masterId, id);
      if (!lesson) missing();
      const subject = await this.subjects.find(t.masterId, lesson!.subject);
      if (!subject) missing();
      if (
        lesson!.state !== 'active' ||
        subject!.state !== 'active' ||
        !c.subjectList.includes(lesson!.subject)
      )
        ineligible();
    }
  }
  private async eligible(
    t: TokenData,
    e: Schedule,
    lesson: Lesson,
    semester: number
  ): Promise<boolean> {
    const c = await this.curricula.find(t.masterId, e.curriculum);
    const subject = await this.subjects.find(t.masterId, lesson.subject);
    return (
      !!c &&
      c.state === 'active' &&
      e.state === 'active' &&
      !!subject &&
      subject.state === 'active' &&
      c.subjectList.includes(lesson.subject) &&
      lesson.state === 'active' &&
      lesson.semester === semester
    );
  }
  private paginate<T extends { id: string }>(
    t: TokenData,
    query: Record<string, unknown>,
    all: T[],
    filter: unknown
  ) {
    if (Object.keys(query).some(k => !['page[size]', 'page[after]'].includes(k))) bad();
    const raw = query['page[size]'] ?? '25';
    if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw) || Number(raw) > 100) bad();
    const size = Number(raw);
    const scope = createHmac('sha256', this.cursorSecret)
      .update(JSON.stringify([t.masterId, t.email, t.role, filter]))
      .digest('base64url');
    let after: string | undefined;
    const cursor = query['page[after]'];
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || cursor.length > 512) return bad();
      try {
        const [payload, signature, extra] = cursor.split('.');
        if (
          extra ||
          createHmac('sha256', this.cursorSecret).update(payload).digest('base64url') !==
            signature
        )
          return bad();
        const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString());
        if (
          !Array.isArray(parsed) ||
          parsed.length !== 2 ||
          parsed[0] !== scope ||
          typeof parsed[1] !== 'string' ||
          !validId(parsed[1])
        )
          return bad();
        after = parsed[1];
      } catch {
        return bad();
      }
    }
    // Keyset boundary stays valid if its lesson was enrolled after the previous page.
    const remaining = all
      .sort((a, b) => a.id.localeCompare(b.id))
      .filter(e => !after || e.id.localeCompare(after) > 0);
    const data = remaining.slice(0, size);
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
  async list(t: TokenData, query: Record<string, unknown>) {
    return this.database.read(async () => {
      await this.authorize(t, Action.FIND_ALL);
      const all: Schedule[] = await this.policies.scopeResources(
        Module.SCHEDULE,
        await this.schedules.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0),
        t
      );
      return this.paginate(
        t,
        query,
        await Promise.all(all.map(async e => (await this.envelope(t, e)).data)),
        'schedules'
      );
    });
  }
  async get(t: TokenData, id: string): Promise<Envelope> {
    return this.database.read(async () => {
      await this.authorize(t, Action.FIND, { id });
      return this.envelope(t, await this.find(t, id));
    });
  }
  async listEligible(t: TokenData, id: string, query: Record<string, unknown>) {
    return this.database.read(async () => {
      if (!['master', 'administrator', 'student'].includes(t.role)) forbidden();
      await this.authorize(t, Action.FIND, { id });
      const e = await this.find(t, id);
      await this.curriculum(t, e);
      const period = this.period();
      const all = await this.lessons.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0);
      const eligible: Lesson[] = [];
      for (const l of all)
        if (
          !e.lessonsList.includes(l.id.value) &&
          (await this.eligible(t, e, l, period.semester))
        )
          eligible.push(l);
      const page = this.paginate(
        t,
        query,
        eligible.map(l => ({
          id: l.id.value,
          name: l.name,
          subjectId: l.subject,
          teacherId: l.teacher,
          semester: l.semester,
          durationMinutes: l.duration,
          meetings: l.meetings,
        })),
        ['eligible', id, e.curriculum, period]
      );
      const teachers = this.display.profiles(
        t.masterId,
        RoleUsersEnum.TEACHER,
        page.data.map(l => l.teacherId)
      );
      return {
        ...page,
        data: page.data.map((l, index) => ({ ...l, teacher: teachers[index] })),
        period,
      };
    });
  }
  async create(t: TokenData, raw: unknown, key: unknown): Promise<Envelope> {
    return this.database.write(async () => {
      this.manager(t);
      const b = this.input(raw) as Write;
      await this.policies.verifyPolicies(Module.SCHEDULE, Action.CREATE, t);
      if (typeof key !== 'string' || key.length < 16 || key.length > 128) return bad();
      const fingerprint = JSON.stringify([
        b.studentId,
        b.curriculumId,
        b.lessonIds ?? [],
      ]);
      const retries = this.database.collection<Map<string, Retry>>(
        'schedule.retries',
        () => new Map()
      );
      const scope = JSON.stringify([t.masterId, t.email, t.role, key]);
      const previous = retries.get(scope);
      if (previous && previous.expires > this.clock().getTime()) {
        if (previous.fingerprint !== fingerprint)
          throw new ScheduleHttpError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Chave já utilizada com outro pedido.'
          );
        await this.authorize(t, Action.FIND, { id: previous.result.data.id });
        return structuredClone(previous.result);
      }
      await this.authorize(t, Action.CREATE, {
        student: b.studentId,
        curriculum: b.curriculumId,
        lessonsList: b.lessonIds ?? [],
      });
      const e = new Schedule({
        student: b.studentId,
        curriculum: b.curriculumId,
        lessonsList: [...(b.lessonIds ?? [])],
      });
      // Validate the final combination before publishing; CREATE has no stored schedule to authorize by ID.
      const c = await this.curricula.find(t.masterId, e.curriculum);
      if (!c) missing();
      for (const id of e.lessonsList) {
        const l = await this.lessons.find(t.masterId, id);
        if (!l) missing();
        const subject = await this.subjects.find(t.masterId, l!.subject);
        if (!subject) missing();
        if (
          c!.state !== 'active' ||
          l!.state !== 'active' ||
          subject!.state !== 'active' ||
          !c!.subjectList.includes(l!.subject)
        )
          ineligible();
      }
      await this.schedules.create(t.masterId, e);
      const result = await this.envelope(t, e);
      retries.set(scope, {
        fingerprint,
        result: structuredClone(result),
        expires: this.clock().getTime() + 86400000,
      });
      return result;
    });
  }
  async patch(t: TokenData, id: string, raw: unknown, match: unknown): Promise<Envelope> {
    return this.database.write(async () => {
      this.manager(t);
      const b = this.input(raw, true);
      await this.authorize(t, Action.UPDATE, { id });
      const e = await this.find(t, id);
      this.match(t, id, match);
      const changed = e.curriculum !== b.curriculumId;
      e.curriculum = b.curriculumId!;
      await this.validateFinal(t, e);
      if (changed) await this.schedules.update(t.masterId, e);
      return this.envelope(t, e);
    });
  }
  async deactivate(t: TokenData, id: string, match: unknown): Promise<void> {
    return this.database.write(async () => {
      this.manager(t);
      await this.authorize(t, Action.DELETE, { id });
      const e = await this.find(t, id);
      this.match(t, id, match);
      if (e.state === 'inactive') return;
      e.deactivate();
      await this.schedules.delete(t.masterId, e);
    });
  }
  async lesson(
    t: TokenData,
    id: string,
    lessonId: string,
    match: unknown,
    remove: boolean
  ): Promise<void> {
    return this.database.write(async () => {
      this.id(lessonId);
      if (remove || t.role !== 'student') this.manager(t);
      // Read authority for students is deliberately not generic schedule/lesson edit authority.
      await this.authorize(
        t,
        t.role === 'student' ? Action.FIND : remove ? Action.REMOVE : Action.ADD,
        { id }
      );
      const e = await this.find(t, id);
      this.match(t, id, match);
      const exists = e.lessonsList.includes(lessonId);
      if (remove) {
        if (!exists) return;
        e.removeLesson(lessonId);
        await this.schedules.update(t.masterId, e);
        return;
      }
      const l = (await this.lessons.find(t.masterId, lessonId)) ?? missing();
      if (t.role === 'student') {
        if (!(await this.eligible(t, e, l, this.period().semester))) ineligible();
        if (!exists) e.addLesson(lessonId);
        // Validate every retained lesson without granting generic UPDATE authority to the student.
        await this.validateCurriculumCombination(t, e);
        // Publication of grade and participant is one shared MemoryDatabase.write.
        if (!exists) await this.schedules.update(t.masterId, e);
        if (!l.studentsList.includes(e.student)) {
          l.addStudent(e.student);
          await this.lessons.update(t.masterId, lessonId, l);
        }
      } else {
        if (!exists) e.addLesson(lessonId);
        await this.validateFinal(t, e);
        if (!exists) await this.schedules.update(t.masterId, e);
      }
    });
  }
}
