import { randomUUID } from 'crypto';
import {
  type AcademicReceiptCommand,
  AcademicOperationReceipts,
  isAcademicCommandKey,
} from '@/modules/@shared/application/operation-receipts';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { ErrorKindEnum, RoleUsersEnum } from '@/modules/@shared/enums/enums';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicCatalogService, CatalogOccupation } from '@/modules/academic-view/application/academic-catalog.service';
import type { AcademicRoutineFacade } from '@/modules/evaluation-note-attendance-management/application/public';
import type { AcademicEnrollmentLessons } from '@/modules/schedule-lesson-management/application/public';
import type { PeopleReferencesFacade } from '@/modules/user-management/application/public';
import type {
  AcademicAttemptRecord,
  AcademicJourney,
  AcademicJourneyRecord,
  AcademicObligation,
  AcademicParticipation,
  AcademicPlacement,
} from '../../domain/entity/academic-journey.entity';
import { AcademicError } from '../errors/academic.error';
import type { AcademicJourneyGateway } from '../gateway/academic-journey.gateway';
import type { AcademicStateGateway } from '../gateway/academic-state.gateway';
import type CurriculumGateway from '../gateway/curriculum.gateway';
import type SubjectGateway from '../gateway/subject.gateway';
import type {
  AcademicCurriculumSubject,
  AcademicGradingAttempt,
  AcademicGradingStructureFacade,
  AcademicFulfillmentStructureFacade,
  AdvanceAcademicFulfillment,
  AcademicOffering,
  AcademicRecognitionStructureFacade,
} from '../public';
import type { AcademicCurriculumService } from './academic-curriculum.service';
import {
  academicBadRequest,
  academicBase,
  academicConflict,
  academicId,
  academicInvalid,
  academicNotFound,
  type AcademicStructureOperations,
  checkVersion,
  integerInRange,
  nonblankText,
  recordWithFields,
} from './academic-structure-operations';

export const journeyPath = academicBase + '/academic/journeys';
export const attemptPath = academicBase + '/academic/attempts';
export const journeyAdditionsPath = (id: string) =>
  academicBase + '/curricula/' + id + '/journey-additions';

type Query = Record<string, unknown>;
type Effect = Awaited<ReturnType<AcademicReceiptCommand['apply']>>['result'];
type Command = {
  operationId: string;
  path: string;
  method?: AcademicReceiptCommand['address']['method'];
  body: AcademicReceiptCommand['payload'];
  key: unknown;
  match?: unknown;
  authorize: () => Promise<unknown>;
};

type JourneyDependencies = {
  unitOfWork: UnitOfWork;
  journeys: AcademicJourneyGateway;
  state: AcademicStateGateway;
  curricula: CurriculumGateway;
  subjects: SubjectGateway;
  curriculumStructure: Pick<AcademicCurriculumService, 'get' | 'isReadyForEnrollment'>;
  operations: AcademicStructureOperations;
  receipts: AcademicOperationReceipts;
  people: Pick<PeopleReferencesFacade, 'participant' | 'ownParticipant'>;
  lessons: AcademicEnrollmentLessons;
  listLegacyGradeStudents(schoolId: string): Promise<ReadonlyMap<string, ReadonlySet<string>>>;
  routine: Pick<
    AcademicRoutineFacade,
    'listEvaluations' | 'listGrades' | 'listAttendance'
  >;
  catalog: Pick<AcademicCatalogService, 'accepts' | 'project'>;
  clock?: () => Date;
  advanceFulfillment?: AdvanceAcademicFulfillment;
};

type ParticipationInput = AcademicParticipation & {
  localEvaluationIds: string[];
  coveredEvaluationIds: string[];
};

const participationFields = [
  'participationFrom',
  'participationTo',
  'localEvaluationIds',
  'coveredEvaluationIds',
] as const;
const attemptSelectionFields = [
  'journeyId',
  'journeyVersion',
  'offeringId',
  'lessonId',
  'lessonVersion',
] as const;

function id(value: unknown): string {
  return academicId(value) ? value.toLowerCase() : academicBadRequest();
}

function date(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value))
    return academicBadRequest();
  const parsed = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
    return academicBadRequest();
  return value;
}

function periodIndex(date: string): number {
  return Number(date.slice(0, 4)) * 2 + (Number(date.slice(5, 7)) >= 8 ? 1 : 0);
}

function version(value: unknown): number {
  return integerInRange(value, 1, Number.MAX_SAFE_INTEGER) ? value : academicBadRequest();
}

function ordinal(value: unknown): number {
  return integerInRange(value, 1, 40) ? value : academicBadRequest();
}

function reason(value: unknown): string {
  return nonblankText(value, 500) ? value.trim() : academicBadRequest();
}

function ids(value: unknown): string[] {
  if (!Array.isArray(value)) return academicBadRequest();
  const result = value.map(id);
  if (new Set(result).size !== result.length) return academicBadRequest();
  return result;
}

function participation(raw: Record<string, unknown>): ParticipationInput {
  return {
    participationFrom: date(raw.participationFrom),
    ...(raw.participationTo === undefined
      ? {}
      : { participationTo: date(raw.participationTo) }),
    localEvaluationIds: ids(raw.localEvaluationIds),
    coveredEvaluationIds: ids(raw.coveredEvaluationIds),
  };
}

function manager(context: TokenData): boolean {
  return context.role === 'administrator' || context.role === 'master';
}

function forbidden(): never {
  throw new AcademicError(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não permitida.');
}

function currentVersion(expected: number, current: number): void {
  if (expected !== current)
    academicConflict('VERSION_CONFLICT', 'Versão desatualizada. Consulte novamente.');
}

function projectAttempt({
  closure: _closure,
  explicitEvaluationSelection: _selection,
  ...attempt
}: AcademicAttemptRecord) {
  return {
    ...attempt,
    localEvaluationIds: [...attempt.localEvaluationIds],
    coveredEvaluationIds: [...attempt.coveredEvaluationIds],
  };
}

export class AcademicJourneyService
  implements AcademicGradingStructureFacade, AcademicRecognitionStructureFacade, AcademicFulfillmentStructureFacade
{
  private readonly clock: () => Date;

  constructor(private readonly d: JourneyDependencies) {
    this.clock = d.clock ?? (() => new Date());
    d.receipts.registerAuthorization(
      'createAcademicJourney',
      async (context, [journeyId]) => {
        await d.operations.management(context);
        await this.visibleJourney(context, journeyId);
      }
    );
    d.receipts.registerAuthorization(
      'adjustAcademicPlacement',
      async (context, [journeyId]) => {
        await d.operations.management(context);
        await this.visibleJourney(context, journeyId);
      }
    );
    d.receipts.registerAuthorization(
      'applyFutureJourneySubjects',
      async (context, [curriculumId]) => {
        await d.operations.management(context);
        await d.curriculumStructure.get(context, curriculumId);
      }
    );
    d.receipts.registerAuthorization(
      'createAcademicAttempt',
      async (context, [attemptId]) => {
        if (!manager(context) && context.role !== 'student') forbidden();
        await this.visibleAttempt(context, attemptId);
      }
    );
    d.receipts.registerAuthorization(
      'updateAcademicParticipation',
      async (context, [attemptId]) => {
        await d.operations.management(context);
        await this.visibleAttempt(context, attemptId);
      }
    );
    d.receipts.registerAuthorization('endAcademicParticipation', (context, [attemptId]) =>
      this.manageAttempt(context, attemptId)
    );
  }

  private async publish<T extends Effect>(
    context: TokenData,
    command: Command,
    apply: () => Promise<{ resourceIds: string[]; result: T }>
  ) {
    if (!isAcademicCommandKey(command.key)) return academicBadRequest();
    const receipt = await this.d.receipts.execute(context, {
      operationId: command.operationId,
      address: {
        key: command.key,
        method: command.method ?? 'POST',
        path: command.path,
      },
      payload: command.body,
      preconditions: typeof command.match === 'string' ? command.match : null,
      authorize: async () => {
        await command.authorize();
      },
      apply,
    });
    return { data: receipt.result as T, receiptId: receipt.receiptId };
  }

  private scoped(context: TokenData, resource: string, filters: unknown = null) {
    return [context.masterId, context.role, context.email, resource, filters];
  }

  private today(): string {
    return this.clock().toISOString().slice(0, 10);
  }

  private projectJourney(record: AcademicJourneyRecord): AcademicJourney {
    const { shiftId: _shiftId, obligations: _obligations, ...journey } = record;
    return {
      ...journey,
      currentOrdinal:
        journey.baseOrdinal +
        Math.max(0, periodIndex(this.today()) - periodIndex(journey.baseDate)),
    };
  }

  async studentOfferingAttempts(context: TokenData) {
    const student = await this.d.people.ownParticipant(context);
    return this.d.journeys
      .listAttempts(context.masterId)
      .filter(row => row.studentId === student.profileId);
  }

  private async readableAttempts(context: TokenData): Promise<AcademicAttemptRecord[]> {
    await this.d.operations.identity(context);
    if (context.role === 'student') return this.studentOfferingAttempts(context);
    const rows = this.d.journeys.listAttempts(context.masterId);
    if (manager(context)) return rows;
    if (context.role === 'teacher') {
      const lessons = await this.teacherLessons(context);
      return rows.filter(
        row => row.state === 'active' && lessons.get(row.lessonId)?.has(row.studentId)
      );
    }
    return [];
  }

  private async teacherLessons(context: TokenData) {
    const actor = await this.d.people.ownParticipant(context);
    return new Map(
      (await this.d.lessons.listEnrollmentLessons(context))
        .filter(row => row.teacherId === actor.profileId)
        .map(row => [row.id, new Set(row.studentIds)])
    );
  }

  private async readableJourneys(context: TokenData): Promise<AcademicJourneyRecord[]> {
    await this.d.operations.identity(context);
    const rows = this.d.journeys.listJourneys(context.masterId);
    if (manager(context)) return rows;
    if (context.role === 'student') {
      const actor = await this.d.people.ownParticipant(context);
      return rows.filter(row => row.studentId === actor.profileId);
    }
    const ids = new Set((await this.readableAttempts(context)).map(row => row.journeyId));
    return rows.filter(row => ids.has(row.id));
  }

  private async visibleJourney(context: TokenData, journeyId: string) {
    const key = id(journeyId);
    return (
      (await this.readableJourneys(context)).find(row => row.id === key) ??
      academicNotFound()
    );
  }

  private async visibleAttempt(context: TokenData, attemptId: string) {
    const key = id(attemptId);
    return (
      (await this.readableAttempts(context)).find(row => row.id === key) ??
      academicNotFound()
    );
  }

  private async manageAttempt(context: TokenData, attemptId: string): Promise<void> {
    await this.d.operations.management(context);
    await this.visibleAttempt(context, attemptId);
  }

  listJourneys(context: TokenData, query: Query) {
    return this.d.unitOfWork.read(async () => {
      const rows = await this.readableJourneys(context);
      const studentId = query.studentId === undefined ? undefined : id(query.studentId);
      const hasHistory = rows.some(row => row.studentId === studentId);
      if (studentId && manager(context) && !hasHistory)
        await this.d.people.participant(context, studentId, RoleUsersEnum.STUDENT);
      if (studentId && !manager(context)) {
        const actor = await this.d.people.ownParticipant(context);
        if (context.role === 'student' ? actor.profileId !== studentId : !hasHistory)
          return academicNotFound();
      }
      return this.d.operations.page(
        rows
          .filter(row => !studentId || row.studentId === studentId)
          .map(row => this.projectJourney(row))
          .sort((a, b) => a.id.localeCompare(b.id)),
        query,
        this.scoped(context, 'journeys', studentId),
        ['studentId']
      );
    });
  }

  getJourney(context: TokenData, journeyId: string) {
    return this.d.unitOfWork.read(async () =>
      this.projectJourney(await this.visibleJourney(context, journeyId))
    );
  }

  getRecognitionJourney(context: TokenData, journeyId: string) {
    return this.d.unitOfWork.read(async () => {
      const row = await this.visibleJourney(context, journeyId);
      const { id, version, status, policyId } = row;
      const obligations = row.obligations.map(({ id, gradeCeiling }) => ({
        id,
        gradeCeiling,
      }));
      return { id, version, status, policyId, obligations };
    });
  }

  advanceRecognitionJourneyVersion(
    context: TokenData,
    journeyId: string,
    expected: number
  ) {
    return this.d.unitOfWork.write(async () => {
      await this.d.operations.management(context);
      const row = await this.visibleJourney(context, journeyId);
      currentVersion(expected, row.version);
      this.d.journeys.saveJourney(context.masterId, { ...row, version: row.version + 1 });
    });
  }

  private async obligationScope(context: TokenData, rawId: string) {
    const journey = await this.visibleJourney(context, rawId);
    const attempts = (await this.readableAttempts(context)).filter(
      attempt => attempt.journeyId === journey.id
    );
    const visibleIds = new Set(attempts.map(attempt => attempt.obligationId));
    const obligations = manager(context) || context.role === 'student'
      ? journey.obligations
      : journey.obligations.filter(row => visibleIds.has(row.id));
    return { journey, attempts, obligations };
  }

  fulfillmentJourney(context: TokenData, journeyId: string) {
    return this.d.unitOfWork.read(async () => {
      const { journey, attempts, obligations } = await this.obligationScope(context, journeyId);
      const subjects = new Map(obligations.map(row => [row.id, row.subjectId]));
      return {
        id: journey.id,
        obligations,
        attempts: attempts.map(attempt => ({
          ...this.gradingAttempt(context, attempt),
          subjectId: subjects.get(attempt.obligationId) ?? academicNotFound(),
        })),
      };
    });
  }

  listObligations(context: TokenData, journeyId: string, query: Query) {
    return this.d.unitOfWork.read(async () => {
      const { journey, obligations } = await this.obligationScope(context, journeyId);
      const ordered = [...obligations].sort(
        (a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id)
      );
      return this.d.operations.page(
        ordered,
        query,
        this.scoped(context, 'obligations', journey.id)
      );
    });
  }

  listPlacements(context: TokenData, journeyId: string, query: Query) {
    return this.d.unitOfWork.read(async () => {
      await this.d.operations.management(context);
      const row = await this.visibleJourney(context, journeyId);
      return this.d.operations.page(
        this.d.journeys.listPlacements(context.masterId, row.id),
        query,
        this.scoped(context, 'placements', row.id)
      );
    });
  }

  private async snapshot(
    context: TokenData,
    member: AcademicCurriculumSubject
  ): Promise<AcademicObligation> {
    const subject = await this.d.subjects.find(context.masterId, member.subjectId);
    if (!subject || subject.state !== 'active' || !subject.gradeCeiling)
      return academicInvalid(
        'ACADEMIC_SCALE_MAPPING_REQUIRED',
        'Configure o teto das disciplinas.'
      );
    return {
      ...member,
      id: randomUUID(),
      subjectName: subject.name,
      gradeCeiling: subject.gradeCeiling,
    };
  }

  async createJourney(context: TokenData, body: unknown, key: unknown) {
    const raw =
      recordWithFields(body, ['studentId', 'curriculumId', 'enteredOn']) ??
      academicBadRequest();
    const studentId = id(raw.studentId);
    const curriculumId = id(raw.curriculumId);
    const enteredOn = date(raw.enteredOn);
    return this.publish(
      context,
      {
        operationId: 'createAcademicJourney',
        path: journeyPath,
        key,
        body: { studentId, curriculumId, enteredOn },
        authorize: async () => {
          await this.d.operations.management(context);
          await this.d.people.participant(context, studentId, RoleUsersEnum.STUDENT);
          await this.d.curriculumStructure.get(context, curriculumId);
        },
      },
      async () => {
        const { state, journeys, curriculumStructure } = this.d;
        const school = context.masterId;
        const curriculum = await this.d.curricula.find(school, curriculumId);
        const structure = await curriculumStructure.get(context, curriculumId);
        if (
          curriculum?.state !== 'active' ||
          structure.readiness !== 'ready' ||
          !structure.shiftId
        )
          return academicInvalid(
            'CURRICULUM_NOT_READY',
            'Use um currículo ativo e pronto.'
          );
        const { policyId, shiftId } = structure;
        if (!policyId)
          return academicInvalid(
            'ACADEMIC_POLICY_REQUIRED',
            'Configure a política acadêmica.'
          );
        if (enteredOn > this.today())
          return academicInvalid(
            'INVALID_ENTRY_DATE',
            'O ingresso não pode estar no futuro.'
          );
        if (
          journeys
            .listJourneys(school)
            .some(
              row =>
                row.studentId === studentId &&
                row.curriculumId === curriculumId &&
                row.status === 'ongoing'
            )
        )
          return academicConflict(
            'JOURNEY_ALREADY_ACTIVE',
            'Já existe um percurso ativo neste currículo.'
          );
        const obligations = await Promise.all(
          structure.subjects.map(member => this.snapshot(context, member))
        );
        const row: AcademicJourneyRecord = {
          id: randomUUID(),
          version: 1,
          studentId,
          curriculumId,
          enteredOn,
          baseDate: enteredOn,
          baseOrdinal: 1,
          status: 'ongoing',
          policyId,
          shiftId,
          obligations,
        };
        if (!structure.shiftLocked) {
          const shift = state.findShift(school, shiftId) ?? academicNotFound();
          if (!shift.frozen)
            state.saveShift(school, {
              ...shift,
              frozen: true,
              version: shift.version + 1,
            });
          const definition =
            state.findStructure(school, curriculumId) ?? academicNotFound();
          state.saveStructure(school, { ...definition, shiftLocked: true });
          await this.d.curricula.update(school, curriculum);
        }
        journeys.saveJourney(school, row);
        return { resourceIds: [row.id], result: this.projectJourney(row) };
      }
    );
  }

  async adjustPlacement(
    context: TokenData,
    journeyId: string,
    body: unknown,
    key: unknown,
    match: unknown
  ) {
    const raw =
      recordWithFields(body, ['baseDate', 'baseOrdinal', 'reason']) ??
      academicBadRequest();
    const input = {
      baseDate: date(raw.baseDate),
      baseOrdinal: ordinal(raw.baseOrdinal),
      reason: reason(raw.reason),
    };
    const journey = id(journeyId);
    const result = await this.publish(
      context,
      {
        operationId: 'adjustAcademicPlacement',
        path: journeyPath + '/' + journey + '/adjustments',
        key,
        match,
        body: input,
        authorize: async () => {
          await this.d.operations.management(context);
          await this.visibleJourney(context, journey);
        },
      },
      async () => {
        const actorId = await this.d.operations.identity(context);
        const row = await this.visibleJourney(context, journey);
        this.ongoing(row);
        checkVersion(match, row.version);
        if (input.baseDate < row.enteredOn || input.baseDate > this.today())
          return academicInvalid(
            'INVALID_PLACEMENT_DATE',
            'Use uma data entre o ingresso e hoje.'
          );
        const placement: AcademicPlacement = {
          ...input,
          id: randomUUID(),
          journeyId: journey,
          version: 1,
          beforeDate: row.baseDate,
          beforeOrdinal: row.baseOrdinal,
          actorId,
          recordedAt: this.clock().toISOString(),
        };
        this.d.journeys.saveJourney(context.masterId, {
          ...row,
          version: row.version + 1,
          baseDate: placement.baseDate,
          baseOrdinal: placement.baseOrdinal,
        });
        this.d.journeys.appendPlacement(context.masterId, placement);
        this.d.advanceFulfillment?.(context.masterId, { journeyId: row.id });
        return { resourceIds: [journey, placement.id], result: placement };
      }
    );
    // A committed write increments the exact If-Match version once, also on replay.
    return { ...result, journeyVersion: Number((match as string).slice(1, -1)) + 1 };
  }

  private ongoing(row: AcademicJourneyRecord): void {
    if (row.status !== 'ongoing')
      academicConflict('JOURNEY_COMPLETED', 'O percurso concluído permanece preservado.');
  }

  async addFutureSubjects(
    context: TokenData,
    curriculumId: string,
    body: unknown,
    key: unknown,
    match: unknown
  ) {
    const raw =
      recordWithFields(body, ['journeys', 'subjects', 'reason']) ?? academicBadRequest();
    if (
      !Array.isArray(raw.journeys) ||
      !raw.journeys.length ||
      raw.journeys.length > 100 ||
      !Array.isArray(raw.subjects) ||
      !raw.subjects.length
    )
      return academicBadRequest();
    const targets = raw.journeys.map(item => {
      const row = recordWithFields(item, ['resourceId', 'version']) ?? academicBadRequest();
      return { id: id(row.resourceId), version: version(row.version) };
    });
    const members = raw.subjects.map(item => {
      const row =
        recordWithFields(item, ['subjectId', 'ordinal']) ?? academicBadRequest();
      return { subjectId: id(row.subjectId), ordinal: ordinal(row.ordinal) };
    });
    if (
      new Set(targets.map(row => row.id)).size !== targets.length ||
      new Set(members.map(row => row.subjectId)).size !== members.length
    )
      return academicBadRequest();
    const curriculum = id(curriculumId);
    const school = context.masterId;
    const motive = reason(raw.reason);
    return this.publish(
      context,
      {
        operationId: 'applyFutureJourneySubjects',
        path: journeyAdditionsPath(curriculum),
        key,
        match,
        body: { journeys: targets, subjects: members, reason: motive },
        authorize: async () => {
          await this.d.operations.management(context);
          await this.d.curriculumStructure.get(context, curriculum);
          for (const target of targets) {
            const journey = await this.visibleJourney(context, target.id);
            if (journey.curriculumId !== curriculum) academicNotFound();
          }
        },
      },
      async () => {
        const structure = await this.d.curriculumStructure.get(context, curriculum);
        checkVersion(match, structure.version);
        if (structure.readiness !== 'ready')
          return academicInvalid(
            'CURRICULUM_NOT_READY',
            'Use um currículo ativo e pronto.'
          );
        if (
          members.some(
            member =>
              !structure.subjects.some(
                row =>
                  row.subjectId === member.subjectId && row.ordinal === member.ordinal
              )
          )
        )
          return academicInvalid(
            'INVALID_OBLIGATION',
            'Use disciplinas do currículo vigente.'
          );
        const entity =
          (await this.d.curricula.find(school, curriculum)) ?? academicNotFound();
        if (entity.state !== 'active')
          return academicInvalid(
            'CURRICULUM_NOT_READY',
            'Use um currículo ativo e pronto.'
          );
        const affected = [];
        for (const target of targets) {
          const row = await this.visibleJourney(context, target.id);
          this.ongoing(row);
          currentVersion(target.version, row.version);
          if (
            members.some(
              member =>
                member.ordinal <= this.projectJourney(row).currentOrdinal ||
                row.obligations.some(existing => existing.subjectId === member.subjectId)
            )
          )
            return academicInvalid(
              'INVALID_OBLIGATION',
              'Selecione disciplinas de períodos futuros.'
            );
          const obligations = await Promise.all(
            members.map(member => this.snapshot(context, member))
          );
          const journeyVersion = row.version + 1;
          this.d.journeys.saveJourney(school, {
            ...row,
            version: journeyVersion,
            obligations: [...row.obligations, ...obligations],
          });
          this.d.advanceFulfillment?.(school, { journeyId: row.id });
          affected.push({
            journeyId: row.id,
            journeyVersion,
            obligationIds: obligations.map(item => item.id),
          });
        }
        this.d.journeys.appendJourneyAddition(school, {
          id: randomUUID(),
          curriculumId: curriculum,
          reason: motive,
          affected,
          actorId: await this.d.operations.identity(context),
          recordedAt: this.clock().toISOString(),
        });
        await this.d.curricula.update(school, entity);
        const current = await this.d.curriculumStructure.get(context, curriculum);
        return {
          resourceIds: [curriculum, ...targets.map(target => target.id)],
          result: {
            ...current,
            subjects: current.subjects.map(({ subjectId, ordinal }) => ({
              subjectId,
              ordinal,
            })),
          },
        };
      }
    );
  }

  private associated(context: TokenData, lessonId: string) {
    const school = context.masterId;
    return this.d.state
      .offerIds(school, lessonId)
      .map(id => this.d.state.findOffering(school, id) ?? academicNotFound());
  }

  private async grid(context: TokenData) {
    const school = context.masterId;
    const lessons = await this.d.lessons.listEnrollmentLessons(context);
    const attempts = this.d.journeys.listAttempts(school);
    const gradeStudents = await this.d.listLegacyGradeStudents(school);
    const openOfferings = this.d.state
      .listOfferings(school)
      .filter(row => row.state === 'open');
    const eligibleCurricula = new Set<string>();
    const curriculumIds = new Set(openOfferings.map(row => row.curriculumId));
    for (const curriculumId of curriculumIds) {
      if (await this.d.curriculumStructure.isReadyForEnrollment(context, curriculumId))
        eligibleCurricula.add(curriculumId);
    }
    const occupations = lessons
      .filter(row => row.state === 'active')
      .flatMap<CatalogOccupation>(lesson => {
        const offerings = this.associated(context, lesson.id);
        const legacyStudents = gradeStudents.get(lesson.id);
        if (!offerings.length) {
          return legacyStudents?.size
            ? [{ lesson, dates: null, teacher: false, studentIds: [...legacyStudents] }]
            : [];
        }
        const related = attempts.filter(row => row.lessonId === lesson.id);
        // Participants migrated to a journey occupy only their actual attempt interval.
        // Unmapped participants from the roster and active legacy grades use the explicit offering dates.
        const unmapped = [
          ...new Set([...lesson.studentIds, ...(legacyStudents ?? [])]),
        ].filter(studentId => !related.some(row => row.studentId === studentId));
        return offerings
          .filter(row => row.state === 'open')
          .flatMap(offering => [
            { lesson, dates: offering, teacher: true, studentIds: unmapped },
            ...related
              .filter(row => row.state === 'active' && row.offeringId === offering.id)
              .map(row => ({
                lesson,
                teacher: false,
                studentIds: [row.studentId],
                dates: {
                  startsOn: row.participationFrom,
                  endsOn: row.participationTo ?? offering.endsOn,
                },
              })),
          ]);
      });
    return { lessons, attempts, occupations, eligibleCurricula };
  }

  private eligible(
    context: TokenData,
    journey: AcademicJourneyRecord,
    offering: AcademicOffering,
    lesson: Awaited<
      ReturnType<AcademicEnrollmentLessons['listEnrollmentLessons']>
    >[number],
    grid: Awaited<ReturnType<AcademicJourneyService['grid']>>,
    participationDates: { startsOn: string; endsOn: string }
  ) {
    const school = context.masterId;
    const associated = this.associated(context, lesson.id);
    if (
      journey.status !== 'ongoing' ||
      offering.state !== 'open' ||
      offering.endsOn < journey.enteredOn ||
      !grid.eligibleCurricula.has(offering.curriculumId) ||
      offering.ordinal % 2 !== offering.calendar.calendarPeriod % 2 ||
      !journey.obligations.some(row => row.subjectId === lesson.subjectId) ||
      !associated.some(row => row.id === offering.id) ||
      associated.some(row => row.state !== 'open') ||
      grid.attempts.some(
        row =>
          row.journeyId === journey.id &&
          row.offeringId === offering.id &&
          row.lessonId === lesson.id &&
          row.state === 'active'
      )
    )
      return false;
    const shifts = new Set([journey.shiftId, ...associated.map(row => row.shiftId)]);
    const ranges = [...shifts].map(
      id => this.d.state.findShift(school, id) ?? academicNotFound()
    );
    return this.d.catalog.accepts(
      lesson,
      participationDates,
      journey.studentId,
      ranges,
      grid.occupations
    );
  }

  listEligibleLessons(context: TokenData, journeyId: string, query: Query) {
    return this.d.unitOfWork.read(async () => {
      if (!manager(context) && context.role !== 'student') return forbidden();
      const journey = await this.visibleJourney(context, journeyId);
      const { year, calendarPeriod } = query;
      if (
        typeof year !== 'string' ||
        !/^[1-9][0-9]{0,3}$/.test(year) ||
        (calendarPeriod !== '1' && calendarPeriod !== '2')
      )
        return academicBadRequest();
      const grid = await this.grid(context);
      const rows = [];
      const curriculumNames = new Map<string, string>();
      for (const lesson of grid.lessons) {
        for (const offering of this.associated(context, lesson.id)) {
          if (
            offering.calendar.year !== Number(year) ||
            offering.calendar.calendarPeriod !== Number(calendarPeriod) ||
            (context.role === 'student' && journey.enteredOn > offering.startsOn)
          )
            continue;
          const startsOn =
            journey.enteredOn > offering.startsOn ? journey.enteredOn : offering.startsOn;
          if (
            !this.eligible(context, journey, offering, lesson, grid, {
              startsOn,
              endsOn: offering.endsOn,
            })
          )
            continue;
          const row = this.d.catalog.project(offering, lesson);
          if (!row) continue;
          let curriculumName = curriculumNames.get(offering.curriculumId);
          if (curriculumName === undefined) {
            const curriculum = await this.d.curricula.find(
              context.masterId,
              offering.curriculumId
            );
            curriculumName = curriculum?.name ?? 'Currículo';
            curriculumNames.set(offering.curriculumId, curriculumName);
          }
          rows.push({
            ...row,
            offeringContext: {
              curriculumName,
              cohort: offering.cohort,
              ordinal: offering.ordinal,
            },
          });
        }
      }
      rows.sort(
        (a, b) =>
          a.lessonId.localeCompare(b.lessonId) || a.offeringId.localeCompare(b.offeringId)
      );
      return this.d.operations.page(
        rows,
        query,
        this.scoped(context, 'eligible', [journey.id, year, calendarPeriod]),
        ['year', 'calendarPeriod']
      );
    });
  }

  listAttempts(context: TokenData, query: Query) {
    return this.d.unitOfWork.read(async () => {
      const available = await this.readableAttempts(context);
      if (
        (query.studentId !== undefined || query.state !== undefined) &&
        !manager(context)
      )
        return forbidden();
      const journeyId = query.journeyId === undefined ? undefined : id(query.journeyId);
      const offeringId =
        query.offeringId === undefined ? undefined : id(query.offeringId);
      const lessonId = query.lessonId === undefined ? undefined : id(query.lessonId);
      const studentId = query.studentId === undefined ? undefined : id(query.studentId);
      const state = query.state;
      if (state !== undefined && state !== 'active' && state !== 'ended')
        return academicBadRequest();
      if (journeyId) await this.visibleJourney(context, journeyId);
      if (studentId && !available.some(row => row.studentId === studentId))
        await this.d.people.participant(context, studentId, RoleUsersEnum.STUDENT);
      if (lessonId && !available.some(row => row.lessonId === lessonId)) {
        const allowed =
          context.role === 'teacher'
            ? (await this.teacherLessons(context)).has(lessonId)
            : manager(context) &&
              (await this.d.lessons.listEnrollmentLessons(context)).some(
                row => row.id === lessonId
              );
        if (!allowed) return academicNotFound();
      }
      if (offeringId) {
        if (!this.d.state.findOffering(context.masterId, offeringId))
          return academicNotFound();
        if (!manager(context) && !available.some(row => row.offeringId === offeringId)) {
          if (context.role !== 'teacher') return academicNotFound();
          const lessonIds = lessonId
            ? [lessonId]
            : [...(await this.teacherLessons(context)).keys()];
          if (
            !lessonIds.some(id =>
              this.associated(context, id).some(row => row.id === offeringId)
            )
          )
            return academicNotFound();
        }
      }
      const rows = available
        .filter(
          row =>
            (!journeyId || row.journeyId === journeyId) &&
            (!offeringId || row.offeringId === offeringId) &&
            (!lessonId || row.lessonId === lessonId) &&
            (!studentId || row.studentId === studentId) &&
            (!state || row.state === state)
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      return this.d.operations.page(
        rows.map(projectAttempt),
        query,
        this.scoped(context, 'attempts', [
          journeyId,
          offeringId,
          lessonId,
          studentId,
          state,
        ]),
        ['journeyId', 'offeringId', 'lessonId', 'studentId', 'state']
      );
    });
  }

  getAttempt(context: TokenData, attemptId: string) {
    return this.d.unitOfWork.read(async () =>
      projectAttempt(await this.visibleAttempt(context, attemptId))
    );
  }

  private hasExplicitEvaluationSelection(context: TokenData, row: AcademicAttemptRecord): boolean {
    if (row.explicitEvaluationSelection !== undefined) return row.explicitEvaluationSelection;
    const schoolId = context.masterId;
    const offering = this.d.state.findOffering(schoolId, row.offeringId);
    return row.coveredEvaluationIds.length > 0 ||
      this.d.journeys.hasParticipationAdjustment(schoolId, row.id) ||
      !!offering && (row.participationFrom !== offering.startsOn ||
        (row.participationTo !== undefined && row.participationTo !== offering.endsOn));
  }

  private gradingAttempt(context: TokenData, row: AcademicAttemptRecord): AcademicGradingAttempt {
    const scope = {
      id: row.id,
      obligationId: row.obligationId,
      studentId: row.studentId,
      lessonId: row.lessonId,
      offeringId: row.offeringId,
      localEvaluationIds: [...row.localEvaluationIds],
      explicitEvaluationSelection: this.hasExplicitEvaluationSelection(context, row),
      hasEntryCoverage: row.coveredEvaluationIds.length > 0,
      coveredEvaluationIds: [...row.coveredEvaluationIds],
      participationFrom: row.participationFrom,
      participationTo: row.participationTo,
    };
    if (row.state === 'active') return { ...scope, state: 'active' };
    if (!row.closure)
      return academicInvalid('ACADEMIC_MAPPING_REQUIRED', 'A retirada precisa de um registro de encerramento.');
    const { recordedAt, effectiveThrough } = row.closure;
    return { ...scope, state: 'ended', closure: { recordedAt, effectiveThrough } };
  }

  getGradingAttempt(context: TokenData, attemptId: string) {
    return this.d.unitOfWork.read(async () =>
      this.gradingAttempt(context, await this.visibleAttempt(context, attemptId))
    );
  }

  getRecoveryAttempt(context: TokenData, attemptId: string) {
    return this.d.unitOfWork.read(async () => {
      const row = await this.visibleAttempt(context, attemptId);
      const obligation = this.d.journeys.getJourney(context.masterId, row.journeyId)
        ?.obligations.find(item => item.id === row.obligationId) ?? academicNotFound();
      return {
        ...this.gradingAttempt(context, row),
        subjectId: obligation.subjectId,
        version: row.version,
      };
    });
  }

  advanceAcademicAttemptVersion(context: TokenData, attemptId: string, expected: number) {
    return this.d.unitOfWork.write(async () => {
      if (!manager(context) && context.role !== 'teacher') return forbidden();
      const row = await this.visibleAttempt(context, attemptId);
      currentVersion(expected, row.version);
      const version = row.version + 1;
      this.d.journeys.saveAttempt(context.masterId, { ...row, version });
      return version;
    });
  }

  listGradingAttempts(context: TokenData, journeyId: string) {
    return this.d.unitOfWork.read(async () => {
      const journey = await this.visibleJourney(context, journeyId);
      return (await this.readableAttempts(context))
        .filter(attempt => attempt.journeyId === journey.id)
        .map(attempt => {
          const obligation = journey.obligations.find(row => row.id === attempt.obligationId)
            ?? academicNotFound();
          return { ...this.gradingAttempt(context, attempt), subjectId: obligation.subjectId };
        });
    });
  }

  async offeringAttemptsForLesson(context: TokenData, lesson: { id: string; subjectId: string }, offeringId: string) {
    const rows = this.d.journeys.listAttempts(context.masterId)
      .filter(attempt => attempt.lessonId === lesson.id);
    const visible = context.role === 'teacher'
      ? new Set((await this.readableAttempts(context)).map(row => row.id))
      : null;
    const attempts = rows.filter(attempt => attempt.offeringId === offeringId && (!visible || visible.has(attempt.id))).map(attempt => ({
      ...this.gradingAttempt(context, attempt),
      subjectId: lesson.subjectId,
      journeyId: attempt.journeyId,
    }));
    return { attempts, mappedStudents: new Set(rows.map(row => row.studentId)) };
  }

  async visibleGradingOfferings(context: TokenData, lessonId: string) {
    const attempts = await this.readableAttempts(context);
    return new Set(attempts.filter(row => row.lessonId === lessonId).map(row => row.offeringId));
  }

  gradingCoverageForLesson(context: TokenData, lessonId: string) {
    const rows = this.d.journeys.listAttempts(context.masterId)
      .filter(attempt => attempt.lessonId === lessonId);
    return {
      attempts: rows.map(row => this.gradingAttempt(context, row)),
      coveredEvaluationIds: [...new Set(rows.flatMap(row => row.coveredEvaluationIds))],
    };
  }

  private dates(
    input: AcademicParticipation,
    offering: AcademicOffering,
    journey: AcademicJourneyRecord
  ) {
    const from = input.participationFrom;
    const to = input.participationTo ?? offering.endsOn;
    if (
      from < offering.startsOn ||
      from < journey.enteredOn ||
      to > offering.endsOn ||
      to < from
    )
      return academicInvalid(
        'INVALID_PARTICIPATION',
        'Use datas compatíveis com oferta e ingresso.'
      );
    return { startsOn: from, endsOn: to };
  }

  private openOfferings(context: TokenData, lessonId: string) {
    const rows = this.associated(context, lessonId);
    if (rows.some(row => row.state !== 'open'))
      return academicConflict(
        'OFFERING_CONCLUDED',
        'A realização concluída permanece preservada.'
      );
    return rows;
  }

  private bumpOfferings(context: TokenData, rows: AcademicOffering[]) {
    for (const row of rows)
      this.d.state.saveOffering(context.masterId, { ...row, version: row.version + 1 });
  }

  private async activeLessonEvaluations(context: TokenData, lessonId: string) {
    return (await this.d.routine.listEvaluations(context)).filter(
      row => row.lessonId === lessonId && row.state === 'active'
    );
  }

  private async validateEvaluations(
    context: TokenData,
    lessonId: string,
    input: AcademicParticipation,
    participationFrom: string
  ) {
    const active = await this.activeLessonEvaluations(context, lessonId);
    const supplied = [...input.localEvaluationIds, ...input.coveredEvaluationIds];
    const selected = new Set(supplied);
    if (
      selected.size !== supplied.length ||
      selected.size !== active.length ||
      active.some(row => !selected.has(row.id))
    )
      return academicInvalid(
        'INVALID_EVALUATION_COVERAGE',
        'Cubra cada avaliação regular uma única vez.'
      );
    const covered = new Set(input.coveredEvaluationIds);
    if (
      active.some(
        row =>
          covered.has(row.id) &&
          (row.applicationStatus !== 'applied' ||
            !row.assessedOn ||
            row.assessedOn >= participationFrom)
      )
    )
      return academicInvalid(
        'INVALID_EVALUATION_COVERAGE',
        'A cobertura anterior exige avaliações aplicadas antes da participação.'
      );
  }

  async createAttempt(context: TokenData, body: unknown, key: unknown) {
    const raw =
      recordWithFields(body, [
        ...attemptSelectionFields,
        'offeringVersion',
        'obligationId',
        ...participationFields,
      ]) ?? academicBadRequest();
    const selection = {
      journeyId: id(raw.journeyId),
      journeyVersion: version(raw.journeyVersion),
      offeringId: id(raw.offeringId),
      lessonId: id(raw.lessonId),
      lessonVersion: version(raw.lessonVersion),
    };
    const managesParticipation = [
      'offeringVersion',
      'obligationId',
      ...participationFields,
    ].some(field => Object.hasOwn(raw, field));
    const explicit = managesParticipation
      ? {
          offeringVersion: version(raw.offeringVersion),
          obligationId: id(raw.obligationId),
          ...participation(raw),
        }
      : undefined;
    const school = context.masterId;
    return this.publish(
      context,
      {
        operationId: 'createAcademicAttempt',
        path: attemptPath,
        key,
        body: { ...selection, ...explicit },
        authorize: async () => {
          if (!manager(context) && context.role !== 'student') forbidden();
          if (!explicit && context.role !== 'student') forbidden();
          await this.visibleJourney(context, selection.journeyId);
        },
      },
      async () => {
        const journey = await this.visibleJourney(context, selection.journeyId);
        this.ongoing(journey);
        await this.d.people.participant(
          context,
          journey.studentId,
          RoleUsersEnum.STUDENT
        );
        const grid = await this.grid(context);
        const lesson =
          grid.lessons.find(row => row.id === selection.lessonId) ?? academicNotFound();
        const offering =
          this.associated(context, lesson.id).find(
            row => row.id === selection.offeringId
          ) ?? academicNotFound();
        const obligation =
          journey.obligations.find(
            row =>
              row.subjectId === lesson.subjectId &&
              (!explicit || row.id === explicit.obligationId)
          ) ?? academicNotFound();
        if (!this.d.catalog.project(offering, lesson)) return academicNotFound();
        const affected = this.openOfferings(context, lesson.id);
        currentVersion(selection.journeyVersion, journey.version);
        currentVersion(selection.lessonVersion, lesson.version);
        if (explicit) currentVersion(explicit.offeringVersion, offering.version);
        if (!explicit && journey.enteredOn > offering.startsOn)
          return academicConflict(
            'ATTEMPT_NOT_ELIGIBLE',
            'A aula não está disponível para autoinscrição integral.'
          );
        const input = explicit ?? {
          participationFrom: offering.startsOn,
          participationTo: offering.endsOn,
          localEvaluationIds: [],
          coveredEvaluationIds: [],
        };
        const dates = this.dates(input, offering, journey);
        if (
          !manager(context) &&
          (dates.startsOn !== offering.startsOn ||
            dates.endsOn !== offering.endsOn ||
            input.coveredEvaluationIds.length)
        )
          return forbidden();
        if (input.coveredEvaluationIds.length && dates.startsOn === offering.startsOn)
          return academicInvalid(
            'INVALID_EVALUATION_COVERAGE',
            'A equivalência exige ingresso parcial.'
          );
        if (!this.eligible(context, journey, offering, lesson, grid, dates))
          return academicConflict(
            'ATTEMPT_NOT_ELIGIBLE',
            'A aula não está disponível para esta tentativa.'
          );
        await this.d.lessons.enroll(context, lesson.id, journey.studentId);
        if (explicit)
          await this.validateEvaluations(context, lesson.id, explicit, dates.startsOn);
        // Evaluation listings are scoped to enrolled students, including within this candidate.
        const localEvaluationIds =
          explicit?.localEvaluationIds ??
          (await this.activeLessonEvaluations(context, lesson.id)).map(row => row.id);
        const attempt = {
          id: randomUUID(),
          version: 1,
          studentId: journey.studentId,
          journeyId: journey.id,
          obligationId: obligation.id,
          destinationCurriculumId: journey.curriculumId,
          originCurriculumId: offering.curriculumId,
          offeringId: offering.id,
          lessonId: lesson.id,
          participationFrom: input.participationFrom,
          ...(input.participationTo === undefined
            ? {}
            : { participationTo: input.participationTo }),
          localEvaluationIds,
          coveredEvaluationIds: input.coveredEvaluationIds,
          state: 'active',
          explicitEvaluationSelection: !!explicit && manager(context),
        } satisfies AcademicAttemptRecord;
        this.d.journeys.saveAttempt(school, attempt);
        this.d.advanceFulfillment?.(school, { journeyId: journey.id });
        this.d.journeys.saveJourney(school, { ...journey, version: journey.version + 1 });
        this.bumpOfferings(context, affected);
        return {
          resourceIds: [attempt.id, journey.id, offering.id, lesson.id],
          result: projectAttempt(attempt),
        };
      }
    );
  }

  async updateParticipation(
    context: TokenData,
    attemptId: string,
    body: unknown,
    key: unknown,
    match: unknown
  ) {
    const raw =
      recordWithFields(body, [...participationFields, 'reason']) ?? academicBadRequest();
    const input = participation(raw);
    const motive = reason(raw.reason);
    const attempt = id(attemptId);
    return this.publish(
      context,
      {
        operationId: 'updateAcademicParticipation',
        path: attemptPath + '/' + attempt + '/participation',
        method: 'PUT',
        key,
        match,
        body: { ...input, reason: motive },
        authorize: async () => {
          await this.d.operations.management(context);
          await this.visibleAttempt(context, attempt);
        },
      },
      async () => {
        const actorId = await this.d.operations.identity(context);
        const row = await this.visibleAttempt(context, attempt);
        const journey = await this.visibleJourney(context, row.journeyId);
        this.ongoing(journey);
        if (row.state !== 'active')
          return academicConflict(
            'ATTEMPT_ENDED',
            'A tentativa encerrada permanece preservada.'
          );
        checkVersion(match, row.version);
        const affected = this.openOfferings(context, row.lessonId);
        const offering =
          affected.find(offer => offer.id === row.offeringId) ?? academicNotFound();
        const dates = this.dates(input, offering, journey);
        if (input.coveredEvaluationIds.length && dates.startsOn === offering.startsOn)
          return academicInvalid(
            'INVALID_EVALUATION_COVERAGE',
            'A equivalência exige ingresso parcial.'
          );
        await this.validateEvaluations(context, row.lessonId, input, dates.startsOn);
        const covered = new Set(input.coveredEvaluationIds);
        const grades = await this.d.routine.listGrades(context);
        if (
          grades.some(
            grade =>
              grade.state === 'active' &&
              grade.studentId === row.studentId &&
              covered.has(grade.evaluationId)
          )
        )
          return academicConflict(
            'PARTICIPATION_HAS_RECORDS',
            'A alteração excluiria registros locais.'
          );
        const attendance = await this.d.routine.listAttendance(context);
        if (
          attendance.some(
            mark =>
              mark.state === 'active' &&
              mark.studentId === row.studentId &&
              mark.lessonId === row.lessonId &&
              (mark.occurredOn < dates.startsOn || mark.occurredOn > dates.endsOn)
          )
        )
          return academicConflict(
            'PARTICIPATION_HAS_RECORDS',
            'A alteração excluiria presenças locais.'
          );
        const grid = await this.grid(context);
        const lesson =
          grid.lessons.find(item => item.id === row.lessonId) ?? academicNotFound();
        if (
          !this.eligible(
            context,
            journey,
            offering,
            lesson,
            {
              ...grid,
              attempts: grid.attempts.filter(item => item.id !== row.id),
            },
            dates
          )
        )
          return academicConflict(
            'ATTEMPT_NOT_ELIGIBLE',
            'A aula não está disponível neste intervalo.'
          );
        const { participationTo: _end, ...stored } = row;
        const updated = {
          ...stored,
          ...input,
          explicitEvaluationSelection: true,
          version: row.version + 1,
        };
        this.d.journeys.saveAttempt(context.masterId, updated);
        this.d.advanceFulfillment?.(context.masterId, { journeyId: row.journeyId });
        this.d.journeys.appendParticipationAdjustment(context.masterId, {
          attemptId: attempt,
          version: updated.version,
          before: {
            participationFrom: row.participationFrom,
            ...(row.participationTo === undefined
              ? {}
              : { participationTo: row.participationTo }),
            localEvaluationIds: row.localEvaluationIds,
            coveredEvaluationIds: row.coveredEvaluationIds,
          },
          after: input,
          reason: motive,
          actorId,
          recordedAt: this.clock().toISOString(),
        });
        this.bumpOfferings(context, affected);
        return {
          resourceIds: [attempt, row.journeyId, row.offeringId, row.lessonId],
          result: projectAttempt(updated),
        };
      }
    );
  }

  endParticipation(context: TokenData, attemptId: string, key: unknown, match: unknown) {
    const attempt = id(attemptId);
    return this.publish(
      context,
      {
        operationId: 'endAcademicParticipation',
        path: attemptPath + '/' + attempt + '/participation',
        method: 'DELETE',
        key,
        match,
        body: null,
        authorize: () => this.manageAttempt(context, attempt),
      },
      async () => {
        const schoolId = context.masterId;
        const row = await this.visibleAttempt(context, attempt);
        checkVersion(match, row.version);
        if (row.state !== 'active')
          return academicConflict(
            'ATTEMPT_ENDED',
            'A tentativa encerrada permanece preservada.'
          );
        const journey = await this.visibleJourney(context, row.journeyId);
        this.ongoing(journey);
        const affected = this.openOfferings(context, row.lessonId);
        const offering =
          affected.find(offer => offer.id === row.offeringId) ?? academicNotFound();

        const actorId = await this.d.operations.identity(context);
        const recordedAt = this.clock().toISOString();
        const endedOn = recordedAt.slice(0, 10);
        const previousLimit = row.participationTo ?? offering.endsOn;
        const covered = new Set(row.coveredEvaluationIds);
        const local = this.hasExplicitEvaluationSelection(context, row)
          ? row.localEvaluationIds
          : (await this.activeLessonEvaluations(context, row.lessonId))
              .map(evaluation => evaluation.id)
              .filter(id => !covered.has(id));
        const ended = {
          ...row,
          localEvaluationIds: local,
          version: row.version + 1,
          state: 'ended',
          endedOn,
          closure: {
            actorId,
            recordedAt,
            effectiveThrough: previousLimit < endedOn ? previousLimit : endedOn,
          },
        } satisfies AcademicAttemptRecord;
        this.d.journeys.saveAttempt(schoolId, ended);
        this.d.advanceFulfillment?.(schoolId, { journeyId: row.journeyId });
        if (
          !this.d.journeys
            .listAttempts(schoolId)
            .some(
              other =>
                other.state === 'active' &&
                other.lessonId === row.lessonId &&
                other.studentId === row.studentId
            )
        ) {
          await this.d.lessons.withdraw(context, row.lessonId, row.studentId);
        }
        this.d.journeys.saveJourney(schoolId, {
          ...journey,
          version: journey.version + 1,
        });
        this.bumpOfferings(context, affected);
        return {
          resourceIds: [attempt, row.journeyId, row.offeringId, row.lessonId],
          result: projectAttempt(ended),
        };
      }
    );
  }
}
