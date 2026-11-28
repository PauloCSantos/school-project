import type { AdvanceAcademicFulfillment } from '@/modules/subject-curriculum-management/application/public';
import { randomUUID } from 'crypto';
import {
  ErrorKindEnum,
  FunctionCalledEnum as Action,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import { AcademicRatio } from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import {
  isAcademicCommandKey,
  type AcademicOperationReceipts,
  type AcademicReceiptCommand,
} from '@/modules/@shared/application/operation-receipts';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  academicInterval,
  type OfferingLessonFacade,
} from '@/modules/schedule-lesson-management/application/public';
import {
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  academicNotFound,
  checkVersion,
  integerInRange,
  recordWithFields,
  type AcademicGradingAttempt,
  type AcademicOfferingScheduleFacade,
  type AcademicStructureOperations,
} from '@/modules/subject-curriculum-management/application/public';
import { isCivilDate } from '../../domain/entity/evaluation-application';
import {
  changeAcademicOccurrenceState,
  declareAcademicOccurrence,
  type AcademicOccurrenceSnapshot,
  type AcademicOccurrenceState,
  type RealizedAcademicOccurrence,
} from '../../domain/entity/realized-academic-occurrence.entity';
import type { AcademicOccurrenceGateway } from '../gateway/academic-occurrence.gateway';
import type { RecordsStateGateway } from '../gateway/records-state.gateway';
import type { AcademicAttendanceResult, AcademicOccurrenceRosterEntry } from '../public';
import type { AcademicRecordsService } from './academic-records.service';

export const occurrencePath = '/api/v1/academic/occurrences';
const marksPath = '/api/v1/attendance-occurrences';
const dateFilters = ['lessonId', 'dateFrom', 'dateTo'] as const;
const weekdays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
const presenceFields = [
  'lessonId',
  'studentId',
  'occurredOn',
  'weekday',
  'startTime',
  'present',
];

type AttendanceMutation =
  | { method: 'PATCH'; action: Action.UPDATE; path: string; body: unknown }
  | {
      method: 'PUT' | 'POST' | 'DELETE';
      action: Action.ADD | Action.REMOVE;
      path: string;
      body: { present: boolean };
    };

function occurrenceId(value: unknown): string {
  return academicId(value) ? value.toLowerCase() : academicBadRequest();
}

function occurrenceState(value: unknown): AcademicOccurrenceState {
  return value === 'realized' || value === 'cancelled' ? value : academicBadRequest();
}

function project({
  eligibleParticipants: _coverage,
  ...data
}: AcademicOccurrenceSnapshot) {
  return data;
}

function clock(minute: number): string {
  return [Math.floor(minute / 60), minute % 60]
    .map(n => String(n).padStart(2, '0'))
    .join(':');
}

function validWeekday(value: unknown): boolean {
  return typeof value === 'string' && weekdays.includes(value);
}

function validStartTime(value: unknown): boolean {
  return typeof value === 'string' && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
}

function commandPayload(
  input: Record<string, unknown>
): AcademicReceiptCommand['payload'] {
  return input as AcademicReceiptCommand['payload'];
}

function forbidden(): never {
  throw new AppError(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não permitida.');
}

export class AcademicOccurrencesService {
  constructor(
    private readonly d: {
      unitOfWork: UnitOfWork;
      advanceFulfillment?: AdvanceAcademicFulfillment;
      occurrences: AcademicOccurrenceGateway;
      lessons: Pick<OfferingLessonFacade, 'getOfferingLesson' | 'listOfferingLessons'>;
      offerings: Pick<
        AcademicOfferingScheduleFacade,
        'offering' | 'offeringIds' | 'advanceOfferings'
      >;
      attempts: (
        context: TokenData,
        lessonId: string
      ) => readonly AcademicGradingAttempt[];
      student: (context: TokenData) => Promise<string>;
      page: AcademicStructureOperations['page'];
      receipts: AcademicOperationReceipts;
      journal: RecordsStateGateway;
      records: Pick<
        AcademicRecordsService,
        | 'authorizeAttendanceWrite'
        | 'linkedAttendanceMarks'
        | 'createLinkedAttendance'
        | 'updateLinkedAttendance'
        | 'get'
      >;
    }
  ) {
    for (const [operation, action] of [
      ['declareAcademicOccurrence', Action.CREATE],
      ['setAcademicOccurrenceState', Action.UPDATE],
    ] as const) {
      d.receipts.registerAuthorization(operation, async (context, [, lessonId]) => {
        await this.authorizeLessonWrite(context, lessonId, action);
      });
    }
    for (const [operation, action] of [
      ['createAttendanceOccurrence', Action.CREATE],
      ['updateAttendanceOccurrence', Action.UPDATE],
      ['markStudentPresent', Action.ADD],
      ['markStudentAbsent', Action.REMOVE],
    ] as const) {
      d.receipts.registerAuthorization(
        operation,
        async (context, [attendanceId, lessonId]) => {
          await this.authorizeLessonWrite(context, lessonId, action);
          await d.records.get('attendance', context, attendanceId);
        }
      );
    }
  }

  private coverage(
    context: TokenData,
    attempt: AcademicGradingAttempt,
    on: string
  ): boolean {
    const offering = this.d.offerings.offering(context, attempt.offeringId);
    return (
      on >= offering.startsOn &&
      on <= offering.endsOn &&
      on >= attempt.participationFrom &&
      (!attempt.participationTo || on <= attempt.participationTo) &&
      (attempt.state === 'active' || on <= attempt.closure.effectiveThrough)
    );
  }

  private eligible(context: TokenData, lessonId: string, on: string) {
    return this.d
      .attempts(context, lessonId)
      .filter(attempt => this.coverage(context, attempt, on));
  }

  private manage(context: TokenData): void {
    if (
      context.role !== RoleUsersEnum.TEACHER &&
      context.role !== RoleUsersEnum.MASTER &&
      context.role !== RoleUsersEnum.ADMINISTRATOR
    )
      forbidden();
  }

  private async authorizeLessonWrite(
    context: TokenData,
    lessonId: string,
    action: Action
  ) {
    this.manage(context);
    await this.d.records.authorizeAttendanceWrite(context, action, { lessonId });
    return this.d.lessons.getOfferingLesson(context, lessonId);
  }

  private affected(context: TokenData, lessonId: string) {
    const ids = this.d.offerings.offeringIds(context, lessonId);
    if (!ids.length)
      return academicInvalid(
        'ACADEMIC_MAPPING_REQUIRED',
        'A aula precisa estar vinculada a uma realização.'
      );
    const offerings = ids.map(id => this.d.offerings.offering(context, id));
    if (offerings.some(offer => offer.state !== 'open'))
      return academicConflict(
        'OFFERING_CONCLUDED',
        'A realização concluída permanece preservada.'
      );
    return offerings;
  }

  private occurrence(context: TokenData, id: string): AcademicOccurrenceSnapshot {
    return (
      this.d.occurrences.find(context.masterId, occurrenceId(id)) ?? academicNotFound()
    );
  }

  private async authorizeRead(
    context: TokenData,
    occurrence: AcademicOccurrenceSnapshot
  ) {
    if (context.role === RoleUsersEnum.STUDENT) {
      const student = await this.d.student(context);
      if (
        !this.eligible(context, occurrence.lessonId, occurrence.occurredOn).some(
          attempt => attempt.studentId === student
        )
      )
        return academicNotFound();
    } else {
      await this.d.lessons.getOfferingLesson(context, occurrence.lessonId);
    }
  }

  async get(context: TokenData, id: string) {
    return this.d.unitOfWork.read(async () => {
      const occurrence = this.occurrence(context, id);
      await this.authorizeRead(context, occurrence);
      return project(occurrence);
    });
  }

  async list(context: TokenData, query: Record<string, unknown>) {
    return this.d.unitOfWork.read(async () => {
      const { lessonId: rawId, dateFrom, dateTo } = query;
      const lessonId = rawId === undefined ? undefined : occurrenceId(rawId);
      if (
        (dateFrom !== undefined && !isCivilDate(dateFrom)) ||
        (dateTo !== undefined && !isCivilDate(dateTo)) ||
        (typeof dateFrom === 'string' && typeof dateTo === 'string' && dateFrom > dateTo)
      )
        return academicBadRequest();
      const rows = this.d.occurrences.list(context.masterId, lessonId);
      const authorized =
        context.role === RoleUsersEnum.STUDENT
          ? await this.visibleStudentOccurrences(context, rows, lessonId)
          : await this.visibleLessonOccurrences(context, rows, lessonId);
      const data = authorized
        .filter(
          row =>
            (!dateFrom || row.occurredOn >= dateFrom) &&
            (!dateTo || row.occurredOn <= dateTo)
        )
        .sort((one, other) => one.id.localeCompare(other.id))
        .map(project);
      return this.d.page(
        data,
        query,
        this.scope(context, ['occurrences', lessonId, dateFrom, dateTo]),
        dateFilters
      );
    });
  }

  private async visibleStudentOccurrences(
    context: TokenData,
    rows: AcademicOccurrenceSnapshot[],
    lessonId?: string
  ) {
    const student = await this.d.student(context);
    if (
      lessonId &&
      !this.d.attempts(context, lessonId).some(attempt => attempt.studentId === student)
    )
      return academicNotFound();
    return rows.filter(row =>
      this.eligible(context, row.lessonId, row.occurredOn).some(
        attempt => attempt.studentId === student
      )
    );
  }

  private async visibleLessonOccurrences(
    context: TokenData,
    rows: AcademicOccurrenceSnapshot[],
    lessonId?: string
  ) {
    if (lessonId) {
      await this.d.lessons.getOfferingLesson(context, lessonId);
      return rows;
    }
    const allowed = new Set(
      (await this.d.lessons.listOfferingLessons(context)).map(lesson => lesson.id)
    );
    return rows.filter(row => allowed.has(row.lessonId));
  }

  private scope(context: TokenData, fields: readonly unknown[]) {
    return [context.masterId, context.email, context.role, ...fields];
  }

  async roster(context: TokenData, id: string, query: Record<string, unknown>) {
    return this.d.unitOfWork.read(async () => {
      this.manage(context);
      const occurrence = this.occurrence(context, id);
      await this.authorizeRead(context, occurrence);
      const recorded = await this.d.records.linkedAttendanceMarks(
        context,
        new Set([occurrence.id])
      );
      const marks = new Map(recorded.map(row => [row.studentId, row]));
      const rows: AcademicOccurrenceRosterEntry[] = this.eligible(
        context,
        occurrence.lessonId,
        occurrence.occurredOn
      )
        .sort((one, other) => one.id.localeCompare(other.id))
        .map(attempt => {
          const base = { studentId: attempt.studentId, attemptId: attempt.id };
          const mark = marks.get(attempt.studentId);
          return mark
            ? {
                ...base,
                status: 'recorded',
                attendanceId: mark.id,
                attendanceVersion: mark.version,
                present: mark.present,
              }
            : { ...base, status: 'pending' };
        });
      return this.d.page(rows, query, this.scope(context, ['roster', occurrence.id]));
    });
  }

  async declare(context: TokenData, raw: unknown, key: unknown) {
    const body = recordWithFields(raw, [
      'lessonId',
      'lessonVersion',
      'occurredOn',
      'meetingId',
      'state',
    ]);
    if (
      !body ||
      !isCivilDate(body.occurredOn) ||
      !integerInRange(body.lessonVersion, 1, Number.MAX_SAFE_INTEGER)
    )
      return academicBadRequest();
    const payload = {
      lessonId: occurrenceId(body.lessonId),
      lessonVersion: body.lessonVersion,
      meetingId: occurrenceId(body.meetingId),
      occurredOn: body.occurredOn,
      state: occurrenceState(body.state),
    };
    if (!isAcademicCommandKey(key)) return academicBadRequest();
    const authorize = (requester: TokenData) =>
      this.authorizeLessonWrite(requester, payload.lessonId, Action.CREATE);
    const receipt = await this.d.receipts.execute(context, {
      address: { key, method: 'POST', path: occurrencePath },
      operationId: 'declareAcademicOccurrence',
      payload,
      preconditions: null,
      authorize: async requester => {
        await authorize(requester);
      },
      apply: async () => {
        const lesson = await authorize(context);
        checkVersion('"' + payload.lessonVersion + '"', lesson.version);
        if (lesson.state !== 'active') return academicNotFound();
        const affected = this.affected(context, lesson.id);
        const meeting = lesson.meetings.find(row => row.id === payload.meetingId);
        const interval =
          meeting &&
          academicInterval(meeting.weekday, meeting.startTime, lesson.durationMinutes);
        const weekday = weekdays[new Date(payload.occurredOn).getUTCDay()];
        if (
          !interval ||
          interval.weekday !== weekday ||
          !affected.some(
            row => payload.occurredOn >= row.startsOn && payload.occurredOn <= row.endsOn
          )
        )
          return academicInvalid(
            'INVALID_OCCURRENCE',
            'Use um encontro da aula e uma data atendida pela realização.'
          );
        if (
          this.d.occurrences
            .list(context.masterId, lesson.id)
            .some(
              row =>
                row.occurredOn === payload.occurredOn &&
                row.meetingId === payload.meetingId
            )
        )
          return academicConflict('OCCURRENCE_EXISTS', 'A ocorrência já foi declarada.');
        const occurrence = declareAcademicOccurrence({
          id: randomUUID(),
          lessonId: lesson.id,
          occurredOn: payload.occurredOn,
          meetingId: payload.meetingId,
          state: payload.state,
          ...interval,
          eligibleParticipants: this.eligible(context, lesson.id, payload.occurredOn).map(
            attempt => ({ attemptId: attempt.id, studentId: attempt.studentId })
          ),
        });
        this.d.occurrences.save(context.masterId, occurrence);
          this.d.advanceFulfillment?.(context.masterId, { lessonId: occurrence.lessonId });
        this.d.offerings.advanceOfferings(
          context,
          affected.map(row => row.id)
        );
        const result = project(occurrence);
        this.audit(context, result.id, 0, {}, result);
        return { resourceIds: [result.id, lesson.id], result };
      },
    });
    const data = receipt.result as RealizedAcademicOccurrence;
    return { data, meta: { version: data.version }, receiptId: receipt.receiptId };
  }

  async setState(
    context: TokenData,
    id: string,
    raw: unknown,
    match: unknown,
    key: unknown
  ) {
    this.manage(context);
    const body = recordWithFields(raw, ['state', 'reason']);
    const reason = body?.reason;
    if (
      !body ||
      typeof reason !== 'string' ||
      !reason.trim() ||
      [...reason].length > 500 ||
      !isAcademicCommandKey(key)
    )
      return academicBadRequest();
    const payload = { state: occurrenceState(body.state), reason: reason.trim() };
    const target = occurrenceId(id);
    const receipt = await this.d.receipts.execute(context, {
      address: { key, method: 'PUT', path: occurrencePath + '/' + id + '/state' },
      operationId: 'setAcademicOccurrenceState',
      payload,
      preconditions: typeof match === 'string' ? match : null,
      authorize: async requester => {
        await this.authorizeLessonWrite(
          requester,
          this.occurrence(requester, target).lessonId,
          Action.UPDATE
        );
      },
      apply: async () => {
        const current = this.occurrence(context, target);
        const affected = this.affected(context, current.lessonId);
        checkVersion(match, current.version);
        const updated = changeAcademicOccurrenceState(current, payload.state);
        this.d.occurrences.save(context.masterId, updated);
        this.d.advanceFulfillment?.(context.masterId, { lessonId: updated.lessonId });
        this.d.offerings.advanceOfferings(
          context,
          affected.map(row => row.id)
        );
        const result = project(updated);
        this.audit(
          context,
          result.id,
          current.version,
          project(current),
          result,
          payload.reason
        );
        return { resourceIds: [result.id, result.lessonId], result };
      },
    });
    const data = receipt.result as RealizedAcademicOccurrence;
    return { data, meta: { version: data.version }, receiptId: receipt.receiptId };
  }

  private audit(
    context: TokenData,
    id: string,
    previousVersion: number,
    before: Record<string, unknown>,
    after: RealizedAcademicOccurrence,
    reason?: string
  ) {
    const { masterId, email, role } = context;
    this.d.journal.appendAudit({
      kind: 'academic-occurrence',
      id,
      actor: { masterId, email, role },
      previousVersion,
      version: after.version,
      before,
      after,
      ...(reason ? { reason } : {}),
    });
  }

  private requireMarkable(
    context: TokenData,
    occurrence: AcademicOccurrenceSnapshot,
    studentId: string
  ) {
    if (occurrence.state !== 'realized')
      return academicInvalid(
        'INVALID_OCCURRENCE',
        'A ocorrência precisa estar realizada.'
      );
    if (
      !this.eligible(context, occurrence.lessonId, occurrence.occurredOn).some(
        attempt => attempt.studentId === studentId
      )
    )
      return academicNotFound();
  }

  async createMark(context: TokenData, raw: unknown, key: unknown) {
    if (!isAcademicCommandKey(key)) return academicBadRequest();
    const body = recordWithFields(raw, [...presenceFields, 'realizedOccurrenceId']);
    if (!body) return academicBadRequest();
    const { realizedOccurrenceId, ...mark } = body;
    const id = occurrenceId(realizedOccurrenceId);
    const lessonId = occurrenceId(mark.lessonId);
    const studentId = occurrenceId(mark.studentId);
    if (
      !isCivilDate(mark.occurredOn) ||
      !validWeekday(mark.weekday) ||
      !validStartTime(mark.startTime) ||
      typeof mark.present !== 'boolean'
    )
      return academicBadRequest();
    const receipt = await this.d.receipts.execute(context, {
      address: { key, method: 'POST', path: marksPath },
      operationId: 'createAttendanceOccurrence',
      payload: commandPayload({ ...mark, lessonId, studentId, realizedOccurrenceId: id }),
      preconditions: null,
      authorize: async requester => {
        await this.authorizeLessonWrite(requester, lessonId, Action.CREATE);
        const occurrence = this.occurrence(requester, id);
        if (occurrence.lessonId !== lessonId)
          await this.authorizeRead(requester, occurrence);
      },
      apply: async () => {
        const occurrence = this.occurrence(context, id);
        if (
          occurrence.lessonId !== lessonId ||
          occurrence.occurredOn !== mark.occurredOn ||
          occurrence.weekday !== mark.weekday ||
          clock(occurrence.startMinute) !== mark.startTime
        )
          return academicInvalid(
            'INVALID_OCCURRENCE',
            'A marcação precisa corresponder ao encontro histórico.'
          );
        const affected = this.affected(context, lessonId);
        this.requireMarkable(context, occurrence, studentId);
        const { data, changed } = await this.d.records.createLinkedAttendance(
          context,
          id,
          { ...mark, lessonId, studentId }
        );
        if (changed)
          this.d.offerings.advanceOfferings(
            context,
            affected.map(row => row.id)
          );
        return { resourceIds: [data.id, lessonId, id], result: data };
      },
    });
    const data = receipt.result as Awaited<
      ReturnType<AcademicRecordsService['get']>
    >['data'];
    return { data, meta: { version: data.version }, receiptId: receipt.receiptId };
  }

  async updateMark(
    context: TokenData,
    id: string,
    studentId: string | undefined,
    match: unknown,
    key: unknown,
    mutation: AttendanceMutation
  ) {
    const target = occurrenceId(id);
    if (studentId !== undefined && !academicId(studentId)) return academicBadRequest();
    const body = recordWithFields(mutation.body, [
      'occurredOn',
      'weekday',
      'startTime',
      'present',
    ]);
    if (
      !body ||
      !isAcademicCommandKey(key) ||
      !Object.keys(body).length ||
      ('occurredOn' in body && !isCivilDate(body.occurredOn)) ||
      ('weekday' in body && !validWeekday(body.weekday)) ||
      ('startTime' in body && !validStartTime(body.startTime)) ||
      ('present' in body && typeof body.present !== 'boolean')
    )
      return academicBadRequest();
    const operation =
      mutation.action === Action.ADD
        ? 'markStudentPresent'
        : mutation.action === Action.REMOVE
          ? 'markStudentAbsent'
          : 'updateAttendanceOccurrence';
    const authorize = async (requester: TokenData) => {
      await this.d.records.authorizeAttendanceWrite(requester, mutation.action, {
        attendanceId: target,
      });
      const data = (await this.d.records.get('attendance', requester, target)).data;
      await this.authorizeLessonWrite(requester, data.lessonId!, mutation.action);
      if (studentId !== undefined && data.studentId !== studentId.toLowerCase())
        return academicNotFound();
      return data;
    };
    const receipt = await this.d.receipts.execute(context, {
      address: { key, method: mutation.method, path: mutation.path },
      operationId: operation,
      payload: commandPayload({
        ...body,
        attendanceId: target,
        ...(studentId ? { studentId: studentId.toLowerCase() } : {}),
      }),
      preconditions: typeof match === 'string' ? match : null,
      authorize: async requester => {
        await authorize(requester);
      },
      apply: async () => {
        const current = await authorize(context);
        const occurrence = this.occurrence(
          context,
          current.realizedOccurrenceId ?? academicNotFound()
        );
        const affected = this.affected(context, occurrence.lessonId);
        this.requireMarkable(context, occurrence, current.studentId!);
        const { data, changed } = await this.d.records.updateLinkedAttendance(
          context,
          target,
          match,
          body
        );
        if (changed)
          this.d.offerings.advanceOfferings(
            context,
            affected.map(row => row.id)
          );
        return {
          resourceIds: [data.id, occurrence.lessonId, occurrence.id],
          result: data,
        };
      },
    });
    const data = receipt.result as Awaited<
      ReturnType<AcademicRecordsService['get']>
    >['data'];
    return { data, meta: { version: data.version }, receiptId: receipt.receiptId };
  }

  async attendanceCompleteness(context: TokenData, attempt: AcademicGradingAttempt) {
    const occurrenceIds = this.d.occurrences
      .list(context.masterId, attempt.lessonId)
      .filter(row => row.state === 'realized' && this.coverage(context, attempt, row.occurredOn))
      .map(row => row.id);
    const marks = occurrenceIds.length
      ? (await this.d.records.linkedAttendanceMarks(context, new Set(occurrenceIds)))
          .filter(mark => mark.studentId === attempt.studentId)
      : [];
    const marksByOccurrence = new Map(marks.map(mark => [mark.occurrenceId, mark]));
    return {
      occurrenceIds,
      marks: [...marksByOccurrence.values()],
      missingOccurrenceIds: occurrenceIds.filter(id => !marksByOccurrence.has(id)),
      presentCount: [...marksByOccurrence.values()].filter(mark => mark.present).length,
    };
  }

  async attendanceResult(
    context: TokenData,
    attempt: AcademicGradingAttempt
  ): Promise<AcademicAttendanceResult> {
    const { occurrenceIds, missingOccurrenceIds, presentCount } =
      await this.attendanceCompleteness(context, attempt);
    const realizedCount = occurrenceIds.length;
    const complete = realizedCount > 0 && missingOccurrenceIds.length === 0;
    return {
      attendanceStatus: complete
        ? 'calculated'
        : !realizedCount && attempt.state === 'ended' ? 'not_assessable' : 'pending',
      attendancePercent: complete
        ? AcademicRatio.fromFraction(BigInt(presentCount) * 100n, BigInt(realizedCount))
            .publish()
            .toString()
        : null,
      presentCount,
      realizedCount,
    };
  }
}
