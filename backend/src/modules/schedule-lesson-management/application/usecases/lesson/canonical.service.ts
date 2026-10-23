import {
  DisplayReference,
  DisplayReferenceService,
} from '@/modules/@shared/application/services/display-reference.service';
import { createHmac, randomBytes, randomUUID } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  FunctionCalledEnum as Action,
  ModulesNameEnum as Module,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { validId } from '@/modules/@shared/utils/validations';
import Lesson, {
  LessonMeeting,
  MEETING_WEEKDAYS,
  MeetingWeekday,
} from '../../../domain/entity/lesson.entity';
import MemoryLessonRepository from '../../../infrastructure/repositories/memory-repository/lesson.repository';
import { LessonTeacherCoordinator } from './teacher-coordinator';

export class LessonHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
const bad = (): never => {
  throw new LessonHttpError(400, 'BAD_REQUEST', 'Pedido inválido.');
};
const missing = (): never => {
  throw new LessonHttpError(404, 'NOT_FOUND', 'Recurso não encontrado.');
};
const conflict = (): never => {
  throw new LessonHttpError(
    409,
    'VERSION_CONFLICT',
    'Versão desatualizada. Consulte novamente.'
  );
};
type MeetingWrite = Omit<LessonMeeting, 'id'>;
type Write = {
  name: string;
  durationMinutes: number;
  teacherId: string;
  subjectId: string;
  semester: 1 | 2;
  studentIds?: string[];
  meetings?: MeetingWrite[];
};
type Data = {
  id: string;
  name: string;
  durationMinutes: number;
  teacherId: string;
  teacher: DisplayReference;
  subjectId: string;
  semester: 1 | 2;
  studentIds: string[];
  students: DisplayReference[];
  meetings: LessonMeeting[];
  state: string;
  version: number;
};
type Envelope = { data: Data; meta: { version: number } };
type MeetingEnvelope = { data: LessonMeeting };
type Retry = { fingerprint: string; result: Envelope | MeetingEnvelope; expires: number };

/** Canonical application boundary. All references, authority and versions resolve in the shared candidate. */
export class CanonicalLessonService {
  private readonly cursorSecret = randomBytes(32);
  constructor(
    private readonly database: MemoryDatabase,
    private readonly lessons: MemoryLessonRepository,
    private readonly policies: PoliciesService,
    private readonly coordinator?: LessonTeacherCoordinator,
    private readonly display = new DisplayReferenceService(database)
  ) {}
  private async authorize(
    t: TokenData,
    action: Action,
    input: Record<string, unknown> = {}
  ): Promise<void> {
    if (input.id !== undefined && (typeof input.id !== 'string' || !validId(input.id)))
      bad();
    await this.policies.verifyPolicies(Module.LESSON, action, t);
    await this.policies.authorizeResource(Module.LESSON, action, input, t);
  }
  private async find(t: TokenData, id: string): Promise<Lesson> {
    if (!validId(id)) bad();
    return (await this.lessons.find(t.masterId, id)) ?? missing();
  }
  private data(t: TokenData, e: Lesson): Omit<Data, 'teacher' | 'students'> {
    return {
      id: e.id.value,
      name: e.name,
      durationMinutes: e.duration,
      teacherId: e.teacher,
      subjectId: e.subject,
      semester: e.semester,
      studentIds: [...e.studentsList],
      meetings: e.meetings,
      state: e.state,
      version: this.lessons.version(t.masterId, e.id.value),
    };
  }
  private async envelope(t: TokenData, e: Lesson): Promise<Envelope> {
    const data = await this.policies.scopeOutput(
      Module.LESSON,
      { ...this.data(t, e), studentsList: [...e.studentsList] },
      t
    );
    const { studentsList, ...rest } = data;
    return {
      data: {
        ...rest,
        studentIds: studentsList,
        teacher: this.display.profiles(t.masterId, RoleUsersEnum.TEACHER, [
          rest.teacherId,
        ])[0],
        students: this.display.profiles(t.masterId, RoleUsersEnum.STUDENT, studentsList),
      },
      meta: { version: rest.version },
    };
  }
  private object(raw: unknown): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad();
    return raw as Record<string, unknown>;
  }
  private meeting(raw: unknown): MeetingWrite {
    const b = this.object(raw);
    if (
      Object.keys(b).some(k => !['weekday', 'startTime'].includes(k)) ||
      typeof b.weekday !== 'string' ||
      !MEETING_WEEKDAYS.includes(b.weekday as MeetingWeekday) ||
      typeof b.startTime !== 'string' ||
      !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(b.startTime)
    )
      return bad();
    return { weekday: b.weekday as MeetingWeekday, startTime: b.startTime };
  }
  private input(raw: unknown, patch = false): Partial<Write> {
    const b = this.object(raw);
    const fields = ['name', 'durationMinutes', 'teacherId', 'subjectId', 'semester'];
    if (!patch) fields.push('studentIds', 'meetings');
    if (!Object.keys(b).length || Object.keys(b).some(k => !fields.includes(k)))
      return bad();
    for (const field of ['teacherId', 'subjectId'])
      if (
        (!patch || b[field] !== undefined) &&
        (typeof b[field] !== 'string' || !validId(b[field] as string))
      )
        bad();
    if (
      (!patch || b.name !== undefined) &&
      (typeof b.name !== 'string' || !b.name.trim().length || b.name.length > 160)
    )
      bad();
    if (
      (!patch || b.durationMinutes !== undefined) &&
      (typeof b.durationMinutes !== 'number' ||
        !Number.isInteger(b.durationMinutes) ||
        b.durationMinutes < 1 ||
        b.durationMinutes > 1440)
    )
      bad();
    if ((!patch || b.semester !== undefined) && b.semester !== 1 && b.semester !== 2)
      bad();
    if (
      b.studentIds !== undefined &&
      (!Array.isArray(b.studentIds) ||
        b.studentIds.some(id => typeof id !== 'string' || !validId(id)) ||
        new Set(b.studentIds).size !== b.studentIds.length)
    )
      bad();
    if (b.meetings !== undefined) {
      if (!Array.isArray(b.meetings)) return bad();
      const meetings = b.meetings.map(m => this.meeting(m));
      if (
        new Set(meetings.map(m => JSON.stringify([m.weekday, m.startTime]))).size !==
        meetings.length
      )
        throw new LessonHttpError(409, 'DUPLICATE_MEETING', 'Encontro já existe.');
      return { ...b, meetings } as Partial<Write>;
    }
    return b as Partial<Write>;
  }
  private match(t: TokenData, id: string, header: unknown): void {
    if (typeof header !== 'string' || !/^"[1-9][0-9]*"$/.test(header)) bad();
    if (header !== '"' + this.lessons.version(t.masterId, id) + '"') conflict();
  }
  private async retry<T extends Envelope | MeetingEnvelope>(
    t: TokenData,
    operation: string,
    raw: unknown,
    key: unknown,
    work: () => Promise<T>
  ): Promise<T> {
    if (typeof key !== 'string' || key.length < 16 || key.length > 128) return bad();
    const stable = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(stable)
        : value && typeof value === 'object'
          ? Object.keys(value)
              .sort()
              .map(k => [k, stable((value as Record<string, unknown>)[k])])
          : value;
    const fingerprint = JSON.stringify(stable(raw));
    const retries = this.database.collection<Map<string, Retry>>(
      'lesson.retries',
      () => new Map()
    );
    const scope = JSON.stringify([t.masterId, t.email, t.role, operation, key]);
    const previous = retries.get(scope);
    if (previous && previous.expires > Date.now()) {
      if (previous.fingerprint !== fingerprint)
        throw new LessonHttpError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Chave já utilizada com outro pedido.'
        );
      return structuredClone(previous.result) as T;
    }
    const result = await work();
    retries.set(scope, {
      fingerprint,
      result: structuredClone(result),
      expires: Date.now() + 86400000,
    });
    return result;
  }
  async get(t: TokenData, id: string): Promise<Envelope> {
    return this.database.read(async () => {
      await this.authorize(t, Action.FIND, { id });
      return this.envelope(t, await this.find(t, id));
    });
  }
  async list(t: TokenData, query: Record<string, unknown>) {
    return this.database.read(async () => {
      await this.authorize(t, Action.FIND_ALL);
      if (
        Object.keys(query).some(k => !['page[size]', 'page[after]', 'period'].includes(k))
      )
        bad();
      const sizeRaw = query['page[size]'] ?? '25';
      if (
        typeof sizeRaw !== 'string' ||
        !/^[1-9][0-9]*$/.test(sizeRaw) ||
        Number(sizeRaw) > 100
      )
        bad();
      const size = Number(sizeRaw);
      const period = query.period;
      if (
        period !== undefined &&
        (typeof period !== 'string' || period.length < 1 || period.length > 64)
      )
        bad();
      const scope = createHmac('sha256', this.cursorSecret)
        .update(JSON.stringify([t.masterId, t.email, t.role, period ?? null]))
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
            parsed.length !== 2 ||
            parsed[0] !== scope ||
            typeof parsed[1] !== 'string'
          )
            return bad();
          after = parsed[1];
        } catch {
          return bad();
        }
      }
      const all: Lesson[] = await this.policies.scopeResources(
        Module.LESSON,
        await this.lessons.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0),
        t
      );
      // R1 stores a semester identifier (1/2), not an invented institutional year/calendar.
      const filtered = all
        .filter(e => period === undefined || String(e.semester) === period)
        .sort((a, b) => a.id.value.localeCompare(b.id.value));
      if (after && !filtered.some(e => e.id.value === after)) bad();
      const remaining = filtered.filter(
        e => !after || e.id.value.localeCompare(after) > 0
      );
      const data = await Promise.all(
        remaining.slice(0, size).map(async e => (await this.envelope(t, e)).data)
      );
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
  async create(t: TokenData, raw: unknown, key: unknown): Promise<Envelope> {
    return this.database.write(async () => {
      const b = this.input(raw) as Write;
      await this.authorize(t, Action.CREATE, {
        teacher: b.teacherId,
        subject: b.subjectId,
        studentsList: b.studentIds ?? [],
      });
      return this.retry(t, 'create', b, key, async () => {
        const lesson = new Lesson({
          name: b.name,
          duration: b.durationMinutes,
          teacher: b.teacherId,
          subject: b.subjectId,
          semester: b.semester,
          studentsList: [...(b.studentIds ?? [])],
          days: [],
          times: [],
          meetings: (b.meetings ?? []).map(m => ({ ...m, id: randomUUID() })),
        });
        await this.lessons.create(t.masterId, lesson);
        return this.envelope(t, lesson);
      });
    });
  }
  async patch(t: TokenData, id: string, raw: unknown, match: unknown): Promise<Envelope> {
    return this.database.write(async () => {
      const b = this.input(raw, true);
      await this.authorize(t, Action.UPDATE, {
        id,
        teacher: b.teacherId,
        subject: b.subjectId,
      });
      const previous = await this.find(t, id);
      const next = await this.find(t, id);
      this.match(t, id, match);
      if (b.name !== undefined) next.name = b.name;
      if (b.durationMinutes !== undefined) next.duration = b.durationMinutes;
      if (b.teacherId !== undefined) next.teacher = b.teacherId;
      if (b.subjectId !== undefined) next.subject = b.subjectId;
      if (b.semester !== undefined) next.semester = b.semester;
      if (
        next.name === previous.name &&
        next.duration === previous.duration &&
        next.teacher === previous.teacher &&
        next.subject === previous.subject &&
        next.semester === previous.semester
      )
        return this.envelope(t, previous);
      await this.coordinator?.transfer(t.masterId, previous, next);
      await this.lessons.update(t.masterId, id, next);
      return this.envelope(t, next);
    });
  }
  async deactivate(t: TokenData, id: string, match: unknown): Promise<void> {
    return this.database.write(async () => {
      await this.authorize(t, Action.DELETE, { id });
      const e = await this.find(t, id);
      this.match(t, id, match);
      if (!e.isActive) return;
      e.deactivate();
      await this.lessons.delete(t.masterId, e);
    });
  }
  async student(
    t: TokenData,
    id: string,
    studentId: string,
    match: unknown,
    remove: boolean
  ): Promise<void> {
    return this.database.write(async () => {
      if (!validId(studentId)) bad();
      await this.authorize(t, remove ? Action.REMOVE : Action.ADD, {
        id,
        studentsList: [studentId],
      });
      const e = await this.find(t, id);
      this.match(t, id, match);
      const exists = e.studentsList.includes(studentId);
      if (remove ? !exists : exists) return;
      if (remove) e.removeStudent(studentId);
      else e.addStudent(studentId);
      await this.lessons.update(t.masterId, id, e);
    });
  }
  async addMeeting(
    t: TokenData,
    id: string,
    raw: unknown,
    match: unknown,
    key: unknown
  ): Promise<MeetingEnvelope> {
    return this.database.write(async () => {
      const b = this.meeting(raw);
      await this.authorize(t, Action.ADD, { id });
      return this.retry(t, 'meeting:' + id, b, key, async () => {
        const e = await this.find(t, id);
        this.match(t, id, match);
        const meeting = { ...b, id: randomUUID() };
        e.addMeeting(meeting);
        await this.lessons.update(t.masterId, id, e);
        return { data: meeting };
      });
    });
  }
  async removeMeeting(
    t: TokenData,
    id: string,
    meetingId: string,
    match: unknown
  ): Promise<void> {
    return this.database.write(async () => {
      if (!validId(meetingId)) bad();
      await this.authorize(t, Action.REMOVE, { id });
      const e = await this.find(t, id);
      this.match(t, id, match);
      if (e.removeMeeting(meetingId)) await this.lessons.update(t.masterId, id, e);
    });
  }
}
