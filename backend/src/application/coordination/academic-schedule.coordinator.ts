import { randomUUID } from 'crypto';
import {
  AcademicOperationReceipts,
  isAcademicCommandKey,
  type AcademicReceiptCommand,
} from '@/modules/@shared/application/operation-receipts';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import {
  FunctionCalledEnum as Action,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  academicInterval,
  academicIntervalsOverlap,
  academicMeetingOptions,
  fitsAcademicShifts,
  hasAcademicOccupation,
  weeklyIntervalsOverlap,
  MEETING_WEEKDAYS,
  type AcademicEnrollmentLessons,
  type AcademicSchedulingLessons,
  type AcademicInterval,
  type CivilDateRange,
  type DatedOccupation,
  type LessonMeeting,
  type OfferingLessonReference,
  type Weekday,
} from '@/modules/schedule-lesson-management/application/public';
import {
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  checkVersion,
  integerInRange,
  recordWithFields,
  type AcademicAttempt,
  type AcademicOffering,
  type AcademicOfferingScheduleFacade,
  type AcademicStructureOperations,
} from '@/modules/subject-curriculum-management/application/public';
import type { PeopleReferencesFacade } from '@/modules/user-management/application/public';
import type { TeacherTransferCoordinator } from './teacher-transfer.coordinator';

type Lesson = OfferingLessonReference & { semester?: 1 | 2 };
type ScheduleResult = {
  id: string;
  lessonId: string;
  version: number;
  teacherId: string;
  durationMinutes: number;
  meetings: (AcademicInterval & { meetingId: string })[];
};
type Occupant = { role: 'teacher' | 'student'; id: string; dates: CivilDateRange | null };
const optionsKeys = ['teacherId', 'durationMinutes', 'offeringIds', 'lessonId'];
const operations = {
  replace: { id: 'replaceAcademicLessonSchedule', method: 'PUT', action: Action.UPDATE },
  patch: { id: 'updateLesson', method: 'PATCH', action: Action.UPDATE },
  add: { id: 'addLessonMeeting', method: 'POST', action: Action.ADD },
  remove: { id: 'removeLessonMeeting', method: 'DELETE', action: Action.REMOVE },
} as const;
type Command = keyof typeof operations;

const id = (value: unknown) =>
  academicId(value) ? value.toLowerCase() : academicBadRequest();
const invalidInterval = () =>
  academicInvalid(
    'INVALID_MEETING_INTERVAL',
    'O encontro deve começar e terminar no mesmo dia.'
  );
const mappingRequired = () =>
  academicInvalid(
    'ACADEMIC_MAPPING_REQUIRED',
    'Use o comando acadêmico com o mapeamento explícito.'
  );
const scheduleConflict = () =>
  academicConflict('SCHEDULE_CONFLICT', 'Já existe um encontro no intervalo.');
const clock = (minute: number) =>
  String(Math.floor(minute / 60)).padStart(2, '0') +
  ':' +
  String(minute % 60).padStart(2, '0');

function intervals(lesson: Lesson, requireValid = true) {
  return lesson.meetings.flatMap(meeting => {
    const interval = academicInterval(
      meeting.weekday,
      meeting.startTime,
      lesson.durationMinutes
    );
    if (!interval) return requireValid ? invalidInterval() : [];
    return [{ meetingId: meeting.id, ...interval }];
  });
}

function schedule(lesson: Lesson): ScheduleResult {
  if (!integerInRange(lesson.durationMinutes, 1, 1440)) return mappingRequired();
  return {
    id: lesson.id,
    lessonId: lesson.id,
    version: lesson.version,
    teacherId: lesson.teacherId,
    durationMinutes: lesson.durationMinutes,
    meetings: intervals(lesson),
  };
}

type LegacyGradeOccupancy = {
  grades: readonly { state: string; lessonsList: readonly string[] }[];
  studentsByLesson: ReadonlyMap<string, ReadonlySet<string>>;
};

type Dependencies = {
  unitOfWork: UnitOfWork;
  lessons: AcademicSchedulingLessons;
  enrollment: AcademicEnrollmentLessons;
  transfers: TeacherTransferCoordinator;
  structure: Pick<
    AcademicOfferingScheduleFacade,
    'offering' | 'shift' | 'offeringIds' | 'advanceOfferings'
  >;
  listAttempts(school: string): AcademicAttempt[];
  legacyGradeOccupancy(school: string): Promise<LegacyGradeOccupancy>;
  people: Pick<PeopleReferencesFacade, 'participant'>;
  queries: Pick<AcademicStructureOperations, 'identity' | 'management' | 'page'>;
  receipts: AcademicOperationReceipts;
};

/** Coordinates lesson, realization and evaluation writes over the shared candidate. */
export class AcademicScheduleCoordinator {
  constructor(private readonly d: Dependencies) {
    for (const operation of Object.values(operations)) {
      d.receipts.registerAuthorization(operation.id, async (context, [lessonId]) => {
        if (operation.id === operations.replace.id) await d.queries.management(context);
        await d.lessons.authorize(context, operation.action, { id: lessonId });
      });
    }
  }

  private offering(context: TokenData, offeringId: string) {
    return this.d.structure.offering(context, offeringId);
  }

  private associated(context: TokenData, lessonId: string) {
    return this.d.structure
      .offeringIds(context, lessonId)
      .map(offering => this.offering(context, offering));
  }

  private shifts(context: TokenData, offerings: readonly AcademicOffering[]) {
    return offerings.map(row => this.d.structure.shift(context, row.shiftId));
  }

  private verifyOpen(offerings: readonly AcademicOffering[]) {
    if (offerings.some(row => row.state !== 'open'))
      academicConflict(
        'OFFERING_CONCLUDED',
        'A alteração afetaria uma realização concluída.'
      );
  }

  private occupants(
    lesson: Lesson,
    offerings: readonly AcademicOffering[],
    attempts: readonly AcademicAttempt[],
    gradeStudents: ReadonlySet<string> | undefined
  ): Occupant[] {
    if (!offerings.length) {
      return [...(gradeStudents ?? [])].map(id => ({ role: 'student', id, dates: null }));
    }
    const related = attempts.filter(row => row.lessonId === lesson.id);
    const unmapped = [
      ...new Set([...lesson.studentIds, ...(gradeStudents ?? [])]),
    ].filter(studentId => !related.some(row => row.studentId === studentId));
    return offerings.flatMap(dates => [
      { role: 'teacher', id: lesson.teacherId, dates } as const,
      ...unmapped.map(studentId => ({ role: 'student', id: studentId, dates }) as const),
      ...related
        .filter(row => row.offeringId === dates.id && row.state === 'active')
        .map(row => ({
          role: 'student' as const,
          id: row.studentId,
          dates: {
            startsOn: row.participationFrom,
            endsOn: row.participationTo ?? dates.endsOn,
          },
        })),
    ]);
  }

  private occupations(
    context: TokenData,
    lesson: Lesson,
    offerings: readonly AcademicOffering[],
    attempts: AcademicAttempt[],
    peers: Lesson[],
    gradeStudents: LegacyGradeOccupancy['studentsByLesson']
  ): DatedOccupation[] {
    const occupants = this.occupants(
      lesson,
      offerings,
      attempts,
      gradeStudents.get(lesson.id)
    );
    return peers.flatMap(peer => {
      if (peer.id === lesson.id || peer.state !== 'active') return [];
      return this.occupants(
        peer,
        this.associated(context, peer.id),
        attempts,
        gradeStudents.get(peer.id)
      ).flatMap(person =>
        occupants.flatMap(target => {
          if (person.id !== target.id || person.role !== target.role) return [];
          // An active legacy grade is recurrent and carries no civil dates.
          // When only one occupation is dated, compare within that window.
          const targetDates = target.dates ?? person.dates;
          const personDates = person.dates ?? target.dates;
          if (!targetDates || !personDates) return [];
          const startsOn =
            targetDates.startsOn > personDates.startsOn
              ? targetDates.startsOn
              : personDates.startsOn;
          const endsOn =
            targetDates.endsOn < personDates.endsOn ? targetDates.endsOn : personDates.endsOn;
          if (startsOn > endsOn) return [];
          return intervals(peer, person.dates !== null).map(
            ({ weekday, startMinute, endMinute }) => ({
              lessonId: peer.id,
              interval: { weekday, startMinute, endMinute },
              dates: { startsOn, endsOn },
            })
          );
        })
      );
    });
  }

  private gradeOccupations(
    context: TokenData,
    lesson: Lesson,
    offerings: readonly AcademicOffering[],
    peers: readonly Lesson[],
    legacyGrades: LegacyGradeOccupancy['grades']
  ): DatedOccupation[] {
    const indexed = new Map(peers.map(peer => [peer.id, peer]));
    const peerIds = new Set<string>();
    for (const grade of legacyGrades) {
      if (grade.state !== 'active' || !grade.lessonsList.includes(lesson.id)) continue;
      for (const peer of grade.lessonsList) {
        if (peer !== lesson.id) peerIds.add(peer);
      }
    }
    return [...peerIds].flatMap(peerId => {
      const peer = indexed.get(peerId);
      if (peer?.state !== 'active') return [];
      const periods = this.associated(context, peer.id);
      if (!offerings.length && !periods.length && peer.semester !== lesson.semester)
        return [];
      // Legacy grades carry recurrent slots but no civil dates. Use the compared offering
      // when available. A full week is enough to compare two undated recurrences.
      const dates = periods.length
        ? periods
        : offerings.length
          ? offerings
          : [{ startsOn: '2000-01-03', endsOn: '2000-01-09' }];
      return peer.meetings.flatMap(meeting => {
        const interval = academicInterval(
          meeting.weekday,
          meeting.startTime,
          peer.durationMinutes
        );
        return interval
          ? dates.map(range => ({ lessonId: peer.id, interval, dates: range }))
          : [];
      });
    });
  }

  private async verify(
    context: TokenData,
    lesson: Lesson,
    offerings: readonly AcademicOffering[]
  ) {
    const slots = intervals(lesson);
    const shifts = this.shifts(context, offerings);
    if (
      (offerings.length && !slots.length) ||
      slots.some(slot => !fitsAcademicShifts(slot, shifts))
    )
      academicInvalid(
        'SHIFT_INTERVAL_MISMATCH',
        'Cada encontro precisa caber no turno da realização.'
      );
    if (
      slots.some((slot, index) =>
        slots.slice(index + 1).some(other => weeklyIntervalsOverlap(slot, other))
      )
    )
      scheduleConflict();
    const peers = await this.d.enrollment.listEnrollmentLessons(context);
    const { grades, studentsByLesson } = await this.d.legacyGradeOccupancy(context.masterId);
    const occupied = this.occupations(
      context,
      lesson,
      offerings,
      this.d.listAttempts(context.masterId),
      peers,
      studentsByLesson
    );
    const gradeOccupations = this.gradeOccupations(
      context,
      lesson,
      offerings,
      peers,
      grades
    );
    if (
      slots.some(
        slot =>
          (offerings.length
            ? hasAcademicOccupation(slot, offerings, occupied) ||
              hasAcademicOccupation(slot, offerings, gradeOccupations)
            : occupied.some(peer =>
                academicIntervalsOverlap(slot, peer.dates, peer.interval, peer.dates)
              ) ||
              gradeOccupations.some(peer => weeklyIntervalsOverlap(slot, peer.interval)))
      )
    )
      scheduleConflict();
  }

  async verifyAssociation(context: TokenData, lessonId: string): Promise<void> {
    const lesson = (await this.d.lessons.get(context, lessonId)).data;
    await this.verify(context, lesson, this.associated(context, lessonId));
  }

  listOptions(context: TokenData, query: Record<string, unknown>) {
    return this.d.unitOfWork.read(async () => {
      const actor = await this.d.queries.management(context);
      const teacher = id(query.teacherId);
      const duration =
        typeof query.durationMinutes === 'string' &&
        /^[0-9]{1,4}$/.test(query.durationMinutes)
          ? Number(query.durationMinutes)
          : NaN;
      if (!integerInRange(duration, 1, 1440)) return academicBadRequest();
      const raw =
        typeof query.offeringIds === 'string' ? [query.offeringIds] : query.offeringIds;
      if (!Array.isArray(raw) || !raw.length) return academicBadRequest();
      const offeringIds = raw.map(id).sort();
      if (new Set(offeringIds).size !== offeringIds.length) return academicBadRequest();
      const lessonId = query.lessonId === undefined ? undefined : id(query.lessonId);
      const existing = lessonId
        ? (await this.d.lessons.get(context, lessonId)).data
        : undefined;
      const all = [
        ...new Set([
          ...offeringIds,
          ...(lessonId ? this.associated(context, lessonId).map(row => row.id) : []),
        ]),
      ].sort();
      const offerings = all.map(offering => this.offering(context, offering));
      this.verifyOpen(offerings);
      await this.d.people.participant(context, teacher, RoleUsersEnum.TEACHER);
      const lesson: Lesson = {
        id: lessonId ?? '',
        version: existing?.version ?? 0,
        state: 'active',
        name: existing?.name ?? '',
        teacherId: teacher,
        subjectId: existing?.subjectId ?? '',
        durationMinutes: duration,
        semester: existing?.semester,
        studentIds: existing?.studentIds ?? [],
        meetings: existing?.meetings ?? [],
      };
      const peers = await this.d.enrollment.listEnrollmentLessons(context);
      const { grades, studentsByLesson } = await this.d.legacyGradeOccupancy(context.masterId);
      const occupied = this.occupations(
        context,
        lesson,
        offerings,
        this.d.listAttempts(context.masterId),
        peers,
        studentsByLesson
      );
      const slots = academicMeetingOptions(
        duration,
        this.shifts(context, offerings),
        offerings,
        [
          ...occupied,
          ...this.gradeOccupations(context, lesson, offerings, peers, grades),
        ],
        lessonId
      );
      return this.d.queries.page(
        slots,
        query,
        [context.masterId, context.role, actor, teacher, duration, offeringIds, lessonId],
        optionsKeys
      );
    });
  }

  get(context: TokenData, lessonId: string): Promise<ScheduleResult> {
    return this.d.unitOfWork.read(async () => {
      await this.d.queries.identity(context);
      const lesson = (await this.d.lessons.get(context, id(lessonId))).data;
      return schedule(lesson);
    });
  }

  private mapping(raw: unknown, lesson: Lesson, duration: number): LessonMeeting[] {
    if (!Array.isArray(raw) || !raw.length) return academicBadRequest();
    const previous = intervals(lesson);
    const seenIds = new Set<string>();
    return raw.map(value => {
      const item = recordWithFields(value, [
        'meetingId',
        'weekday',
        'startMinute',
        'endMinute',
      ]);
      if (
        !item ||
        typeof item.weekday !== 'string' ||
        !MEETING_WEEKDAYS.includes(item.weekday as Weekday) ||
        !integerInRange(item.startMinute, 0, 1440) ||
        !integerInRange(item.endMinute, 0, 1440)
      )
        return academicBadRequest();
      if (item.startMinute + duration !== item.endMinute) return invalidInterval();
      const weekday = item.weekday as Weekday;
      const sameSlot = previous.find(
        row =>
          row.weekday === weekday &&
          row.startMinute === item.startMinute &&
          row.endMinute === item.endMinute
      );
      const meetingId = item.meetingId === undefined ? undefined : id(item.meetingId);
      if (meetingId !== sameSlot?.meetingId || (meetingId && seenIds.has(meetingId)))
        return mappingRequired();
      if (meetingId) seenIds.add(meetingId);
      return {
        id: meetingId ?? randomUUID(),
        weekday,
        startTime: clock(item.startMinute),
      };
    });
  }

  private versions(raw: unknown, offerings: readonly AcademicOffering[]) {
    if (!Array.isArray(raw) || !raw.length) return academicBadRequest();
    const supplied = new Map<string, number>();
    for (const value of raw) {
      const row = recordWithFields(value, ['resourceId', 'version']);
      if (!row || !integerInRange(row.version, 1, Number.MAX_SAFE_INTEGER))
        return academicBadRequest();
      const offeringId = id(row.resourceId);
      if (supplied.has(offeringId)) return academicBadRequest();
      supplied.set(offeringId, row.version);
    }
    if (
      supplied.size !== offerings.length ||
      offerings.some(row => supplied.get(row.id) !== row.version)
    )
      academicConflict(
        'VERSION_CONFLICT',
        'Versões das realizações desatualizadas. Consulte novamente.'
      );
  }

  replace(
    context: TokenData,
    lessonId: string,
    raw: unknown,
    match: unknown,
    key: unknown
  ) {
    return this.d.unitOfWork.write(async () => {
      await this.d.queries.management(context);
      const target = id(lessonId);
      const body = recordWithFields(raw, [
        'teacherId',
        'durationMinutes',
        'meetings',
        'offeringVersions',
      ]);
      if (!body || !integerInRange(body.durationMinutes, 1, 1440))
        return academicBadRequest();
      const duration = body.durationMinutes;
      const teacher = id(body.teacherId);
      return this.publish(
        context,
        'replace',
        target,
        '/academic-schedule',
        raw as AcademicReceiptCommand['payload'],
        match,
        key,
        async () => {
          const lesson = (await this.d.lessons.get(context, target)).data;
          const offerings = this.associated(context, target);
          if (!offerings.length) return mappingRequired();
          this.verifyOpen(offerings);
          checkVersion(match, lesson.version);
          this.versions(body.offeringVersions, offerings);
          await this.d.people.participant(context, teacher, RoleUsersEnum.TEACHER);
          const meetings = this.mapping(body.meetings, lesson, duration);
          await this.verify(
            context,
            { ...lesson, teacherId: teacher, durationMinutes: duration, meetings },
            offerings
          );
          const result = (
            await this.d.transfers.replaceSchedule(
              context,
              target,
              teacher,
              duration,
              meetings,
              match
            )
          ).data;
          this.bump(context, offerings);
          return schedule(result);
        }
      );
    });
  }

  patch(
    context: TokenData,
    lessonId: string,
    raw: unknown,
    match: unknown,
    key: unknown
  ) {
    return this.d.unitOfWork.write(async () => {
      const target = id(lessonId);
      const body = this.d.lessons.input(raw, true);
      await this.d.lessons.authorize(context, Action.UPDATE, {
        id: target,
        teacher: body.teacherId,
        subject: body.subjectId,
      });
      const offerings = this.associated(context, target);
      const apply = async () => {
        const before = (await this.d.lessons.get(context, target)).data;
        if (offerings.length) {
          this.verifyOpen(offerings);
          if (body.subjectId !== undefined && body.subjectId !== before.subjectId)
            return mappingRequired();
        }
        const result = await this.d.transfers.patch(
          context,
          target,
          raw,
          match,
          offerings.length > 0
        );
        if (
          result.data.durationMinutes !== before.durationMinutes ||
          result.data.teacherId !== before.teacherId ||
          result.data.semester !== before.semester
        )
          await this.verify(context, result.data, offerings);
        if (result.data.version !== before.version) this.bump(context, offerings);
        return result;
      };
      if (!offerings.length) return apply();
      const outcome = await this.publish(
        context,
        'patch',
        target,
        '',
        body,
        match,
        key,
        async () => (await apply()).data
      );
      return {
        data: outcome.data,
        meta: { version: outcome.data.version },
        receiptId: outcome.receiptId,
      };
    });
  }

  addMeeting(
    context: TokenData,
    lessonId: string,
    raw: unknown,
    match: unknown,
    key: unknown
  ) {
    return this.d.unitOfWork.write(async () => {
      const target = id(lessonId);
      await this.d.lessons.authorize(context, Action.ADD, { id: target });
      const offerings = this.associated(context, target);
      if (!offerings.length) {
        return this.d.lessons.addMeeting(context, target, raw, match, key, lesson =>
          this.verify(context, lesson, offerings)
        );
      }
      const meeting = this.d.lessons.meeting(raw);
      const outcome = await this.publish(
        context,
        'add',
        target,
        '/meetings',
        meeting,
        match,
        key,
        async () => {
          this.verifyOpen(offerings);
          await this.d.lessons.addScheduleMeeting(context, target, meeting, match);
          const updated = (await this.d.lessons.get(context, target)).data;
          await this.verify(context, updated, offerings);
          this.bump(context, offerings);
          return schedule(updated);
        }
      );
      const added = outcome.data.meetings.find(
        row =>
          row.weekday === meeting.weekday &&
          row.startMinute ===
            academicInterval(
              meeting.weekday,
              meeting.startTime,
              outcome.data.durationMinutes
            )?.startMinute
      );
      if (!added) throw new Error('Committed meeting is absent from schedule');
      return { data: { id: added.meetingId, ...meeting }, receiptId: outcome.receiptId };
    });
  }

  removeMeeting(
    context: TokenData,
    lessonId: string,
    meetingId: string,
    match: unknown,
    key: unknown
  ) {
    return this.d.unitOfWork.write(async () => {
      const target = id(lessonId);
      const meeting = id(meetingId);
      await this.d.lessons.authorize(context, Action.REMOVE, { id: target });
      const offerings = this.associated(context, target);
      if (!offerings.length) {
        await this.d.lessons.removeMeeting(context, target, meeting, match);
        return undefined;
      }
      const outcome = await this.publish(
        context,
        'remove',
        target,
        '/meetings/' + meeting,
        null,
        match,
        key,
        async () => {
          this.verifyOpen(offerings);
          const before = (await this.d.lessons.get(context, target)).data;
          await this.d.lessons.removeMeeting(context, target, meeting, match);
          const updated = (await this.d.lessons.get(context, target)).data;
          if (updated.version !== before.version) {
            await this.verify(context, updated, offerings);
            this.bump(context, offerings);
          }
          return schedule(updated);
        }
      );
      return outcome.receiptId;
    });
  }

  student(
    context: TokenData,
    lessonId: string,
    studentId: string,
    match: unknown,
    remove: boolean
  ) {
    return this.d.unitOfWork.write(async () => {
      const target = id(lessonId);
      const person = id(studentId);
      await this.d.lessons.authorize(context, remove ? Action.REMOVE : Action.ADD, {
        id: target,
        studentsList: [person],
      });
      if (this.associated(context, target).length) return mappingRequired();
      await this.d.lessons.student(context, target, person, match, remove);
      if (!remove)
        await this.verify(context, (await this.d.lessons.get(context, target)).data, []);
    });
  }

  legacyMutation<T>(
    context: TokenData,
    lessonId: string,
    action: Action,
    apply: () => Promise<T>,
    verify = false,
    studentsList?: string[]
  ) {
    return this.d.unitOfWork.write(async () => {
      const target = id(lessonId);
      await this.d.lessons.authorize(context, action, { id: target, studentsList });
      if (this.associated(context, target).length) return mappingRequired();
      const result = await apply();
      if (verify)
        await this.verify(context, (await this.d.lessons.get(context, target)).data, []);
      return result;
    });
  }

  private bump(context: TokenData, offerings: readonly AcademicOffering[]) {
    this.d.structure.advanceOfferings(
      context,
      offerings.map(row => row.id)
    );
  }

  private async publish<
    T extends Awaited<ReturnType<AcademicReceiptCommand['apply']>>['result'],
  >(
    context: TokenData,
    command: Command,
    lessonId: string,
    suffix: string,
    payload: AcademicReceiptCommand['payload'],
    match: unknown,
    key: unknown,
    apply: () => Promise<T>
  ) {
    if (!isAcademicCommandKey(key)) return academicBadRequest();
    const operation = operations[command];
    const receipt = await this.d.receipts.execute(context, {
      address: {
        key,
        method: operation.method,
        path: '/api/v1/lessons/' + lessonId + suffix,
      },
      operationId: operation.id,
      payload,
      preconditions: typeof match === 'string' ? match : null,
      authorize: active =>
        this.d.lessons.authorize(active, operation.action, { id: lessonId }),
      apply: async () => ({ resourceIds: [lessonId], result: await apply() }),
    });
    return { data: receipt.result as T, receiptId: receipt.receiptId };
  }
}
