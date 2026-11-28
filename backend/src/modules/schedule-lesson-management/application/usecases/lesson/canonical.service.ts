import { LessonCommands } from './lesson.commands';
import type {
  DisplayReference,
  PeopleReferencesFacade,
} from '@/modules/user-management/application/public';
import { createHmac, randomBytes, randomUUID } from 'crypto';
import { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import LessonGateway, { LessonReplayStore } from '../../gateway/lesson.gateway';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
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
import { academicInterval } from '../../../domain/value-object/academic-interval.value-object';

export class LessonError extends AppError {
  constructor(kind: ErrorKindEnum, code: string, message: string) {
    super(kind, code, message);
  }
}
const bad = (): never => {
  throw new LessonError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
};
const missing = (): never => {
  throw new LessonError(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
};
const conflict = (): never => {
  throw new LessonError(
    ErrorKindEnum.CONFLICT,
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
export type Envelope = { data: Data; meta: { version: number } };
type MeetingEnvelope = { data: LessonMeeting };

/** Canonical application boundary. All references, authority and versions resolve in the shared candidate. */
export class CanonicalLessonService {
  private readonly cursorSecret = randomBytes(32);
  private readonly commands: LessonCommands;
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly lessons: LessonGateway & Required<Pick<LessonGateway, 'version'>>,
    private readonly policies: PoliciesService,
    private readonly replays: LessonReplayStore,
    private readonly people: Pick<PeopleReferencesFacade, 'authorizedProfileDisplays'>,
    private readonly requireOpen: (context: TokenData, id: string) => void = () => undefined
  ) {
    this.commands = new LessonCommands(lessons, policies, () => missing());
  }
  async authorize(
    t: TokenData,
    action: Action,
    input: Record<string, unknown> = {}
  ): Promise<void> {
    if (input.id !== undefined && (typeof input.id !== 'string' || !validId(input.id)))
      bad();
    await this.commands.authorize(t, action, input);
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
        teacher: (
          await this.people.authorizedProfileDisplays(t, RoleUsersEnum.TEACHER, [
            rest.teacherId,
          ])
        )[0],
        students: await this.people.authorizedProfileDisplays(
          t,
          RoleUsersEnum.STUDENT,
          studentsList
        ),
      },
      meta: { version: rest.version },
    };
  }
  private object(raw: unknown): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad();
    return raw as Record<string, unknown>;
  }
  meeting(raw: unknown): MeetingWrite {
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
  input(raw: unknown, patch = false): Partial<Write> {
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
        throw new LessonError(
          ErrorKindEnum.CONFLICT,
          'DUPLICATE_MEETING',
          'Encontro já existe.'
        );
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
    const scope = JSON.stringify([t.masterId, t.email, t.role, operation, key]);
    const previous = this.replays.getReplay(scope);
    if (previous && previous.expires > Date.now()) {
      if (previous.fingerprint !== fingerprint)
        throw new LessonError(
          ErrorKindEnum.CONFLICT,
          'IDEMPOTENCY_CONFLICT',
          'Chave já utilizada com outro pedido.'
        );
      return structuredClone(previous.result) as T;
    }
    const result = await work();
    this.replays.saveReplay(scope, {
      fingerprint,
      result: structuredClone(result),
      expires: Date.now() + 86400000,
    });
    return result;
  }
  async get(t: TokenData, id: string): Promise<Envelope> {
    return this.unitOfWork.read(async () => {
      await this.authorize(t, Action.FIND, { id });
      return this.envelope(t, await this.find(t, id));
    });
  }
  async list(t: TokenData, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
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
    return this.unitOfWork.write(async () => {
      const b = this.input(raw) as Write;
      await this.authorize(t, Action.CREATE, {
        teacher: b.teacherId,
        subject: b.subjectId,
        studentsList: b.studentIds ?? [],
      });
      return this.retry(t, 'create', b, key, async () => {
        const { lesson } = await this.commands.create(t, {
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
        this.validateIntervals(lesson);
        return this.envelope(t, lesson);
      });
    });
  }
  async patch(
    t: TokenData,
    id: string,
    raw: unknown,
    match: unknown,
    renewMeetings = false
  ): Promise<Envelope> {
    return this.unitOfWork.write(async () => {
      const b = this.input(raw, true);
      if (!validId(id)) bad();
      const next = await this.commands.patch(
        t,
        {
          id,
          name: b.name,
          duration: b.durationMinutes,
          teacher: b.teacherId,
          subject: b.subjectId,
          semester: b.semester,
        },
        { beforeChange: () => this.matchOpen(t, id, match), renewMeetings }
      );
      if (b.durationMinutes !== undefined) this.validateIntervals(next);
      return this.envelope(t, next);
    });
  }
  async deactivate(t: TokenData, id: string, match: unknown): Promise<void> {
    return this.unitOfWork.write(async () => {
      if (!validId(id)) bad();
      await this.commands.deactivate(t, id, () => this.matchOpen(t, id, match));
    });
  }
  async student(
    t: TokenData,
    id: string,
    studentId: string,
    match: unknown,
    remove: boolean
  ): Promise<void> {
    return this.unitOfWork.write(async () => {
      if (!validId(studentId)) bad();
      if (!validId(id)) bad();
      await this.commands.participants(t, id, [studentId], remove, {
        idempotent: true,
        beforeChange: () => this.matchOpen(t, id, match),
      });
    });
  }
  private matchOpen(context: TokenData, id: string, match: unknown) {
    this.requireOpen(context, id);
    this.match(context, id, match);
  }

  async initializeOfferingMeetings(
    context: TokenData,
    id: string,
    version: number,
    meetings: ReadonlyArray<MeetingWrite>
  ): Promise<Envelope> {
    return this.unitOfWork.write(async () => {
      await this.authorize(context, Action.UPDATE, { id });
      const lesson = await this.find(context, id);
      this.matchOpen(context, id, '"' + version + '"');
      for (const meeting of meetings) lesson.addMeeting({ ...meeting, id: randomUUID() });
      await this.lessons.update(context.masterId, id, lesson);
      return this.envelope(context, lesson);
    });
  }

  private validateIntervals(lesson: Lesson): void {
    const intervals = lesson.meetings.map(m =>
      academicInterval(m.weekday, m.startTime, lesson.duration)
    );
    if (intervals.some(interval => !interval)) {
      throw new LessonError(
        ErrorKindEnum.VALIDATION,
        'INVALID_MEETING_INTERVAL',
        'O encontro deve começar e terminar no mesmo dia.'
      );
    }
    if (
      intervals.some(
        (a, index) =>
          a &&
          intervals
            .slice(index + 1)
            .some(
              b =>
                b &&
                a.weekday === b.weekday &&
                a.startMinute < b.endMinute &&
                b.startMinute < a.endMinute
            )
      )
    ) {
      throw new LessonError(
        ErrorKindEnum.CONFLICT,
        'SCHEDULE_CONFLICT',
        'Os encontros da aula se sobrepõem.'
      );
    }
  }

  async replaceSchedule(
    context: TokenData,
    id: string,
    teacherId: string,
    duration: number,
    meetings: readonly LessonMeeting[],
    match: unknown
  ): Promise<Envelope> {
    return this.unitOfWork.write(async () => {
      await this.authorize(context, Action.UPDATE, { id, teacher: teacherId });
      const lesson = await this.find(context, id);
      this.matchOpen(context, id, match);
      lesson.teacher = teacherId;
      lesson.duration = duration;
      for (const meeting of lesson.meetings) lesson.removeMeeting(meeting.id);
      for (const meeting of meetings) lesson.addMeeting(meeting);
      this.validateIntervals(lesson);
      await this.lessons.update(context.masterId, id, lesson);
      return this.envelope(context, lesson);
    });
  }

  async addMeeting(
    t: TokenData,
    id: string,
    raw: unknown,
    match: unknown,
    key: unknown,
    verify?: (lesson: Envelope['data']) => Promise<void>
  ): Promise<MeetingEnvelope> {
    return this.unitOfWork.write(async () => {
      const meeting = this.meeting(raw);
      await this.authorize(t, Action.ADD, { id });
      return this.retry(t, 'meeting:' + id, meeting, key, () =>
        this.addScheduleMeeting(t, id, meeting, match, verify)
      );
    });
  }

  async addScheduleMeeting(
    t: TokenData,
    id: string,
    slot: MeetingWrite,
    match: unknown,
    verify?: (lesson: Envelope['data']) => Promise<void>
  ): Promise<MeetingEnvelope> {
    return this.unitOfWork.write(async () => {
      await this.authorize(t, Action.ADD, { id });
      const lesson = await this.find(t, id);
      this.matchOpen(t, id, match);
      const meeting = { ...slot, id: randomUUID() };
      lesson.addMeeting(meeting);
      this.validateIntervals(lesson);
      await this.lessons.update(t.masterId, id, lesson);
      if (verify) await verify((await this.envelope(t, lesson)).data);
      return { data: meeting };
    });
  }
  async removeMeeting(
    t: TokenData,
    id: string,
    meetingId: string,
    match: unknown
  ): Promise<void> {
    return this.unitOfWork.write(async () => {
      if (!validId(meetingId)) bad();
      await this.authorize(t, Action.REMOVE, { id });
      const e = await this.find(t, id);
      this.matchOpen(t, id, match);
      if (e.removeMeeting(meetingId)) await this.lessons.update(t.masterId, id, e);
    });
  }
}
