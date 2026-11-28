import { createHmac, randomBytes, randomUUID } from 'crypto';
import {
  isAcademicCommandKey,
  type AcademicOperationReceipts,
} from '@/modules/@shared/application/operation-receipts';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicFulfillmentService } from '@/modules/academic-view/application/academic-fulfillment.service';
import {
  academicBadRequest,
  academicId,
  academicInvalid,
  checkVersion,
  recordWithFields,
  type AcademicConclusion,
  type AcademicAttempt,
  type AdvanceAcademicFulfillment,
  type AcademicConclusionsGateway,
  type AcademicStructureOperations,
} from '@/modules/subject-curriculum-management/application/public';

export const academicConclusionsPath = (journeyId: string) =>
  '/api/v1/academic/journeys/' + journeyId + '/conclusions';
const operationId = 'confirmAcademicConclusion';
type Query = Record<string, unknown>;

/** Run from a producer's write candidate, after the affected IDs are known. */
export function createFulfillmentVersionAdvancer(
  history: Pick<AcademicConclusionsGateway, 'advance'>,
  structure: {
    getAttempt(schoolId: string, id: string): AcademicAttempt | undefined;
    listAttempts(schoolId: string): readonly AcademicAttempt[];
  }
): AdvanceAcademicFulfillment {
  return (schoolId, ...targets) => {
    const journeys = new Set<string>();
    for (const target of targets) {
      if ('journeyId' in target) {
        journeys.add(target.journeyId);
      } else if ('attemptId' in target) {
        const attempt = structure.getAttempt(schoolId, target.attemptId);
        if (attempt) journeys.add(attempt.journeyId);
      } else {
        for (const attempt of structure.listAttempts(schoolId)) {
          const applies =
            'offeringId' in target
              ? attempt.offeringId === target.offeringId
              : attempt.lessonId === target.lessonId &&
                (target.studentId === undefined ||
                  attempt.studentId === target.studentId);
          if (applies) journeys.add(attempt.journeyId);
        }
      }
    }
    for (const journeyId of journeys) history.advance(schoolId, journeyId);
  };
}

export class AcademicConclusionCoordinator {
  private readonly projectionSecret = randomBytes(32);

  constructor(
    private readonly d: {
      unitOfWork: UnitOfWork;
      fulfillment: AcademicFulfillmentService;
      history: AcademicConclusionsGateway;
      operations: AcademicStructureOperations;
      receipts: AcademicOperationReceipts;
      authorizeJourney: (context: TokenData, id: string) => Promise<unknown>;
      clock?: () => Date;
    }
  ) {
    d.receipts.registerAuthorization(operationId, async (context, [journeyId]) => {
      await this.authorize(context, journeyId);
    });
  }

  private async authorize(context: TokenData, journeyId: string): Promise<string> {
    const actorId = await this.d.operations.management(context);
    await this.d.authorizeJourney(context, journeyId);
    return actorId;
  }

  read(context: TokenData, journeyId: string) {
    return this.d.unitOfWork.read(async () => {
      const result = await this.d.fulfillment.calculate(context, journeyId);
      if (context.role === 'administrator' || context.role === 'master') {
        const version = this.d.history.version(context.masterId, result.journeyId);
        const previous = this.d.history.list(context.masterId, result.journeyId).at(-1);
        const data = {
          ...result,
          scope: 'journey',
          id: result.journeyId,
          version,
          conclusionState: previous?.state ?? 'not_recorded',
        };
        return { data, meta: { version } };
      }
      const data =
        context.role === 'student'
          ? { ...result, scope: 'own_journey' }
          : {
              scope: 'authorized_obligations',
              journeyId: result.journeyId,
              periods: result.periods,
            };
      const hash = createHmac('sha256', this.projectionSecret)
        .update(JSON.stringify([context.masterId, context.role, context.email, data]))
        .digest('hex');
      return { data, meta: { projectionTag: 'scope-' + hash } };
    });
  }

  list(context: TokenData, rawId: string, query: Query) {
    return this.d.unitOfWork.read(async () => {
      const actorId = await this.authorize(context, rawId);
      const id = rawId.toLowerCase();
      return this.d.operations.page(this.d.history.list(context.masterId, id), query, [
        context.masterId,
        context.role,
        actorId,
        'conclusions',
        id,
      ]);
    });
  }

  confirm(
    context: TokenData,
    rawId: string,
    input: unknown,
    key: unknown,
    match: unknown
  ) {
    return this.d.unitOfWork.write(async () => {
      const actorId = await this.authorize(context, rawId);
      if (!academicId(rawId) || !isAcademicCommandKey(key)) return academicBadRequest();
      const body = recordWithFields(input, ['state', 'reason']);
      if (
        !body ||
        (body.state !== 'valid' && body.state !== 'invalid') ||
        typeof body.reason !== 'string' ||
        !body.reason.trim() ||
        [...body.reason].length > 500
      )
        return academicBadRequest();
      const { state } = body;
      const reason = body.reason.trim();
      const journeyId = rawId.toLowerCase();
      const schoolId = context.masterId;
      const receipt = await this.d.receipts.execute(context, {
        operationId,
        address: { method: 'POST', path: academicConclusionsPath(journeyId), key },
        payload: { state, reason },
        preconditions: typeof match === 'string' ? match : null,
        authorize: async active => {
          await this.authorize(active, journeyId);
        },
        apply: async () => {
          checkVersion(match, this.d.history.version(schoolId, journeyId));
          const result = await this.d.fulfillment.calculate(context, journeyId);
          if (
            result.status === 'pending' ||
            (result.status === 'fulfilled') !== (state === 'valid')
          )
            return academicInvalid(
              'FULFILLMENT_STATE_MISMATCH',
              'Confira a apuração antes de confirmar a conclusão.'
            );
          const data = this.append(schoolId, { journeyId, state, actorId, reason });
          return {
            resourceIds: [journeyId, data.id],
            result: data,
            aggregateVersion: this.d.history.advance(schoolId, journeyId),
          };
        },
      });
      if (receipt.aggregateVersion === undefined)
        throw new Error('Missing fulfillment version');
      return {
        data: receipt.result,
        meta: { version: receipt.aggregateVersion },
        receiptId: receipt.receiptId,
      };
    });
  }

  /** Capture the previous criteria before a correction and reconcile inside its candidate. */
  async compareForRevision(context: TokenData, journeyId: string) {
    const schoolId = context.masterId;
    const previous = this.d.history.list(schoolId, journeyId).at(-1);
    if (!previous || previous.state === 'pending_verification') return;
    const before = await this.d.fulfillment.calculate(context, journeyId);
    return async (actorId: string, reason: string) => {
      const after = await this.d.fulfillment.calculate(context, journeyId);
      if (JSON.stringify(before.periods) !== JSON.stringify(after.periods))
        this.append(schoolId, {
          journeyId,
          state: 'pending_verification',
          actorId,
          reason,
        });
    };
  }

  private append(
    schoolId: string,
    event: Pick<AcademicConclusion, 'journeyId' | 'state' | 'reason' | 'actorId'>
  ): AcademicConclusion {
    const previous = this.d.history.list(schoolId, event.journeyId).at(-1);
    const row: AcademicConclusion = {
      ...event,
      id: randomUUID(),
      version: (previous?.version ?? 0) + 1,
      recordedAt: (this.d.clock?.() ?? new Date()).toISOString(),
      ...(previous ? { previousConclusionId: previous.id } : {}),
    };
    this.d.history.append(schoolId, row);
    return row;
  }
}
