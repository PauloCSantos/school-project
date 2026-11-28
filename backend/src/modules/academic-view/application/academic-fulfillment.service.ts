import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicRecognitionQueryFacade } from '@/modules/evaluation-note-attendance-management/application/public';
import type { AcademicFulfillmentStructureFacade } from '@/modules/subject-curriculum-management/application/public';
import type { AcademicResultsQueryService } from './academic-results-query.service';

export type FulfillmentStatus = 'pending' | 'fulfilled' | 'unfulfilled';
type ResultStatus = Awaited<
  ReturnType<AcademicResultsQueryService['attemptResult']>
>['status'];
type Obligation = Readonly<{ obligationId: string; status: FulfillmentStatus }>;

function obligationStatus(results: readonly ResultStatus[]): FulfillmentStatus {
  if (results.includes('approved')) return 'fulfilled';
  if (results.length === 0 || results.includes('pending')) return 'pending';
  return 'unfulfilled';
}

function aggregate(items: readonly { status: FulfillmentStatus }[]): FulfillmentStatus {
  if (items.length === 0 || items.some(item => item.status === 'pending'))
    return 'pending';
  return items.some(item => item.status === 'unfulfilled') ? 'unfulfilled' : 'fulfilled';
}

/** The caller owns the read snapshot or write candidate used by every producer. */
export class AcademicFulfillmentService {
  constructor(
    private readonly structure: AcademicFulfillmentStructureFacade,
    private readonly results: Pick<
      AcademicResultsQueryService,
      'attemptResult' | 'recognitionResult'
    >,
    private readonly recognition: AcademicRecognitionQueryFacade
  ) {}

  async calculate(context: TokenData, journeyId: string) {
    const journey = await this.structure.fulfillmentJourney(context, journeyId);
    const recognition =
      context.role === 'teacher'
        ? []
        : await this.recognition.listFullRecognitionResults(context, journey.id);
    const results = await Promise.all([
      ...journey.attempts.map(attempt =>
        this.results.attemptResult(context, journey.id, attempt)
      ),
      ...recognition.map(row => this.results.recognitionResult(context, journey.id, row)),
    ]);
    const byObligation = new Map<string, ResultStatus[]>();
    for (const { obligationId, status } of results) {
      const existing = byObligation.get(obligationId) ?? [];
      existing.push(status);
      byObligation.set(obligationId, existing);
    }

    const byPeriod = new Map<number, Obligation[]>();
    for (const { id, ordinal } of journey.obligations) {
      const obligations = byPeriod.get(ordinal) ?? [];
      obligations.push({
        obligationId: id,
        status: obligationStatus(byObligation.get(id) ?? []),
      });
      byPeriod.set(ordinal, obligations);
    }
    const periods = [...byPeriod.entries()]
      .sort(([left], [right]) => left - right)
      .map(([ordinal, obligations]) => ({
        ordinal,
        status: aggregate(obligations),
        obligationCount: obligations.length,
        fulfilledCount: obligations.filter(row => row.status === 'fulfilled').length,
        obligations: obligations.sort((left, right) =>
          left.obligationId.localeCompare(right.obligationId)
        ),
      }));
    return { journeyId: journey.id, status: aggregate(periods), periods };
  }
}
