import type { AdvanceAcademicFulfillment } from '../public';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import {
  AcademicDecimal,
  AcademicRatio,
} from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicRoutineFacade } from '@/modules/evaluation-note-attendance-management/application/public';
import type {
  OfferingLessonFacade,
  OfferingLessonReference,
  Weekday,
} from '@/modules/schedule-lesson-management/application/public';
import type { AcademicStateGateway } from '../gateway/academic-state.gateway';
import {
  type AcademicCalendar,
  type AcademicOffering,
  type AcademicOfferingInput,
  type AcademicOfferingSubject,
  sameOfferingPeriod,
} from '../../domain/entity/academic-offering.entity';
import { isAcademicScaleMaximum } from '../../domain/entity/subject.entity';
import { AcademicError } from '../errors/academic.error';
import {
  type AcademicStructureOperations,
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  academicNotFound,
  checkVersion,
  integerInRange,
  nonblankText,
  offeringPath,
  recordWithFields,
} from './academic-structure-operations';

type OfferingPreparation = (
  context: TokenData,
  curriculumId: string,
  ordinal: number
) => Promise<{ policyId: string; shiftId: string; subjects: AcademicOfferingSubject[] }>;
export type StudentOfferingAttempts = (
  context: TokenData
) => Promise<readonly { offeringId: string; lessonId: string }[]>;
type Slot = { weekday: Weekday; startMinute: number; endMinute: number };
type MappedSlot = Slot & { meetingId?: string };
type InitialSchedule = {
  teacherId: string;
  durationMinutes: number;
  meetings: MappedSlot[];
};
type Association = { lessonVersion: number; initialSchedule?: InitialSchedule };

const weekdays: Weekday[] = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

function civilDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function offeringInput(raw: unknown): AcademicOfferingInput | null {
  const body = recordWithFields(raw, [
    'curriculumId',
    'ordinal',
    'calendar',
    'cohort',
    'startsOn',
    'endsOn',
  ]);
  if (!body) return null;
  const calendar = recordWithFields(body.calendar, ['year', 'calendarPeriod']);
  if (
    !calendar ||
    !integerInRange(calendar.year, 1, 9999) ||
    (calendar.calendarPeriod !== 1 && calendar.calendarPeriod !== 2) ||
    !academicId(body.curriculumId) ||
    !integerInRange(body.ordinal, 1, 40) ||
    !nonblankText(body.cohort, 100) ||
    !civilDate(body.startsOn) ||
    !civilDate(body.endsOn)
  )
    return null;
  return {
    curriculumId: body.curriculumId.toLowerCase(),
    ordinal: body.ordinal,
    calendar: { year: calendar.year, calendarPeriod: calendar.calendarPeriod },
    cohort: body.cohort,
    startsOn: body.startsOn,
    endsOn: body.endsOn,
  };
}

function associationInput(raw: unknown): Association | null {
  const body = recordWithFields(raw, ['lessonVersion', 'initialSchedule']);
  if (!body || !integerInRange(body.lessonVersion, 1, Number.MAX_SAFE_INTEGER))
    return null;
  if (body.initialSchedule === undefined) return { lessonVersion: body.lessonVersion };
  const schedule = recordWithFields(body.initialSchedule, [
    'teacherId',
    'durationMinutes',
    'meetings',
  ]);
  if (
    !schedule ||
    !academicId(schedule.teacherId) ||
    !integerInRange(schedule.durationMinutes, 1, 1440) ||
    !Array.isArray(schedule.meetings) ||
    schedule.meetings.length === 0
  )
    return null;
  const meetings: MappedSlot[] = [];
  for (const source of schedule.meetings) {
    const slot = recordWithFields(source, [
      'weekday',
      'startMinute',
      'endMinute',
      'meetingId',
    ]);
    if (!slot || !weekdays.includes(slot.weekday as Weekday)) return null;
    if (
      !integerInRange(slot.startMinute, 0, 1440) ||
      !integerInRange(slot.endMinute, 0, 1440)
    )
      return null;
    const id = slot.meetingId;
    if (id !== undefined && !academicId(id)) return null;
    meetings.push({
      weekday: slot.weekday as Weekday,
      startMinute: slot.startMinute,
      endMinute: slot.endMinute,
      ...(id === undefined ? {} : { meetingId: id.toLowerCase() }),
    });
  }
  return {
    lessonVersion: body.lessonVersion,
    initialSchedule: {
      teacherId: schedule.teacherId.toLowerCase(),
      durationMinutes: schedule.durationMinutes,
      meetings,
    },
  };
}

function sameCalendar(a: AcademicCalendar, b: AcademicCalendar): boolean {
  return a.year === b.year && a.calendarPeriod === b.calendarPeriod;
}

function datesCover(outer: AcademicOffering, inner: AcademicOffering): boolean {
  return (
    sameCalendar(outer.calendar, inner.calendar) &&
    outer.startsOn <= inner.startsOn &&
    outer.endsOn >= inner.endsOn
  );
}

function validateOfferingPeriod(input: AcademicOfferingInput): void {
  const { year, calendarPeriod } = input.calendar;
  const yyyy = year.toString().padStart(4, '0');
  const from = yyyy + (calendarPeriod === 1 ? '-01-01' : '-08-01');
  const to = yyyy + (calendarPeriod === 1 ? '-07-31' : '-12-31');
  if (
    input.ordinal % 2 !== calendarPeriod % 2 ||
    input.startsOn < from ||
    input.endsOn > to ||
    input.startsOn > input.endsOn
  )
    academicInvalid(
      'INVALID_OFFERING_PERIOD',
      'O período precisa corresponder ao calendário civil e ao ordinal.'
    );
}

function minutes(clock: string): number {
  const [hour, minute] = clock.split(':').map(Number);
  return hour * 60 + minute;
}

function clock(minutesOfDay: number): string {
  return (
    Math.floor(minutesOfDay / 60)
      .toString()
      .padStart(2, '0') +
    ':' +
    (minutesOfDay % 60).toString().padStart(2, '0')
  );
}

function physicalSlots(lesson: OfferingLessonReference): MappedSlot[] {
  return lesson.meetings.map(meeting => {
    const startMinute = minutes(meeting.startTime);
    return {
      meetingId: meeting.id,
      weekday: meeting.weekday,
      startMinute,
      endMinute: startMinute + lesson.durationMinutes,
    };
  });
}

function overlap(a: Slot, b: Slot): boolean {
  return (
    a.weekday === b.weekday && a.startMinute < b.endMinute && b.startMinute < a.endMinute
  );
}

function validateMapping(
  lesson: OfferingLessonReference,
  mapping: InitialSchedule
): MappedSlot[] {
  if (
    mapping.teacherId !== lesson.teacherId ||
    mapping.durationMinutes !== lesson.durationMinutes
  )
    return academicInvalid(
      'ACADEMIC_SCHEDULE_MAPPING_REQUIRED',
      'Informe o professor e a duração da aula.'
    );
  const legacy = physicalSlots(lesson);
  const mapped = new Set<string>();
  for (const slot of mapping.meetings) {
    if (
      slot.startMinute >= slot.endMinute ||
      slot.endMinute - slot.startMinute !== mapping.durationMinutes
    )
      return academicInvalid('INVALID_MEETING', 'Intervalo de encontro inválido.');
    if (!slot.meetingId) continue;
    const previous = legacy.find(row => row.meetingId === slot.meetingId);
    if (
      !previous ||
      mapped.has(slot.meetingId) ||
      previous.weekday !== slot.weekday ||
      previous.startMinute !== slot.startMinute ||
      previous.endMinute !== slot.endMinute
    )
      return academicInvalid(
        'ACADEMIC_SCHEDULE_MAPPING_REQUIRED',
        'Mapeie cada encontro existente sem mudar sua identidade.'
      );
    mapped.add(slot.meetingId);
  }
  if (mapped.size !== legacy.length)
    return academicInvalid(
      'ACADEMIC_SCHEDULE_MAPPING_REQUIRED',
      'Mapeie todos os encontros existentes.'
    );
  return mapping.meetings;
}

function validateShiftSlots(
  slots: MappedSlot[],
  shift: { startMinute: number; endMinute: number }
): void {
  if (
    !slots.length ||
    slots.some(
      slot => slot.startMinute < shift.startMinute || slot.endMinute > shift.endMinute
    )
  )
    academicInvalid(
      'SHIFT_INTERVAL_MISMATCH',
      'Cada encontro precisa caber no turno da realização.'
    );
  if (
    slots.some((slot, index) => slots.slice(index + 1).some(next => overlap(slot, next)))
  )
    academicConflict('SCHEDULE_CONFLICT', 'Os encontros da aula se sobrepõem.');
}

function manager(context: TokenData): boolean {
  return context.role === 'master' || context.role === 'administrator';
}

export class AcademicOfferingsService {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly state: AcademicStateGateway,
    private readonly operations: AcademicStructureOperations,
    private readonly prepareOffering: OfferingPreparation,
    private readonly lessons: OfferingLessonFacade,
    private readonly routine: Pick<AcademicRoutineFacade, 'listEvaluations'>,
    private readonly validateSchedule: (
      context: TokenData,
      lessonId: string
    ) => Promise<void>,
    private readonly studentOfferingAttempts: StudentOfferingAttempts,
    private readonly advanceFulfillment?: AdvanceAcademicFulfillment
  ) {
    this.operations.register('createAcademicOffering', async (context, [offeringId]) => {
      this.offering(context, offeringId);
    });
    this.operations.register(
      'associateAcademicOfferingLesson',
      async (context, [offeringId, lessonId]) => {
        this.offering(context, offeringId);
        await this.lessons.getOfferingLesson(context, lessonId);
      }
    );
  }

  private offering(context: TokenData, id: string): AcademicOffering {
    if (!academicId(id)) return academicBadRequest();
    return (
      this.state.findOffering(context.masterId, id.toLowerCase()) ?? academicNotFound()
    );
  }

  private async visibleLessons(context: TokenData): Promise<OfferingLessonReference[]> {
    if (context.role !== 'teacher' && context.role !== 'student' && !manager(context))
      throw new AcademicError(
        ErrorKindEnum.FORBIDDEN,
        'FORBIDDEN',
        'Ação não permitida.'
      );
    return this.lessons.listOfferingLessons(context);
  }

  private async visibleOfferingIds(context: TokenData): Promise<Set<string> | null> {
    if (manager(context)) return null;
    const rows = await this.visibleLessons(context);
    if (context.role === 'student') {
      const lessonIds = new Set(rows.map(lesson => lesson.id));
      const attempts = await this.studentOfferingAttempts(context);
      return new Set(
        attempts.filter(row => lessonIds.has(row.lessonId)).map(row => row.offeringId)
      );
    }
    return new Set(
      rows.flatMap(lesson => this.state.offerIds(context.masterId, lesson.id))
    );
  }

  get(context: TokenData, id: string): Promise<AcademicOffering> {
    return this.unitOfWork.read(async () => {
      await this.operations.identity(context);
      const visible = await this.visibleOfferingIds(context);
      const offering = this.offering(context, id);
      if (visible && !visible.has(offering.id)) return academicNotFound();
      return offering;
    });
  }

  async closureScope(context: TokenData, id: string) {
    const person = await this.operations.identity(context);
    if (!manager(context) && context.role !== 'teacher')
      throw new AcademicError(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não permitida.');
    const offering = this.offering(context, id);
    const linkedIds = this.state.lessonIds(context.masterId, offering.id);
    const visible = new Map((await this.visibleLessons(context)).map(lesson => [lesson.id, lesson]));
    const lessons = linkedIds.flatMap(id => {
      const lesson = visible.get(id);
      return lesson ? [lesson] : [];
    });
    if (!manager(context) && !lessons.length) return academicNotFound();
    return { person, offering, lessons, linkedCount: linkedIds.length };
  }

  conclude(context: TokenData, offering: AcademicOffering, closedAt: string) {
    const result = {
      ...offering,
      version: offering.version + 1,
      state: 'concluded' as const,
      closedAt,
    };
    this.state.saveOffering(context.masterId, result);
    this.advanceFulfillment?.(context.masterId, { offeringId: offering.id });
    return result;
  }

  list(context: TokenData, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      const person = await this.operations.identity(context);
      const { curriculumId, year, calendarPeriod } = query;
      if (
        (curriculumId !== undefined && !academicId(curriculumId)) ||
        (year !== undefined &&
          (typeof year !== 'string' || !/^[1-9]\d{0,3}$/.test(year))) ||
        (calendarPeriod !== undefined && calendarPeriod !== '1' && calendarPeriod !== '2')
      )
        return academicBadRequest();
      const curriculum =
        typeof curriculumId === 'string' ? curriculumId.toLowerCase() : undefined;
      const visible = await this.visibleOfferingIds(context);
      const rows = this.state
        .listOfferings(context.masterId)
        .filter(
          row =>
            (!visible || visible.has(row.id)) &&
            (!curriculum || row.curriculumId === curriculum) &&
            (year === undefined || row.calendar.year === Number(year)) &&
            (calendarPeriod === undefined ||
              row.calendar.calendarPeriod === Number(calendarPeriod))
        )
        .sort((a, b) => b.startsOn.localeCompare(a.startsOn) || a.id.localeCompare(b.id));
      return this.operations.page(
        rows,
        query,
        [
          person,
          context.masterId,
          context.role,
          'offerings',
          curriculum,
          year,
          calendarPeriod,
        ],
        ['curriculumId', 'year', 'calendarPeriod']
      );
    });
  }

  listLessons(context: TokenData, id: string, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      const person = await this.operations.identity(context);
      const offering = await this.get(context, id);
      const associated = new Set(this.state.lessonIds(context.masterId, offering.id));
      const visible = await this.visibleLessons(context);
      const studentLessons =
        context.role === 'student'
          ? new Set(
              (await this.studentOfferingAttempts(context))
                .filter(row => row.offeringId === offering.id)
                .map(row => row.lessonId)
            )
          : null;
      const rows = [];
      for (const lesson of visible) {
        if (
          !associated.has(lesson.id) ||
          (studentLessons && !studentLessons.has(lesson.id))
        )
          continue;
        const subject = offering.subjects.find(row => row.subjectId === lesson.subjectId);
        if (!subject) continue;
        rows.push({
          offeringId: offering.id,
          lessonId: lesson.id,
          lessonName: lesson.name,
          ...subject,
          lessonVersion: lesson.version,
        });
      }
      rows.sort(
        (a, b) =>
          a.lessonName.localeCompare(b.lessonName) || a.lessonId.localeCompare(b.lessonId)
      );
      return this.operations.page(rows, query, [
        person,
        context.masterId,
        context.role,
        'offering-lessons',
        offering.id,
      ]);
    });
  }

  create(context: TokenData, raw: unknown, key: unknown) {
    return this.unitOfWork.write(async () => {
      await this.operations.management(context);
      const input = offeringInput(raw);
      return this.operations.publish(context, {
        operationId: 'createAcademicOffering',
        method: 'POST',
        path: offeringPath,
        key,
        payload: input,
        apply: async () => {
          if (!input) return academicBadRequest();
          validateOfferingPeriod(input);
          const scope = await this.prepareOffering(
            context,
            input.curriculumId,
            input.ordinal
          );
          if (
            this.state
              .listOfferings(context.masterId)
              .some(row => sameOfferingPeriod(row, input))
          )
            return academicConflict(
              'OFFERING_EXISTS',
              'A realização deste período e turma já existe.'
            );
          const offering: AcademicOffering = {
            ...input,
            ...scope,
            id: Id.create().value,
            version: 1,
            state: 'open',
          };
          this.state.saveOffering(context.masterId, offering);
          return { resourceIds: [offering.id], result: offering };
        },
      });
    });
  }

  associate(
    context: TokenData,
    id: string,
    lessonId: string,
    raw: unknown,
    match: unknown,
    key: unknown
  ) {
    return this.unitOfWork.write(async () => {
      await this.operations.management(context);
      const offering = this.offering(context, id);
      if (!academicId(lessonId)) return academicBadRequest();
      const lesson = await this.lessons.getOfferingLesson(
        context,
        lessonId.toLowerCase()
      );
      const input = associationInput(raw);
      return this.operations.publish(context, {
        operationId: 'associateAcademicOfferingLesson',
        method: 'PUT',
        path: offeringPath + '/' + id + '/lessons/' + lessonId,
        key,
        payload: input,
        match,
        authorize: async active => {
          this.offering(active, offering.id);
          await this.lessons.getOfferingLesson(active, lesson.id);
        },
        apply: async () => {
          if (!input) return academicBadRequest();
          checkVersion(match, offering.version);
          if (input.lessonVersion !== lesson.version)
            return academicConflict(
              'VERSION_CONFLICT',
              'A aula mudou. Consulte novamente.'
            );
          const result = await this.addAssociation(
            context,
            offering,
            lesson,
            input.initialSchedule
          );
          return { resourceIds: [result.id, lesson.id], result };
        },
      });
    });
  }

  private async addAssociation(
    context: TokenData,
    offering: AcademicOffering,
    lesson: OfferingLessonReference,
    mapping: InitialSchedule | undefined
  ): Promise<AcademicOffering> {
    const related = this.state
      .offerIds(context.masterId, lesson.id)
      .map(id => this.offering(context, id));
    if (offering.state !== 'open' || related.some(row => row.state !== 'open'))
      return academicConflict(
        'OFFERING_CONCLUDED',
        'A associação conserva as realizações concluídas.'
      );
    if (lesson.state !== 'active')
      return academicInvalid('INACTIVE_REFERENCE', 'Selecione uma aula ativa.');
    const selected = offering.subjects.find(
      subject => subject.subjectId === lesson.subjectId
    );
    if (!selected)
      return academicInvalid(
        'OFFERING_SUBJECT_MISMATCH',
        'A aula deve corresponder a uma disciplina da realização.'
      );
    if (!related.length && !mapping)
      return academicInvalid(
        'ACADEMIC_SCHEDULE_MAPPING_REQUIRED',
        'Confirme a correspondência inicial dos encontros da aula.'
      );

    const slots = mapping ? validateMapping(lesson, mapping) : physicalSlots(lesson);
    if (related.length && slots.some(slot => !slot.meetingId))
      return academicInvalid(
        'ACADEMIC_SCHEDULE_MAPPING_REQUIRED',
        'A associação não altera encontros acadêmicos vigentes.'
      );
    if (related.length && !datesCover(offering, related[0]))
      return academicInvalid(
        'OFFERING_CALENDAR_MISMATCH',
        'A realização deve abranger o calendário e as datas da aula.'
      );

    const scale = AcademicDecimal.parse(selected.gradeCeiling);
    for (const row of [...related, offering]) {
      const subject = row.subjects.find(
        subject => subject.subjectId === lesson.subjectId
      );
      if (!subject || AcademicDecimal.parse(subject.gradeCeiling).compare(scale) !== 0)
        return academicInvalid(
          'ACADEMIC_SCALE_MAPPING_REQUIRED',
          'Aulas compartilhadas exigem o mesmo teto histórico.'
        );
      const shift =
        this.state.findShift(context.masterId, row.shiftId) ?? academicNotFound();
      validateShiftSlots(slots, shift);
    }

    if (related.some(row => row.id === offering.id)) return offering;
    if (!related.length) {
      await this.validateLegacyScale(context, lesson, scale);
      const newMeetings = slots
        .filter(slot => !slot.meetingId)
        .map(slot => ({
          weekday: slot.weekday,
          startTime: clock(slot.startMinute),
        }));
      await this.lessons.initializeOfferingMeetings(
        context,
        lesson.id,
        lesson.version,
        newMeetings
      );
    }
    const next = { ...offering, version: offering.version + 1 };
    this.state.addLesson(context.masterId, offering.id, lesson.id);
    await this.validateSchedule(context, lesson.id);
    this.state.saveOffering(context.masterId, next);
    this.advanceFulfillment?.(context.masterId, { lessonId: lesson.id });
    return next;
  }

  private async validateLegacyScale(
    context: TokenData,
    lesson: OfferingLessonReference,
    ceiling: AcademicDecimal
  ): Promise<void> {
    let sum = AcademicRatio.fromFraction(0n, 1n);
    const evaluations = await this.routine.listEvaluations(context);
    for (const evaluation of evaluations) {
      if (evaluation.lessonId !== lesson.id || evaluation.state !== 'active') continue;
      const maximum = String(evaluation.maxScore);
      if (!isAcademicScaleMaximum(maximum))
        return academicInvalid(
          'ACADEMIC_SCALE_MAPPING_REQUIRED',
          'Revise as escalas das avaliações legadas.'
        );
      sum = sum.add(AcademicDecimal.parse(maximum).toRatio());
    }
    if (sum.compare(ceiling.toRatio()) > 0)
      academicInvalid(
        'ACADEMIC_SCALE_MAPPING_REQUIRED',
        'A distribuição legada excede o teto da realização.'
      );
  }
}
