import type { AdvanceAcademicFulfillment } from '@/modules/subject-curriculum-management/application/public';
import type { AcademicGradingAttempt } from '@/modules/subject-curriculum-management/application/public';
import type { AcademicGradeBatchRecords } from './academic-grade-batch.service';
import {
  academicDecimal,
  academicMaximum,
  distribution,
  rescaledGrade,
} from './academic-distribution.service';
import { AcademicDecimal } from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import {
  isCivilDate,
  isRequiredAfterWithdrawal,
  isValidApplicationInstant,
  type EvaluationApplication,
} from '../../domain/entity/evaluation-application';
import type {
  AcademicDistribution,
  AcademicDistributionRecordsFacade,
  AcademicEvaluationRecordsFacade,
  AcademicIndividualGradeFacade,
  GradeBatchItem,
  LinkedEvaluationWrite,
} from '../public';
import type {
  AcademicGradingFactsGateway,
  GradingEvaluation,
} from '../gateway/academic-results.gateway';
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
  exactMaxScore?: string;
  applicationStatus?: 'planned' | 'applied';
  assessedOn?: string;
  appliedAt?: string;
  evaluationId?: string;
  studentId?: string;
  student?: DisplayReference;
  score?: number;
  exactScore?: string;
  attemptId?: string;
  occurredOn?: string;
  weekday?: string;
  startTime?: string;
  present?: boolean;
  realizedOccurrenceId?: string;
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
export class AcademicRecordsService
  implements
    AcademicGradingFactsGateway,
    AcademicDistributionRecordsFacade,
    AcademicEvaluationRecordsFacade,
    AcademicIndividualGradeFacade,
    AcademicGradeBatchRecords
{
  private readonly cursorSecret = randomBytes(32);
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly evaluations: EvaluationGateway & VersionedRecords,
    private readonly notes: NoteGateway & VersionedRecords,
    private readonly attendances: AttendanceGateway & VersionedRecords,
    private readonly lessons: AcademicStructureFacade,
    private readonly policies: PoliciesServiceInterface,
    private readonly people: PeopleReferencesFacade,
    private readonly state: RecordsStateGateway,
    private readonly linkedLesson: (
      context: TokenData,
      lessonId: string
    ) => boolean = () => false,
    private readonly advanceFulfillment?: AdvanceAcademicFulfillment,
    private readonly requireOpenLesson: (context: TokenData, lessonId: string) => void = () => undefined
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
    input: Record<string, unknown> = {},
    historicalAttempt?: AcademicGradingAttempt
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
      if (
        t.role === RoleUsersEnum.STUDENT &&
        entity instanceof Attendance &&
        entity.realizedOccurrenceId &&
        action === Action.FIND
      ) {
        if (entity.student !== (await this.people.ownParticipant(t)).profileId) missing();
        return;
      }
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
        if (
          historicalAttempt?.state !== 'ended' &&
          !lesson.studentIds.includes(input.student as string)
        )
          missing();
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
  private async requireLegacyWrite(
    kind: RecordKind,
    context: TokenData,
    lessonId?: string,
    evaluationId?: string
  ) {
    const evaluation = evaluationId
      ? await this.evaluations.find(context.masterId, evaluationId)
      : null;
    const lesson = lessonId ?? evaluation?.lesson;
    if (lesson) this.requireOpenLesson(context, lesson);
    if (kind !== 'attendance' && lesson && this.linkedLesson(context, lesson)) {
      return fail(
        ErrorKindEnum.VALIDATION,
        'ACADEMIC_MAPPING_REQUIRED',
        'Use o comando acadêmico com o vínculo à realização.'
      );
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
        ...(e.exactMaximum === undefined ? {} : { exactMaxScore: e.exactMaximum }),
        ...(e.application
          ? {
              applicationStatus: e.application.status,
              assessedOn: e.application.assessedOn,
              ...(e.application.status === 'applied'
                ? { appliedAt: e.application.appliedAt }
                : {}),
            }
          : {}),
      };
    else if (e instanceof Note)
      data = {
        ...base,
        evaluationId: e.evaluation,
        studentId: e.student,
        score: e.note,
        ...(e.exactScore === undefined ? {} : { exactScore: e.exactScore }),
        ...(e.attemptId === undefined ? {} : { attemptId: e.attemptId }),
      };
    else {
      data = {
        ...base,
        lessonId: e.lesson,
        occurredOn: e.date.toISOString().slice(0, 10),
        weekday: weekdays[shortDays.indexOf(e.day)],
        startTime: e.hour,
        studentId: e.student,
        present: e.present,
        ...(e.realizedOccurrenceId ? { realizedOccurrenceId: e.realizedOccurrenceId } : {}),
      };
    }
    return {
      data: project ? (await this.project(k, t, [data]))[0] : data,
      meta: { version },
    };
  }
  private input(
    k: RecordKind,
    raw: unknown,
    patch = false,
    linkedEvaluation = false
  ): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad();
    const b = raw as Record<string, unknown>;
    const required =
      k === 'evaluation'
        ? ['lessonId', 'teacherId', 'type', 'maxScore']
        : k === 'note'
          ? ['evaluationId', 'studentId', 'score']
          : ['lessonId', 'studentId', 'occurredOn', 'weekday', 'startTime', 'present'];
    const baseFields = patch
      ? k === 'note'
        ? ['score', 'reason']
        : k === 'attendance'
          ? ['occurredOn', 'weekday', 'startTime', 'present']
          : required
      : required;
    const fields = linkedEvaluation
      ? [...baseFields, 'applicationStatus', 'assessedOn', 'appliedAt']
      : baseFields;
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
    own?: string,
    linked?: { attempt: AcademicGradingAttempt; score: AcademicDecimal }
  ) {
    const evaluation =
      (await this.evaluations.find(t.masterId, evaluationId)) ?? missing();
    const lesson = await this.lessons.getLesson(t, evaluation.lesson);
    await this.people.participant(t, studentId, RoleUsersEnum.STUDENT);
    if (linked?.attempt.state !== 'ended' && !lesson.studentIds.includes(studentId))
      missing();
    if (!evaluation.isActive || evaluation.isPending) missing();
    if (linked) {
      if (
        linked.attempt.studentId !== studentId ||
        linked.attempt.lessonId !== evaluation.lesson ||
        ((linked.attempt.state === 'ended' || linked.attempt.explicitEvaluationSelection) &&
          !linked.attempt.localEvaluationIds.includes(evaluationId)) ||
        linked.attempt.coveredEvaluationIds.includes(evaluationId)
      )
        domain();
      const maximum = evaluation.exactMaximum;
      if (maximum === undefined) {
        return fail(
          ErrorKindEnum.VALIDATION,
          'ACADEMIC_SCALE_MAPPING_REQUIRED',
          'A avaliação precisa de uma escala acadêmica válida.'
        );
      }
      if (linked.score.compare(AcademicDecimal.parse(maximum)) > 0) domain();
      if (linked.attempt.state === 'ended') {
        const application = evaluation.application;
        if (
          application?.status !== 'applied' ||
          !isRequiredAfterWithdrawal(
            application,
            linked.attempt.participationFrom,
            linked.attempt.closure.effectiveThrough,
            linked.attempt.closure.recordedAt
          )
        )
          domain();
      }
    } else if (!Number.isFinite(score) || score < 0 || score > evaluation.value) {
      domain();
    }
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
        !e.realizedOccurrenceId &&
        e.lesson === lessonId &&
        e.date.toISOString().slice(0, 10) === b.occurredOn &&
        e.hour === b.startTime &&
        e.student === b.studentId
    );
  }
  private async save(t: TokenData, e: Entity, create: boolean) {
    const school = t.masterId;
    if (e instanceof Evaluation) {
      const previous = create ? undefined : await this.evaluations.find(school, e.id.value);
      if (create) await this.evaluations.create(school, e);
      else await this.evaluations.update(school, e);
      this.advanceFulfillment?.(school, { lessonId: e.lesson },
        ...(previous && previous.lesson !== e.lesson ? [{ lessonId: previous.lesson }] : []));
    } else if (e instanceof Note) {
      if (create) await this.notes.create(school, e);
      else await this.notes.update(school, e);
      if (e.attemptId) {
        this.advanceFulfillment?.(school, { attemptId: e.attemptId });
      } else if (this.advanceFulfillment) {
        const evaluation = await this.evaluations.find(school, e.evaluation);
        if (evaluation) this.advanceFulfillment(school, { lessonId: evaluation.lesson, studentId: e.student });
      }
    } else {
      if (create) await this.attendances.create(school, e);
      else await this.attendances.update(school, e);
      if (e.realizedOccurrenceId) this.advanceFulfillment?.(school, { lessonId: e.lesson, studentId: e.student });
    }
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
  private missingAcademicOccurrence(): never {
    return fail(
      ErrorKindEnum.VALIDATION,
      'ACADEMIC_OCCURRENCE_REQUIRED',
      'Use a ocorrência acadêmica realizada para registrar a marcação.'
    );
  }

  async authorizeAttendanceWrite(
    context: TokenData,
    action: Action,
    target: { lessonId: string } | { attendanceId: string }
  ): Promise<void> {
    if ('attendanceId' in target)
      return this.authorize('attendance', context, action, { id: target.attendanceId });
    await this.policies.verifyPolicies(Module.ATTENDANCE, action, context);
    await this.lessons.getLesson(context, target.lessonId);
  }

  async linkedAttendanceMarks(
    context: TokenData,
    occurrenceIds: ReadonlySet<string>
  ) {
    const rows = await this.attendances.findAll(context.masterId, Number.MAX_SAFE_INTEGER, 0);
    return rows.flatMap(row =>
      row.realizedOccurrenceId && occurrenceIds.has(row.realizedOccurrenceId) &&
      row.isActive && !row.isPending
        ? [{
            id: row.id.value,
            version: this.attendances.version(context.masterId, row.id.value),
            occurrenceId: row.realizedOccurrenceId,
            studentId: row.student,
            present: row.present,
          }]
        : []
    );
  }

  async createLinkedAttendance(
    context: TokenData,
    occurrenceId: string,
    raw: unknown
  ) {
    const body = this.input('attendance', raw);
    const attendance = new Attendance({
      lesson: body.lessonId as string,
      date: new Date(body.occurredOn as string),
      day: shortDays[weekdays.indexOf(body.weekday as string)],
      hour: body.startTime as Hour,
      student: body.studentId as string,
      present: body.present as boolean,
      realizedOccurrenceId: occurrenceId,
    });
    const existing = (
      await this.attendances.findAll(context.masterId, Number.MAX_SAFE_INTEGER, 0)
    ).find(row => row.sameOccurrenceAs(attendance));
    if (existing) {
      if (existing.present !== attendance.present) return collision();
      return { ...(await this.envelope('attendance', context, existing)), changed: false };
    }
    await this.save(context, attendance, true);
    return { ...(await this.envelope('attendance', context, attendance)), changed: true };
  }

  async updateLinkedAttendance(
    context: TokenData,
    id: string,
    match: unknown,
    raw: unknown
  ) {
    const attendance = (await this.attendances.find(context.masterId, id)) ?? missing();
    if (!attendance.realizedOccurrenceId) return missing();
    const body = this.input('attendance', raw, true);
    this.match('attendance', context, id, match);
    if (Object.keys(body).some(key => key !== 'present'))
      return fail(
        ErrorKindEnum.VALIDATION,
        'HISTORICAL_OCCURRENCE_IMMUTABLE',
        'O encontro histórico da ocorrência é imutável.'
      );
    if (attendance.present === body.present) {
      return { ...(await this.envelope('attendance', context, attendance)), changed: false };
    }
    const before = (await this.envelope('attendance', context, attendance, false)).data;
    attendance.present = body.present as boolean;
    await this.save(context, attendance, false);
    await this.audit('attendance', context, attendance, before);
    return { ...(await this.envelope('attendance', context, attendance)), changed: true };
  }

  async advanceClosedAttendanceVersion(context: TokenData, id: string, match: unknown) {
    const attendance = (await this.attendances.find(context.masterId, id)) ?? missing();
    if (!attendance.realizedOccurrenceId) return missing();
    this.match('attendance', context, id, match);
    // The new value belongs to the frozen offering. Keep the shared roster mark.
    await this.attendances.update(context.masterId, attendance);
    return this.attendances.version(context.masterId, id);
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
  async createIndividualGrade(
    context: TokenData,
    input: Parameters<AcademicIndividualGradeFacade['createIndividualGrade']>[1]
  ) {
    return this.unitOfWork.write(async () => {
      const { attempt } = input;
      if (
        attempt.state === 'ended' &&
        context.role !== RoleUsersEnum.MASTER &&
        context.role !== RoleUsersEnum.ADMINISTRATOR
      )
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não permitida.');
      const body = this.input('note', input.body);
      const { evaluationId, studentId, score } = body as {
        evaluationId: string;
        studentId: string;
        score: number;
      };
      if (attempt.studentId !== studentId) return missing();
      await this.authorize('note', context, Action.CREATE, this.refs(body), attempt);

      const exactScore = academicDecimal(input.scoreLexeme);

      await this.grade(context, evaluationId, score, studentId, undefined, {
        attempt,
        score: exactScore,
      });
      const note = new Note({
        evaluation: evaluationId,
        student: studentId,
        note: score,
        exactScore: exactScore.toString(),
        attemptId: attempt.id,
      });
      await this.save(context, note, true);
      const data = await this.projectGrade(context, note);
      return { data, meta: { version: data.version } };
    });
  }

  correctIndividualGrade(
    context: TokenData,
    input: Parameters<AcademicIndividualGradeFacade['correctIndividualGrade']>[1]
  ) {
    return this.unitOfWork.write(async () => {
      const { attempt, gradeId, match, reason } = input;
      if (
        attempt.state === 'ended' &&
        context.role !== RoleUsersEnum.MASTER &&
        context.role !== RoleUsersEnum.ADMINISTRATOR
      )
        return fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não permitida.');
      await this.authorize('note', context, Action.UPDATE, { id: gradeId });
      const note = (await this.notes.find(context.masterId, gradeId)) ?? missing();
      if (note.attemptId !== attempt.id || note.student !== attempt.studentId)
        return domain();
      this.match('note', context, gradeId, match);
      const score = academicDecimal(input.score);
      await this.grade(context, note.evaluation, note.note, note.student, gradeId, {
        attempt,
        score,
      });
      await this.updateExactGrade(context, note, score, reason);
      const data = await this.projectGrade(context, note);
      return { data, meta: { version: data.version } };
    });
  }

  deactivateIndividualGrade(
    context: TokenData,
    input: { gradeId: string; match: unknown; attempt: AcademicGradingAttempt }
  ) {
    return this.unitOfWork.write(async () => {
      const { gradeId, match, attempt } = input;
      await this.authorize('note', context, Action.DELETE, { id: gradeId });
      const note = (await this.notes.find(context.masterId, gradeId)) ?? missing();
      if (note.attemptId !== attempt.id || note.student !== attempt.studentId)
        return missing();
      this.match('note', context, gradeId, match);
      if (note.isActive) {
        const before = (await this.envelope('note', context, note, false)).data;
        note.deactivate();
        await this.save(context, note, false);
        await this.audit('note', context, note, before);
      }
      return this.projectGrade(context, note);
    });
  }

  private async updateExactGrade(
    context: TokenData,
    note: Note,
    score: AcademicDecimal,
    reason?: string
  ) {
    if (
      note.exactScore !== undefined &&
      score.compare(AcademicDecimal.parse(note.exactScore)) === 0
    )
      return;
    const before = (await this.envelope('note', context, note, false)).data;
    note.setExactScore(score);
    await this.save(context, note, false);
    await this.audit('note', context, note, before, reason);
  }

  private async projectGrade(context: TokenData, note: Note) {
    const student = (
      await this.people.authorizedProfileDisplays(context, RoleUsersEnum.STUDENT, [
        note.student,
      ])
    )[0];

    return {
      id: note.id.value,
      version: this.notes.version(context.masterId, note.id.value),
      state: note.state,
      evaluationId: note.evaluation,
      studentId: note.student,
      score: note.note,
      ...(note.exactScore === undefined ? {} : { exactScore: note.exactScore }),
      ...(note.attemptId === undefined ? {} : { attemptId: note.attemptId }),
      student,
    };
  }

  async writeBatchGrade(
    context: TokenData,
    evaluationId: string,
    item: GradeBatchItem,
    attempt: AcademicGradingAttempt
  ) {
    const score = academicDecimal(item.score);
    if (item.expected.kind === 'absent') {
      const result = await this.createIndividualGrade(context, {
        body: { evaluationId, studentId: item.studentId, score: Number(item.score) },
        scoreLexeme: item.score,
        attempt,
      });
      return result.data;
    }

    const note = await this.notes.find(context.masterId, item.expected.gradeId);
    if (
      !note ||
      !note.isActive ||
      note.isPending ||
      note.evaluation !== evaluationId ||
      note.student !== item.studentId ||
      note.attemptId !== attempt.id ||
      this.notes.version(context.masterId, note.id.value) !== item.expected.version
    )
      return collision();

    await this.authorize('note', context, Action.UPDATE, { id: note.id.value });
    await this.grade(context, evaluationId, note.note, item.studentId, note.id.value, {
      attempt,
      score,
    });
    await this.updateExactGrade(context, note, score);
    return this.projectGrade(context, note);
  }

  async advanceEvaluation(context: TokenData, evaluationId: string): Promise<number> {
    await this.authorize('evaluation', context, Action.UPDATE, { id: evaluationId });
    const evaluation =
      (await this.evaluations.find(context.masterId, evaluationId)) ?? missing();
    await this.evaluations.update(context.masterId, evaluation);
    return this.evaluations.version(context.masterId, evaluationId);
  }

  private async currentEvaluations(organizationId: string, lessonId: string) {
    const records = this.evaluations.findByLesson
      ? await this.evaluations.findByLesson(organizationId, lessonId)
      : (
          await this.evaluations.findAll(organizationId, Number.MAX_SAFE_INTEGER, 0)
        ).filter(evaluation => evaluation.lesson === lessonId);
    return records.filter(evaluation => evaluation.isActive && !evaluation.isPending);
  }

  private maximum(evaluation: Evaluation, linked: boolean): string {
    if (evaluation.exactMaximum !== undefined) return evaluation.exactMaximum;
    if (linked)
      return fail(
        ErrorKindEnum.VALIDATION,
        'ACADEMIC_SCALE_MAPPING_REQUIRED',
        'A avaliação precisa de uma escala acadêmica válida.'
      );
    return String(evaluation.value);
  }

  async distributionEvaluations(context: TokenData, lessonId: string, linked: boolean) {
    return this.unitOfWork.read(async () => {
      await this.authorize('evaluation', context, Action.FIND_ALL);
      await this.lessons.getLesson(context, lessonId);
      return (await this.currentEvaluations(context.masterId, lessonId))
        .map(evaluation => ({
          evaluationId: evaluation.id.value,
          version: this.evaluations.version(context.masterId, evaluation.id.value),
          maximum: this.maximum(evaluation, linked),
        }))
        .sort((a, b) => a.evaluationId.localeCompare(b.evaluationId));
    });
  }

  async replaceDistributionMaxima(
    context: TokenData,
    lessonId: string,
    evaluations: AcademicDistribution['evaluations']
  ): Promise<void> {
    return this.unitOfWork.write(async () => {
      await this.policies.verifyPolicies(Module.EVALUATION, Action.UPDATE, context);
      await this.lessons.getLesson(context, lessonId);
      const selected = new Map(evaluations.map(row => [row.evaluationId, row]));
      const current = await this.currentEvaluations(context.masterId, lessonId);
      if (selected.size !== evaluations.length || selected.size !== current.length)
        return domain();

      const changes = current.map(evaluation => {
        const id = evaluation.id.value;
        const proposed = selected.get(id);
        if (!proposed) return domain();
        if (proposed.version !== this.evaluations.version(context.masterId, id)) {
          return fail(
            ErrorKindEnum.CONFLICT,
            'VERSION_CONFLICT',
            'Versão desatualizada.'
          );
        }
        return {
          evaluation,
          before: academicMaximum(this.maximum(evaluation, true)),
          after: academicMaximum(proposed.maximum),
        };
      });
      const grades = (
        await this.notes.findAll(context.masterId, Number.MAX_SAFE_INTEGER, 0)
      ).filter(note => note.isActive && !note.isPending);

      for (const change of changes) {
        const { evaluation, before, after } = change;
        if (before.compare(after) === 0) continue;
        const previousEvaluation = (
          await this.envelope('evaluation', context, evaluation, false)
        ).data;
        await this.rescaleNotes(context, evaluation.id.value, before, after, grades);
        evaluation.setExactMaximum(after);
        await this.save(context, evaluation, false);
        await this.audit('evaluation', context, evaluation, previousEvaluation);
      }
    });
  }

  private async rescaleNotes(
    context: TokenData,
    evaluationId: string,
    previous: AcademicDecimal,
    maximum: AcademicDecimal,
    notes: readonly Note[]
  ) {
    for (const note of notes) {
      if (note.evaluation !== evaluationId || !note.isActive || note.isPending) continue;
      if (note.exactScore === undefined)
        return fail(
          ErrorKindEnum.VALIDATION,
          'ACADEMIC_SCALE_MAPPING_REQUIRED',
          'A nota precisa de um valor acadêmico mapeado.'
        );
      const before = (await this.envelope('note', context, note, false)).data;
      note.setExactScore(
        rescaledGrade(AcademicDecimal.parse(note.exactScore), previous, maximum)
      );
      await this.save(context, note, false);
      await this.audit('note', context, note, before);
    }
  }

  async readGradingFacts(organizationId: string, lessonId: string, studentId: string) {
    return this.unitOfWork.read(async () => {
      const records = await this.currentEvaluations(organizationId, lessonId);
      const evaluations = records.map((evaluation): GradingEvaluation => {
        const id = evaluation.id.value;
        const application = evaluation.application;
        const reference = {
          id,
          version: this.evaluations.version(organizationId, id),
          exactMaximum: evaluation.exactMaximum,
        };
        return application?.status === 'applied'
          ? {
              ...reference,
              applicationStatus: 'applied',
              assessedOn: application.assessedOn,
              appliedAt: application.appliedAt,
            }
          : { ...reference, applicationStatus: application?.status ?? 'legacy' };
      });
      const ids = new Set(evaluations.map(evaluation => evaluation.id));
      const grades = (
        await this.notes.findAll(organizationId, Number.MAX_SAFE_INTEGER, 0)
      )
        .filter(
          note =>
            note.isActive &&
            !note.isPending &&
            note.student === studentId &&
            ids.has(note.evaluation)
        )
        .map(note => ({
          id: note.id.value,
          evaluationId: note.evaluation,
          studentId,
          attemptId: note.attemptId,
          exactScore: note.exactScore,
        }));
      return { evaluations, grades };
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
  private application(
    body: Record<string, unknown>,
    linked: LinkedEvaluationWrite,
    previous?: EvaluationApplication
  ): EvaluationApplication {
    const status = body.applicationStatus ?? previous?.status;
    const assessedOn = body.assessedOn ?? previous?.assessedOn;
    if (
      !isCivilDate(assessedOn) ||
      linked.periods.some(
        period => assessedOn < period.startsOn || assessedOn > period.endsOn
      )
    )
      return domain();

    if (
      status === 'planned' &&
      previous?.status !== 'applied' &&
      body.appliedAt === undefined
    ) {
      return { status, assessedOn };
    }
    if (status !== 'applied') return domain();

    if (body.applicationStatus === undefined && previous?.status === 'applied') {
      if (body.appliedAt !== undefined || assessedOn !== previous.assessedOn)
        return domain();
      return previous;
    }
    if (
      body.assessedOn === undefined ||
      !isValidApplicationInstant(body.appliedAt, assessedOn, linked.now)
    ) {
      return domain();
    }
    return {
      status,
      assessedOn,
      appliedAt: body.appliedAt,
      confirmedAt:
        previous?.status === 'applied' && previous.appliedAt === body.appliedAt
          ? previous.confirmedAt
          : linked.now,
    };
  }

  private async validateEvaluationMaximum(
    context: TokenData,
    lessonId: string,
    ceiling: string,
    maximum: AcademicDecimal,
    evaluationId?: string
  ) {
    const rows = await this.currentEvaluations(context.masterId, lessonId);
    const evaluations = rows
      .filter(row => row.id.value !== evaluationId)
      .map(row => ({
        evaluationId: row.id.value,
        version: this.evaluations.version(context.masterId, row.id.value),
        maximum: this.maximum(row, true),
      }));
    distribution(
      lessonId,
      ceiling,
      [
        ...evaluations,
        { evaluationId: evaluationId ?? '', version: 1, maximum: maximum.toString() },
      ],
      []
    );
  }

  private isHistoricallyRequired(
    attempt: AcademicGradingAttempt,
    id: string,
    application: EvaluationApplication | undefined
  ): boolean {
    return attempt.state === 'ended' && attempt.localEvaluationIds.includes(id) &&
      application?.status === 'applied' && isRequiredAfterWithdrawal(
        application,
        attempt.participationFrom,
        attempt.closure.effectiveThrough,
        attempt.closure.recordedAt
      );
  }

  private preservesHistoricalApplication(
    id: string,
    previous: EvaluationApplication | undefined,
    next: EvaluationApplication,
    attempts: readonly AcademicGradingAttempt[]
  ) {
    if (attempts.some(attempt =>
      this.isHistoricallyRequired(attempt, id, previous) &&
      !this.isHistoricallyRequired(attempt, id, next)
    )) return domain();
  }

  async authorizeEvaluationWrite(
    context: TokenData,
    action: Action.CREATE | Action.UPDATE | Action.DELETE,
    references: { id?: string; lesson?: string; teacher?: string }
  ): Promise<void> {
    await this.authorize('evaluation', context, action, references);
  }

  async create(
    k: RecordKind,
    t: TokenData,
    raw: unknown,
    key: unknown,
    linked?: LinkedEvaluationWrite
  ): Promise<Envelope> {
    return this.unitOfWork.write(async () => {
      const b = this.input(k, raw, false, k === 'evaluation' && !!linked);
      await this.authorize(k, t, Action.CREATE, this.refs(b));
      if (typeof key !== 'string' || key.length < 16 || key.length > 128) bad();
      const scope = JSON.stringify([t.masterId, t.email, t.role, k, key]),
        fingerprint = JSON.stringify(stable(linked ? [b, linked.maxScoreLexeme] : b));
      const previous = linked ? undefined : this.state.replay(scope);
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
      if (!linked)
        await this.requireLegacyWrite(
          k,
          t,
          b.lessonId as string | undefined,
          b.evaluationId as string | undefined
        );
      linked?.requireOpen();
      let e: Entity;
      if (k === 'evaluation') {
        const lesson = b.lessonId as string;
        const maximum = linked && academicMaximum(linked.maxScoreLexeme);
        if (linked && maximum) {
          await this.validateEvaluationMaximum(t, lesson, linked.ceiling, maximum);
        }
        e = new Evaluation({
          lesson,
          teacher: b.teacherId as string,
          type: b.type as string,
          value: b.maxScore as number,
          exactMaximum: maximum ? maximum.toString() : undefined,
          application: linked ? this.application(b, linked) : undefined,
        });
      } else if (k === 'note') {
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
        const lessonId = b.lessonId as string;
        const linkedLesson = this.linkedLesson(t, lessonId);
        if (!linkedLesson) await this.temporal(t, lessonId, b);
        const existing = await this.attendanceCollision(t, lessonId, b);
        if (!existing && linkedLesson) return this.missingAcademicOccurrence();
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
      if (!linked) {
        this.state.remember(scope, {
          fingerprint,
          id: e.id.value,
          expires: Date.now() + 86400000,
        });
      }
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
    match: unknown,
    linked?: LinkedEvaluationWrite
  ): Promise<Envelope> {
    return this.unitOfWork.write(async () => {
      const b = this.input(k, raw, true, k === 'evaluation' && !!linked);
      await this.authorize(k, t, Action.UPDATE, { id });
      const e = await this.find(k, t, id);
      if (!linked) {
        if (e instanceof Evaluation) {
          await this.requireLegacyWrite(k, t, e.lesson);
          if (typeof b.lessonId === 'string' && b.lessonId !== e.lesson)
            await this.requireLegacyWrite(k, t, b.lessonId);
        } else if (e instanceof Note) {
          await this.requireLegacyWrite(k, t, undefined, e.evaluation);
        } else {
          this.requireOpenLesson(t, e.lesson);
        }
      }
      this.match(k, t, id, match);
      const before = (await this.envelope(k, t, e, false)).data;
      await this.authorize(k, t, Action.UPDATE, { id, ...this.refs(b) });
      if (e instanceof Evaluation && linked) {
        linked.requireOpen();
        if (b.lessonId !== undefined && b.lessonId !== e.lesson) return domain();
        const application = this.application(b, linked, e.application);
        this.preservesHistoricalApplication(
          id,
          e.application,
          application,
          linked.attempts
        );
        if (b.maxScore !== undefined) {
          const previous = academicMaximum(this.maximum(e, true));
          const maximum = academicMaximum(linked.maxScoreLexeme);
          await this.validateEvaluationMaximum(t, e.lesson, linked.ceiling, maximum, id);
          if (maximum.compare(previous) !== 0) {
            await this.rescaleNotes(
              t,
              id,
              previous,
              maximum,
              await this.notes.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0)
            );
            e.setExactMaximum(maximum);
          }
        }
        if (b.teacherId !== undefined) e.teacher = b.teacherId as string;
        if (b.type !== undefined) e.type = b.type as string;
        e.setApplication(application);
      } else if (e instanceof Evaluation) {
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
        if (e.realizedOccurrenceId) return this.missingAcademicOccurrence();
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
    match: unknown,
    linked?: LinkedEvaluationWrite
  ): Promise<void> {
    return this.unitOfWork.write(async () => {
      await this.authorize(k, t, Action.DELETE, { id });
      const e = await this.find(k, t, id);
      if (e instanceof Evaluation) {
        if (linked) {
          linked.requireOpen();
          const grades = await this.notes.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0);
          if (linked.coveredEvaluationIds.includes(id) ||
              linked.attempts.some(attempt => this.isHistoricallyRequired(attempt, id, e.application)) ||
              grades.some(grade => grade.evaluation === id)) {
            fail(ErrorKindEnum.CONFLICT, 'DEPENDENT_ACADEMIC_RECORDS', 'A avaliação tem registros acadêmicos dependentes.');
          }
        } else {
          await this.requireLegacyWrite(k, t, e.lesson);
        }
      }
      if (e instanceof Note) await this.requireLegacyWrite(k, t, undefined, e.evaluation);
      if (e instanceof Attendance) this.requireOpenLesson(t, e.lesson);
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
      this.requireOpenLesson(t, e.lesson);
      if (e.realizedOccurrenceId) return this.missingAcademicOccurrence();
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
