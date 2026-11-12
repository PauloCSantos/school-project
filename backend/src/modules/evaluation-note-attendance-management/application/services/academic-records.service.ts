import { createHmac, randomBytes } from 'crypto';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { AcademicStructureFacade } from '@/modules/schedule-lesson-management/application/public';
import type {
  PeopleReferencesFacade,
  DisplayReference,
} from '@/modules/user-management/application/public';
import type EvaluationGateway from '../gateway/evaluation.gateway';
import type NoteGateway from '../gateway/note.gateway';
import type AttendanceGateway from '../gateway/attendance.gateway';
import type {
  RecordsStateGateway,
  VersionedRecords,
} from '../gateway/records-state.gateway';
import { AppError } from '@/modules/@shared/errors/errors';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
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
import type { AttendanceOccurrenceQuery } from '../academic-query.public';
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
  present?: boolean;
};
type Envelope = { data: Data; meta: { version: number } };
export class RecordsError extends AppError {}
const fail = (kind: ErrorKindEnum, code: string, message: string): never => {
  throw new RecordsError(kind, code, message);
};
const bad = (): never =>
  fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
const missing = (): never =>
  fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
const domain = (): never =>
  fail(ErrorKindEnum.VALIDATION, 'INVALID_RECORD', 'Dados acadêmicos inválidos.');
const collision = (): never =>
  fail(
    ErrorKindEnum.CONFLICT,
    'RECORD_CONFLICT',
    'Registro já existente ou versão desatualizada.'
  );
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
    private readonly unitOfWork: UnitOfWork,
    private readonly evaluations: EvaluationGateway & VersionedRecords,
    private readonly notes: NoteGateway & VersionedRecords,
    private readonly attendances: AttendanceGateway & VersionedRecords,
    private readonly lessons: AcademicStructureFacade,
    private readonly policies: PoliciesServiceInterface,
    private readonly people: PeopleReferencesFacade,
    private readonly state: RecordsStateGateway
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
    const entity = input.id ? await this.find(k, t, input.id as string) : undefined;
    const evaluation =
      k === 'note'
        ? await this.evaluations.find(
            t.masterId,
            (input.evaluation ??
              (entity instanceof Note ? entity.evaluation : undefined)) as string
          )
        : undefined;
    if (k === 'note' && !evaluation && (entity || input.evaluation)) missing();
    if (
      action === Action.CREATE &&
      evaluation &&
      (!evaluation.isActive || evaluation.isPending)
    )
      missing();
    const lessonId = (input.lesson ??
      evaluation?.lesson ??
      (entity instanceof Evaluation || entity instanceof Attendance
        ? entity.lesson
        : undefined)) as string | undefined;
    if (lessonId) {
      const lesson = await this.lessons.getLesson(t, lessonId);
      if (
        (action === Action.CREATE || input.lesson !== undefined) &&
        lesson.state !== 'active'
      )
        missing();
      if (
        t.role === RoleUsersEnum.STUDENT &&
        entity &&
        !(entity instanceof Evaluation) &&
        entity.student !== (await this.people.ownParticipant(t)).profileId
      )
        missing();
      if (input.student !== undefined) {
        await this.people.participant(t, input.student as string, RoleUsersEnum.STUDENT);
        if (!lesson.studentIds.includes(input.student as string)) missing();
      }
      if (
        k === 'evaluation' &&
        ![Action.FIND, Action.FIND_ALL, Action.DELETE].includes(action)
      ) {
        const teacher = (input.teacher ??
          (entity instanceof Evaluation ? entity.teacher : undefined)) as string;
        await this.people.participant(t, teacher, RoleUsersEnum.TEACHER);
        if (teacher !== lesson.teacherId) domain();
      }
    }
  }
  private async find(k: RecordKind, t: TokenData, id: string): Promise<Entity> {
    if (!validId(id)) bad();
    return (await this.repo(k).find(t.masterId, id)) ?? missing();
  }
  private async project(k: RecordKind, t: TokenData, rows: Data[]): Promise<Data[]> {
    const ids = rows.map(row => (k === 'evaluation' ? row.teacherId! : row.studentId!));
    const labels = new Map(
      (
        await this.people.authorizedProfileDisplays(
          t,
          k === 'evaluation' ? RoleUsersEnum.TEACHER : RoleUsersEnum.STUDENT,
          [...new Set(ids)]
        )
      ).map(reference => [reference.id, reference])
    );
    return rows.map(row => ({
      ...row,
      ...(k === 'evaluation'
        ? { teacher: labels.get(row.teacherId!)! }
        : { student: labels.get(row.studentId!)! }),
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
      data = {
        ...base,
        lessonId: e.lesson,
        occurredOn: e.date.toISOString().slice(0, 10),
        weekday: weekdays[shortDays.indexOf(e.day)],
        startTime: e.hour,
        studentId: e.student,
        present: e.present,
      };
    }
    return {
      data: project ? (await this.project(k, t, [data]))[0] : data,
      meta: { version },
    };
  }
  private input(k: RecordKind, raw: unknown, patch = false): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad();
    const b = raw as Record<string, unknown>;
    const required =
      k === 'evaluation'
        ? ['lessonId', 'teacherId', 'type', 'maxScore']
        : k === 'note'
          ? ['evaluationId', 'studentId', 'score']
          : ['lessonId', 'studentId', 'occurredOn', 'weekday', 'startTime', 'present'];
    const fields = patch
      ? k === 'note'
        ? ['score', 'reason']
        : k === 'attendance'
          ? ['occurredOn', 'weekday', 'startTime', 'present']
          : required
      : required;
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
    if (b.present !== undefined && typeof b.present !== 'boolean') bad();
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
    const lesson = await this.lessons.getLesson(t, lessonId);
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
    const lesson = await this.lessons.getLesson(t, evaluation.lesson);
    await this.people.participant(t, studentId, RoleUsersEnum.STUDENT);
    if (!lesson.studentIds.includes(studentId)) missing();
    if (!evaluation.isActive || evaluation.isPending) missing();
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
        e.hour === b.startTime &&
        e.student === b.studentId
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
  private async audit(
    k: RecordKind,
    t: TokenData,
    e: Entity,
    before: Data,
    reason?: string
  ) {
    const after = (await this.envelope(k, t, e, false)).data;
    this.state.appendAudit({
      kind: k,
      id: e.id.value,
      actor: { masterId: t.masterId, email: t.email, role: t.role },
      previousVersion: before.version,
      version: after.version,
      before,
      after,
      ...(reason ? { reason } : {}),
    });
  }
  async countAttendanceOccurrences(
    t: TokenData,
    input: AttendanceOccurrenceQuery
  ): Promise<number> {
    return this.unitOfWork.read(async () => {
      if (
        !input ||
        typeof input !== 'object' ||
        Array.isArray(input) ||
        Object.keys(input).some(
          key => !['lessonId', 'dateFrom', 'dateTo'].includes(key)
        ) ||
        !validId(input.lessonId)
      )
        bad();
      for (const value of [input.dateFrom, input.dateTo]) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) bad();
        const date = new Date(value);
        if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
          bad();
      }
      if (input.dateFrom > input.dateTo) domain();
      await this.policies.verifyPolicies(Module.ATTENDANCE, Action.FIND_ALL, t);
      await this.lessons.getLesson(t, input.lessonId);
      const occurrences = new Set<string>();
      for (const record of await this.attendances.findAll(
        t.masterId,
        Number.MAX_SAFE_INTEGER,
        0
      )) {
        if (record.lesson !== input.lessonId || !record.isActive || record.isPending)
          continue;
        const date = record.date.toISOString().slice(0, 10);
        if (date >= input.dateFrom && date <= input.dateTo)
          occurrences.add(JSON.stringify([record.lesson, date, record.hour]));
      }
      return occurrences.size;
    });
  }
  async all(k: RecordKind, t: TokenData): Promise<Data[]> {
    return this.unitOfWork.read(async () => {
      const rows: Data[] = [];
      let after: string | null = null;
      do {
        const page = await this.list(k, t, {
          'page[size]': '100',
          ...(after ? { 'page[after]': after } : {}),
        });
        rows.push(...page.data);
        after = page.page.next;
      } while (after);
      return rows;
    });
  }
  async create(
    k: RecordKind,
    t: TokenData,
    raw: unknown,
    key: unknown
  ): Promise<Envelope> {
    return this.unitOfWork.write(async () => {
      const b = this.input(k, raw);
      await this.authorize(k, t, Action.CREATE, this.refs(b));
      if (typeof key !== 'string' || key.length < 16 || key.length > 128) bad();
      const scope = JSON.stringify([t.masterId, t.email, t.role, k, key]),
        fingerprint = JSON.stringify(stable(b));
      const previous = this.state.replay(scope);
      if (previous && previous.expires > Date.now()) {
        if (previous.fingerprint !== fingerprint)
          fail(
            ErrorKindEnum.CONFLICT,
            'IDEMPOTENCY_CONFLICT',
            'Chave usada para outro pedido.'
          );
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
        const present = b.present as boolean;
        if (existing) {
          if (
            existing.present !== present ||
            existing.day !== shortDays[weekdays.indexOf(b.weekday as string)]
          )
            collision();
          this.state.remember(scope, {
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
          student: b.studentId as string,
          present,
        });
      }
      await this.save(t, e, true);
      this.state.remember(scope, {
        fingerprint,
        id: e.id.value,
        expires: Date.now() + 86400000,
      });
      return this.envelope(k, t, e);
    });
  }
  async get(k: RecordKind, t: TokenData, id: string): Promise<Envelope> {
    return this.unitOfWork.read(async () => {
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
    return this.unitOfWork.write(async () => {
      const b = this.input(k, raw, true);
      await this.authorize(k, t, Action.UPDATE, { id });
      const e = await this.find(k, t, id);
      this.match(k, t, id, match);
      const before = (await this.envelope(k, t, e, false)).data;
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
        const lesson = await this.lessons.getLesson(t, e.lesson);
        if (
          (await this.notes.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0)).some(
            n =>
              n.isActive && n.evaluation === id && !lesson.studentIds.includes(n.student)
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
          studentId: e.student,
          ...b,
        };
        if (
          final.occurredOn !== before.occurredOn ||
          final.weekday !== before.weekday ||
          final.startTime !== before.startTime
        )
          await this.temporal(t, e.lesson, final);
        if (await this.attendanceCollision(t, e.lesson, final, id)) collision();
        e.date = new Date(final.occurredOn as string);
        e.day = shortDays[weekdays.indexOf(final.weekday as string)];
        e.hour = final.startTime as Hour;
        if (b.present !== undefined) e.present = b.present as boolean;
      }
      if (
        JSON.stringify(stable(before)) ===
        JSON.stringify(stable((await this.envelope(k, t, e, false)).data))
      )
        return this.envelope(k, t, e);
      await this.save(t, e, false);
      await this.audit(k, t, e, before, b.reason as string | undefined);
      return this.envelope(k, t, e);
    });
  }
  async deactivate(
    k: RecordKind,
    t: TokenData,
    id: string,
    match: unknown
  ): Promise<void> {
    return this.unitOfWork.write(async () => {
      await this.authorize(k, t, Action.DELETE, { id });
      const e = await this.find(k, t, id);
      this.match(k, t, id, match);
      if (e.isActive) {
        const before = (await this.envelope(k, t, e, false)).data;
        e.deactivate();
        await this.save(t, e, false);
        await this.audit(k, t, e, before);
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
    return this.unitOfWork.write(async () => {
      if (!validId(studentId)) bad();
      await this.authorize('attendance', t, remove ? Action.REMOVE : Action.ADD, {
        id,
      });
      const e = (await this.attendances.find(t.masterId, id)) ?? missing();
      this.match('attendance', t, id, match);
      if (e.student !== studentId) missing();
      if (e.present === !remove) return;
      const before = (await this.envelope('attendance', t, e, false)).data;
      e.present = !remove;
      await this.attendances.update(t.masterId, e);
      await this.audit('attendance', t, e, before);
    });
  }
  async list(k: RecordKind, t: TokenData, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      await this.authorize(k, t, Action.FIND_ALL);
      const filters =
        k === 'evaluation'
          ? ['lessonId']
          : k === 'note'
            ? ['evaluationId', 'studentId']
            : ['lessonId', 'dateFrom', 'dateTo', 'studentId'];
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
      const all: Entity[] = [];
      for (const entity of await this.repo(k).findAll(
        t.masterId,
        Number.MAX_SAFE_INTEGER,
        0
      )) {
        try {
          await this.authorize(k, t, Action.FIND, { id: entity.id.value });
          all.push(entity);
        } catch (error) {
          if (!(error instanceof AppError) || error.kind !== ErrorKindEnum.NOT_FOUND)
            throw error;
        }
      }
      const data = await Promise.all(all.map(e => this.envelope(k, t, e, false)));
      const filtered = data
        .map(e => e.data)
        .filter(d =>
          filters.every(f => {
            const value = query[f];
            if (value === undefined) return true;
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
      return { data: await this.project(k, t, page), page: { next } };
    });
  }
}
