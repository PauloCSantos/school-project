import { createHmac, randomBytes } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import {
  DisplayReference,
  DisplayReferenceService,
} from '@/modules/@shared/application/services/display-reference.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  FunctionCalledEnum as Action,
  ModulesNameEnum as Module,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { validId } from '@/modules/@shared/utils/validations';
import Evaluation from '../../domain/entity/evaluation.entity';
import Note from '../../domain/entity/note.entity';
import Attendance from '../../domain/entity/attendance.entity';
import MemoryEvaluationRepository from '../../infrastructure/repositories/memory-repository/evaluation.repository';
import MemoryNoteRepository from '../../infrastructure/repositories/memory-repository/note.repository';
import MemoryAttendanceRepository from '../../infrastructure/repositories/memory-repository/attendance.repository';
import MemoryLessonRepository from '@/modules/schedule-lesson-management/infrastructure/repositories/memory-repository/lesson.repository';
export type RecordKind = 'evaluation' | 'note' | 'attendance';
type Entity = Evaluation | Note | Attendance;
type Data = {
  id: string;
  version: number;
  state: string;
  teacherId?: string;
  teacher?: DisplayReference;
  lessonId?: string;
  type?: string;
  maxScore?: number;
  evaluationId?: string;
  studentId?: string;
  student?: DisplayReference;
  score?: number;
  occurredOn?: string;
  weekday?: string;
  startTime?: string;
  presentStudentIds?: string[];
  presentStudents?: DisplayReference[];
};
type Envelope = { data: Data; meta: { version: number } };
export class RecordsHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
const fail = (status: number, code: string, message: string): never => {
  throw new RecordsHttpError(status, code, message);
};
const bad = (): never => fail(400, 'BAD_REQUEST', 'Pedido inválido.');
const missing = (): never => fail(404, 'NOT_FOUND', 'Recurso não encontrado.');
const domain = (): never => fail(422, 'INVALID_RECORD', 'Dados acadêmicos inválidos.');
const collision = (): never =>
  fail(409, 'RECORD_CONFLICT', 'Registro já existente ou versão desatualizada.');
const weekdays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
const shortDays: DayOfWeek[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const moduleFor = {
  evaluation: Module.EVALUATION,
  note: Module.NOTE,
  attendance: Module.ATTENDANCE,
};
const stable = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(stable)
    : v && typeof v === 'object'
      ? Object.keys(v)
          .sort()
          .map(k => [k, stable((v as Record<string, unknown>)[k])])
      : v;

/** All academic writes and authorization share the lesson/teacher publication queue. */
export class AcademicRecordsService {
  private readonly cursorSecret = randomBytes(32);
  constructor(
    private readonly database: MemoryDatabase,
    private readonly evaluations: MemoryEvaluationRepository,
    private readonly notes: MemoryNoteRepository,
    private readonly attendances: MemoryAttendanceRepository,
    private readonly lessons: MemoryLessonRepository,
    private readonly policies: PoliciesService,
    private readonly display = new DisplayReferenceService(database)
  ) {}
  private repo(k: RecordKind) {
    return k === 'evaluation'
      ? this.evaluations
      : k === 'note'
        ? this.notes
        : this.attendances;
  }
  private async authorize(
    k: RecordKind,
    t: TokenData,
    action: Action,
    input: Record<string, unknown> = {}
  ) {
    if (input.id !== undefined && !validId(input.id as string)) bad();
    await this.policies.verifyPolicies(moduleFor[k], action, t);
    await this.policies.authorizeResource(moduleFor[k], action, input, t);
  }
  private async find(k: RecordKind, t: TokenData, id: string): Promise<Entity> {
    if (!validId(id)) bad();
    return (await this.repo(k).find(t.masterId, id)) ?? missing();
  }
  private project(k: RecordKind, t: TokenData, rows: Data[]): Data[] {
    const ids = rows.flatMap(row =>
      k === 'evaluation'
        ? [row.teacherId!]
        : k === 'note'
          ? [row.studentId!]
          : row.presentStudentIds!
    );
    const labels = new Map(
      this.display
        .profiles(
          t.masterId,
          k === 'evaluation' ? RoleUsersEnum.TEACHER : RoleUsersEnum.STUDENT,
          [...new Set(ids)]
        )
        .map(reference => [reference.id, reference])
    );
    return rows.map(row => ({
      ...row,
      ...(k === 'evaluation'
        ? { teacher: labels.get(row.teacherId!)! }
        : k === 'note'
          ? { student: labels.get(row.studentId!)! }
          : { presentStudents: row.presentStudentIds!.map(id => labels.get(id)!) }),
    }));
  }
  private async envelope(
    k: RecordKind,
    t: TokenData,
    e: Entity,
    project = true
  ): Promise<Envelope> {
    const version = this.repo(k).version(t.masterId, e.id.value);
    const base = { id: e.id.value, state: e.state, version };
    let data: Data;
    if (e instanceof Evaluation)
      data = {
        ...base,
        teacherId: e.teacher,
        lessonId: e.lesson,
        type: e.type,
        maxScore: e.value,
      };
    else if (e instanceof Note)
      data = { ...base, evaluationId: e.evaluation, studentId: e.student, score: e.note };
    else {
      const scoped: { studentsPresent: string[] } = await this.policies.scopeOutput(
        Module.ATTENDANCE,
        { studentsPresent: [...e.studentsPresent] },
        t
      );
      data = {
        ...base,
        lessonId: e.lesson,
        occurredOn: e.date.toISOString().slice(0, 10),
        weekday: weekdays[shortDays.indexOf(e.day)],
        startTime: e.hour,
        presentStudentIds: scoped.studentsPresent,
      };
    }
    return { data: project ? this.project(k, t, [data])[0] : data, meta: { version } };
  }
  private input(k: RecordKind, raw: unknown, patch = false): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad();
    const b = raw as Record<string, unknown>;
    const required =
      k === 'evaluation'
        ? ['lessonId', 'teacherId', 'type', 'maxScore']
        : k === 'note'
          ? ['evaluationId', 'studentId', 'score']
          : ['lessonId', 'occurredOn', 'weekday', 'startTime'];
    const fields = patch
      ? k === 'note'
        ? ['score', 'reason']
        : k === 'attendance'
          ? ['occurredOn', 'weekday', 'startTime']
          : required
      : [...required, ...(k === 'attendance' ? ['presentStudentIds'] : [])];
    if (
      !Object.keys(b).length ||
      Object.keys(b).some(key => !fields.includes(key)) ||
      (!patch && required.some(key => b[key] === undefined)) ||
      (patch && k === 'note' && b.score === undefined)
    )
      bad();
    for (const f of ['lessonId', 'teacherId', 'evaluationId', 'studentId'])
      if (b[f] !== undefined && !validId(b[f] as string)) bad();
    for (const [f, max] of [
      ['type', 100],
      ['reason', 500],
    ] as const)
      if (
        b[f] !== undefined &&
        (typeof b[f] !== 'string' ||
          !(b[f] as string).trim() ||
          (b[f] as string).length > max)
      )
        bad();
    for (const f of ['maxScore', 'score'])
      if (b[f] !== undefined && (typeof b[f] !== 'number' || !Number.isFinite(b[f])))
        bad();
    if (
      (b.maxScore !== undefined && (b.maxScore as number) <= 0) ||
      (b.score !== undefined && (b.score as number) < 0)
    )
      domain();
    if (
      b.presentStudentIds !== undefined &&
      (!Array.isArray(b.presentStudentIds) ||
        b.presentStudentIds.some(id => !validId(id)) ||
        new Set(b.presentStudentIds).size !== b.presentStudentIds.length)
    )
      bad();
    if (b.weekday !== undefined && !weekdays.includes(b.weekday as string)) bad();
    if (
      b.startTime !== undefined &&
      (typeof b.startTime !== 'string' ||
        !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(b.startTime))
    )
      bad();
    if (
      b.occurredOn !== undefined &&
      (typeof b.occurredOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.occurredOn))
    )
      bad();
    return b;
  }
  private refs(b: Record<string, unknown>) {
    return {
      lesson: b.lessonId,
      teacher: b.teacherId,
      evaluation: b.evaluationId,
      student: b.studentId,
      score: b.score,
      studentsPresent: b.presentStudentIds,
    };
  }
  private match(k: RecordKind, t: TokenData, id: string, value: unknown) {
    if (typeof value !== 'string' || !/^"[1-9][0-9]*"$/.test(value)) bad();
    if (value !== '"' + this.repo(k).version(t.masterId, id) + '"') collision();
  }
  private async temporal(t: TokenData, lessonId: string, b: Record<string, unknown>) {
    const date = new Date(b.occurredOn as string);
    if (
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== b.occurredOn ||
      weekdays[date.getUTCDay()] !== b.weekday
    )
      domain();
    const lesson = (await this.lessons.find(t.masterId, lessonId)) ?? missing();
    if (
      !lesson.meetings.some(m => m.weekday === b.weekday && m.startTime === b.startTime)
    )
      domain();
  }
  private async grade(
    t: TokenData,
    evaluationId: string,
    score: number,
    studentId: string,
    own?: string
  ) {
    const evaluation =
      (await this.evaluations.find(t.masterId, evaluationId)) ?? missing();
    if (!Number.isFinite(score) || score < 0 || score > evaluation.value) domain();
    const all = await this.notes.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0);
    if (
      all.some(
        n =>
          n.isActive &&
          n.id.value !== own &&
          n.evaluation === evaluationId &&
          n.student === studentId
      )
    )
      collision();
  }
  private async attendanceCollision(
    t: TokenData,
    lessonId: string,
    b: Record<string, unknown>,
    own?: string
  ) {
    return (await this.attendances.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0)).find(
      e =>
        e.id.value !== own &&
        e.lesson === lessonId &&
        e.date.toISOString().slice(0, 10) === b.occurredOn &&
        e.hour === b.startTime
    );
  }
  private async save(t: TokenData, e: Entity, create: boolean) {
    if (e instanceof Evaluation)
      return create
        ? this.evaluations.create(t.masterId, e)
        : this.evaluations.update(t.masterId, e);
    if (e instanceof Note)
      return create ? this.notes.create(t.masterId, e) : this.notes.update(t.masterId, e);
    return create
      ? this.attendances.create(t.masterId, e)
      : this.attendances.update(t.masterId, e);
  }
  async create(
    k: RecordKind,
    t: TokenData,
    raw: unknown,
    key: unknown
  ): Promise<Envelope> {
    return this.database.write(async () => {
      const b = this.input(k, raw);
      await this.authorize(k, t, Action.CREATE, this.refs(b));
      if (typeof key !== 'string' || key.length < 16 || key.length > 128) bad();
      const retries = this.database.collection<
        Map<string, { fingerprint: string; id: string; expires: number }>
      >('records.retries', () => new Map());
      const scope = JSON.stringify([t.masterId, t.email, t.role, k, key]),
        fingerprint = JSON.stringify(stable(b));
      const previous = retries.get(scope);
      if (previous && previous.expires > Date.now()) {
        if (previous.fingerprint !== fingerprint)
          fail(409, 'IDEMPOTENCY_CONFLICT', 'Chave usada para outro pedido.');
        await this.authorize(k, t, Action.FIND, { id: previous.id });
        return this.envelope(k, t, await this.find(k, t, previous.id));
      }
      let e: Entity;
      if (k === 'evaluation')
        e = new Evaluation({
          lesson: b.lessonId as string,
          teacher: b.teacherId as string,
          type: b.type as string,
          value: b.maxScore as number,
        });
      else if (k === 'note') {
        await this.grade(
          t,
          b.evaluationId as string,
          b.score as number,
          b.studentId as string
        );
        e = new Note({
          evaluation: b.evaluationId as string,
          student: b.studentId as string,
          note: b.score as number,
        });
      } else {
        await this.temporal(t, b.lessonId as string, b);
        const existing = await this.attendanceCollision(t, b.lessonId as string, b);
        const present = (b.presentStudentIds ?? []) as string[];
        if (existing) {
          if (
            JSON.stringify([...existing.studentsPresent].sort()) !==
            JSON.stringify([...present].sort())
          )
            collision();
          retries.set(scope, {
            fingerprint,
            id: existing.id.value,
            expires: Date.now() + 86400000,
          });
          return this.envelope(k, t, existing);
        }
        e = new Attendance({
          lesson: b.lessonId as string,
          date: new Date(b.occurredOn as string),
          day: shortDays[weekdays.indexOf(b.weekday as string)],
          hour: b.startTime as Hour,
          studentsPresent: [...present],
        });
      }
      await this.save(t, e, true);
      retries.set(scope, { fingerprint, id: e.id.value, expires: Date.now() + 86400000 });
      return this.envelope(k, t, e);
    });
  }
  async get(k: RecordKind, t: TokenData, id: string): Promise<Envelope> {
    return this.database.read(async () => {
      await this.authorize(k, t, Action.FIND, { id });
      return this.envelope(k, t, await this.find(k, t, id));
    });
  }
  async patch(
    k: RecordKind,
    t: TokenData,
    id: string,
    raw: unknown,
    match: unknown
  ): Promise<Envelope> {
    return this.database.write(async () => {
      const b = this.input(k, raw, true);
      await this.authorize(k, t, Action.UPDATE, { id });
      const e = await this.find(k, t, id);
      this.match(k, t, id, match);
      await this.authorize(k, t, Action.UPDATE, { id, ...this.refs(b) });
      if (e instanceof Evaluation) {
        if (
          b.maxScore !== undefined &&
          (await this.notes.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0)).some(
            n => n.isActive && n.evaluation === id && n.note > (b.maxScore as number)
          )
        )
          domain();
        if (b.lessonId !== undefined) e.lesson = b.lessonId as string;
        if (b.teacherId !== undefined) e.teacher = b.teacherId as string;
        if (b.type !== undefined) e.type = b.type as string;
        if (b.maxScore !== undefined) e.value = b.maxScore as number;
        // Retargeting must preserve every existing grade's academic membership.
        const lesson = (await this.lessons.find(t.masterId, e.lesson)) ?? missing();
        if (
          (await this.notes.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0)).some(
            n =>
              n.isActive &&
              n.evaluation === id &&
              !lesson.studentsList.includes(n.student)
          )
        )
          domain();
      } else if (e instanceof Note) {
        await this.grade(t, e.evaluation, b.score as number, e.student, id);
        e.note = b.score as number;
      } else {
        const final = {
          occurredOn: e.date.toISOString().slice(0, 10),
          weekday: weekdays[shortDays.indexOf(e.day)],
          startTime: e.hour,
          ...b,
        };
        await this.temporal(t, e.lesson, final);
        if (await this.attendanceCollision(t, e.lesson, final, id)) collision();
        e.date = new Date(final.occurredOn as string);
        e.day = shortDays[weekdays.indexOf(final.weekday as string)];
        e.hour = final.startTime as Hour;
      }
      await this.save(t, e, false);
      return this.envelope(k, t, e);
    });
  }
  async deactivate(
    k: RecordKind,
    t: TokenData,
    id: string,
    match: unknown
  ): Promise<void> {
    return this.database.write(async () => {
      await this.authorize(k, t, Action.DELETE, { id });
      const e = await this.find(k, t, id);
      this.match(k, t, id, match);
      if (e.isActive) {
        e.deactivate();
        await this.save(t, e, false);
      }
    });
  }
  async entry(
    t: TokenData,
    id: string,
    studentId: string,
    match: unknown,
    remove: boolean
  ): Promise<void> {
    return this.database.write(async () => {
      if (!validId(studentId)) bad();
      await this.authorize('attendance', t, remove ? Action.REMOVE : Action.ADD, {
        id,
        studentsPresent: [studentId],
      });
      const e = (await this.attendances.find(t.masterId, id)) ?? missing();
      this.match('attendance', t, id, match);
      const exists = e.studentsPresent.includes(studentId);
      if (remove ? !exists : exists) return;
      if (remove) e.removeStudent(studentId);
      else e.addStudent(studentId);
      await this.attendances.update(t.masterId, e);
    });
  }
  async list(k: RecordKind, t: TokenData, query: Record<string, unknown>) {
    return this.database.read(async () => {
      await this.authorize(k, t, Action.FIND_ALL);
      const filters =
        k === 'evaluation'
          ? ['lessonId']
          : k === 'note'
            ? ['evaluationId', 'studentId']
            : ['lessonId', 'dateFrom', 'dateTo'];
      if (
        Object.keys(query).some(
          f => !['page[size]', 'page[after]', ...filters].includes(f)
        )
      )
        bad();
      const sizeRaw = query['page[size]'] ?? '25';
      if (
        typeof sizeRaw !== 'string' ||
        !/^[1-9][0-9]*$/.test(sizeRaw) ||
        Number(sizeRaw) > 100
      )
        bad();
      for (const f of filters)
        if (query[f] !== undefined) {
          if (typeof query[f] !== 'string') bad();
          if (f.endsWith('Id') && !validId(query[f] as string)) bad();
          if (f.startsWith('date')) {
            const d = new Date(query[f] as string);
            if (
              !/^\d{4}-\d{2}-\d{2}$/.test(query[f] as string) ||
              !Number.isFinite(d.getTime()) ||
              d.toISOString().slice(0, 10) !== query[f]
            )
              bad();
          }
        }
      if (query.dateFrom && query.dateTo && query.dateFrom > query.dateTo) bad();
      const scope = JSON.stringify([
        t.masterId,
        t.email,
        t.role,
        k,
        filters.map(f => [f, query[f] ?? null]),
      ]);
      let after: string | undefined;
      if (query['page[after]'] !== undefined) {
        try {
          if (
            typeof query['page[after]'] !== 'string' ||
            query['page[after]'].length > 4096
          )
            return bad();
          const [payload, signature, extra] = query['page[after]'].split('.');
          if (
            extra ||
            createHmac('sha256', this.cursorSecret)
              .update(payload)
              .digest('base64url') !== signature
          )
            return bad();
          const value: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString());
          if (
            !Array.isArray(value) ||
            value.length !== 2 ||
            value[0] !== scope ||
            typeof value[1] !== 'string'
          )
            return bad();
          after = value[1];
        } catch {
          return bad();
        }
      }
      const all: Entity[] = await this.policies.scopeResources(
        moduleFor[k],
        await this.repo(k).findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0),
        t
      );
      const data = await Promise.all(all.map(e => this.envelope(k, t, e, false)));
      const filtered = data
        .map(e => e.data)
        .filter(d =>
          filters.every(f => {
            const value = query[f];
            if (value === undefined) return true;
            if (f === 'studentId' && k === 'attendance')
              return d.presentStudentIds!.includes(value as string);
            if (f === 'dateFrom') return d.occurredOn! >= (value as string);
            if (f === 'dateTo') return d.occurredOn! <= (value as string);
            return d[f as keyof Data] === value;
          })
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      if (after && !filtered.some(d => d.id === after)) bad();
      const remaining = filtered.filter(d => !after || d.id.localeCompare(after) > 0),
        page = remaining.slice(0, Number(sizeRaw));
      let next: string | null = null;
      if (remaining.length > page.length) {
        const payload = Buffer.from(
          JSON.stringify([scope, page[page.length - 1].id])
        ).toString('base64url');
        next =
          payload +
          '.' +
          createHmac('sha256', this.cursorSecret).update(payload).digest('base64url');
      }
      return { data: this.project(k, t, page), page: { next } };
    });
  }
}
