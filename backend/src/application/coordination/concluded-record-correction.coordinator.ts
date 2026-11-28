import { randomUUID } from 'crypto';
import {
  isAcademicCommandKey,
  type AcademicOperationReceipts,
} from '@/modules/@shared/application/operation-receipts';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type {
  ClosedOfferingSnapshot,
  ClosedOfferingResultsGateway,
} from '@/modules/evaluation-note-attendance-management/application/public';
import type {
  ConcludedCorrection,
  ConcludedCorrectionsGateway,
} from '@/modules/evaluation-note-attendance-management/application/gateway/concluded-corrections.gateway';
import {
  correctionInput,
  reversalInput,
  reversedTarget,
  type ConcludedCorrectionsService,
} from '@/modules/evaluation-note-attendance-management/application/services/concluded-corrections.service';
import {
  academicBadRequest,
  academicConflict,
  academicNotFound,
  checkVersion,
  type AcademicOfferingScheduleFacade,
  type AcademicStructureOperations,
  type AdvanceAcademicFulfillment,
} from '@/modules/subject-curriculum-management/application/public';
import type { AcademicOfferingsService } from '@/modules/subject-curriculum-management/application/services/academic-offerings.service';

const correction = 'correctConcludedAcademicRecord';
const reversal = 'reverseConcludedAcademicCorrection';
type Command =
  | { kind: 'correction'; input: ReturnType<typeof correctionInput> }
  | { kind: 'reversal'; input: ReturnType<typeof reversalInput> };

type Dependencies = {
  unitOfWork: UnitOfWork;
  operations: AcademicStructureOperations;
  receipts: AcademicOperationReceipts;
  offerings: Pick<AcademicOfferingsService, 'get'>;
  versions: Pick<
    AcademicOfferingScheduleFacade,
    'advanceOfferings' | 'offering' | 'offeringIds'
  >;
  corrections: ConcludedCorrectionsService;
  history: ConcludedCorrectionsGateway;
  snapshots: ClosedOfferingResultsGateway;
  recalculate(
    context: TokenData,
    snapshot: ClosedOfferingSnapshot,
    change: Pick<ConcludedCorrection, 'targetKind' | 'targetId' | 'after'>,
    evaluationId?: string
  ): Promise<ClosedOfferingSnapshot>;
  relatedAttendanceJourneys(
    context: TokenData,
    snapshot: ClosedOfferingSnapshot
  ): string[];
  compareFulfillment(
    context: TokenData,
    journeyId: string
  ): Promise<((actorId: string, reason: string) => Promise<void>) | undefined>;
  advanceFulfillment: AdvanceAcademicFulfillment;
  clock?: () => Date;
};

export class ConcludedRecordCorrectionCoordinator {
  constructor(private readonly d: Dependencies) {
    for (const operation of [correction, reversal]) {
      d.operations.register(operation, async (context, [offeringId]) => {
        await d.offerings.get(context, offeringId);
      });
    }
  }

  list(context: TokenData, id: string, query: Record<string, unknown>) {
    return this.d.unitOfWork.read(async () => {
      const person = await this.d.operations.management(context);
      const offering = await this.d.offerings.get(context, id);
      return this.d.operations.page(
        this.d.history.list(context.masterId, offering.id),
        query,
        [person, context.masterId, context.role, 'concluded-corrections', offering.id]
      );
    });
  }

  write(
    context: TokenData,
    id: string,
    mode: Command['kind'],
    raw: unknown,
    match: unknown,
    key: unknown
  ) {
    return this.d.unitOfWork.write(async () => {
      const actorId = await this.d.operations.management(context);
      const offering = await this.d.offerings.get(context, id);
      if (!isAcademicCommandKey(key)) return academicBadRequest();
      const command: Command =
        mode === 'correction'
          ? { kind: mode, input: correctionInput(raw) }
          : { kind: mode, input: reversalInput(raw) };
      const reason = command.input.reason;
      const school = context.masterId;
      const receipt = await this.d.receipts.execute(context, {
        operationId: mode === 'correction' ? correction : reversal,
        address: {
          key,
          method: 'POST',
          path:
            '/api/v1/academic/offerings/' +
            offering.id +
            (mode === 'correction' ? '/corrections' : '/reversals'),
        },
        payload: command.input,
        preconditions: typeof match === 'string' ? match : null,
        authorize: async active => {
          await this.d.operations.management(active);
          await this.d.offerings.get(active, offering.id);
        },
        apply: async () => {
          checkVersion(match, offering.version);
          if (offering.state !== 'concluded')
            return academicConflict(
              'OFFERING_NOT_CONCLUDED',
              'Selecione uma realização concluída.'
            );

          const history = this.d.history.list(school, offering.id);
          const prior =
            command.kind === 'reversal'
              ? history.find(
                  event => event.id === command.input.historicalCorrectionId
                ) ?? academicNotFound()
              : undefined;
          const target =
            command.kind === 'correction'
              ? command.input.target
              : reversedTarget(prior!, command.input);
          const prepared = await this.d.corrections.prepare(
            context,
            offering.id,
            target,
            reason
          );
          const journeys = [
            ...new Set(
              prepared.snapshots.flatMap(row => [
                row.result.journeyId,
                ...(target.kind === 'attendance'
                  ? this.d.relatedAttendanceJourneys(context, row)
                  : []),
              ])
            ),
          ];
          const comparisons = await Promise.all(
            journeys.map(journeyId => this.d.compareFulfillment(context, journeyId))
          );

          const updated = await prepared.apply();
          for (const snapshot of prepared.snapshots) {
            const result = await this.d.recalculate(
              context,
              snapshot,
              updated,
              prepared.evaluationId
            );
            this.d.snapshots.save(school, offering.id, result);
          }
          for (const compare of comparisons) await compare?.(actorId, reason);
          if (updated.newVersion === updated.previousVersion) {
            this.d.advanceFulfillment(
              school,
              ...journeys.map(journeyId => ({ journeyId }))
            );
          }

          const event: ConcludedCorrection = {
            ...updated,
            id: randomUUID(),
            version: 1,
            offeringId: offering.id,
            reason,
            actorId,
            recordedAt: (this.d.clock?.() ?? new Date()).toISOString(),
            ...(prior ? { reversesId: prior.id } : {}),
          };
          this.d.history.append(school, event);
          const related = new Set([offering.id]);
          if (updated.newVersion !== updated.previousVersion) {
            for (const snapshot of prepared.snapshots) {
              for (const id of this.d.versions.offeringIds(context, snapshot.lessonId)) {
                if (this.d.versions.offering(context, id).state === 'open')
                  related.add(id);
              }
            }
          }
          this.d.versions.advanceOfferings(context, [...related]);
          return {
            resourceIds: [offering.id, event.id],
            result: event,
            aggregateVersion: offering.version + 1,
          };
        },
      });
      if (receipt.aggregateVersion === undefined)
        throw new Error('Missing offering version');
      return {
        data: receipt.result as ConcludedCorrection,
        meta: { version: receipt.aggregateVersion },
        receiptId: receipt.receiptId,
      };
    });
  }
}
