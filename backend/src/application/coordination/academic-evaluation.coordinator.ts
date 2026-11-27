import { FunctionCalledEnum as Action } from '@/modules/@shared/enums/enums';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  isAcademicCommandKey,
  type AcademicOperationReceipts,
} from '@/modules/@shared/application/operation-receipts';
import {
  academicMaximum,
  type AcademicEvaluationRecordsFacade,
  type LinkedEvaluationWrite,
} from '@/modules/evaluation-note-attendance-management/application/public';
import type { OfferingLessonFacade } from '@/modules/schedule-lesson-management/application/public';
import {
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  type AcademicOfferingScheduleFacade,
} from '@/modules/subject-curriculum-management/application/public';

type EvaluationEnvelope = Awaited<ReturnType<AcademicEvaluationRecordsFacade['get']>>;
type Coverage = Pick<LinkedEvaluationWrite, 'attempts' | 'coveredEvaluationIds'>;
const api = '/api/v1/evaluations';

export class AcademicEvaluationCoordinator {
  constructor(
    private readonly records: AcademicEvaluationRecordsFacade,
    private readonly receipts: AcademicOperationReceipts,
    private readonly lessons: Pick<OfferingLessonFacade, 'getOfferingLesson'>,
    private readonly offerings: Pick<
      AcademicOfferingScheduleFacade,
      'offeringIds' | 'offering' | 'advanceOfferings'
    >,
    private readonly gradingCoverage: (context: TokenData, lessonId: string) => Coverage,
    private readonly clock: () => Date = () => new Date()
  ) {
    for (const operation of [
      'createEvaluation',
      'updateEvaluation',
      'deactivateEvaluation',
    ])
      receipts.registerAuthorization(operation, async (context, [evaluationId]) => {
        await this.records.get('evaluation', context, evaluationId);
      });
  }

  async create(context: TokenData, raw: unknown, key: unknown, lexeme?: string) {
    const input = raw as Record<string, unknown> | null;
    const lesson = input?.lessonId;
    const linked = academicId(lesson)
      ? await this.scope(context, lesson, lexeme)
      : undefined;
    if (!linked) return this.records.create('evaluation', context, raw, key);
    if (
      !isAcademicCommandKey(key) ||
      !academicId(lesson) ||
      !academicId(input?.teacherId)
    )
      return academicBadRequest();
    const teacher = input.teacherId;
    const receipt = await this.receipts.execute(context, {
      address: { key, method: 'POST', path: api },
      operationId: 'createEvaluation',
      payload: this.payload(input, lexeme),
      preconditions: null,
      authorize: requester =>
        this.records.authorizeEvaluationWrite(requester, Action.CREATE, {
          lesson,
          teacher,
        }),
      apply: async () => {
        if (typeof input.maxScore === 'number') academicMaximum(lexeme);
        const { data } = await this.records.create(
          'evaluation',
          context,
          raw,
          key,
          linked
        );
        this.advanceOfferings(context, lesson);
        return { resourceIds: [data.id, lesson], result: data };
      },
    });
    return this.envelope(receipt);
  }

  async patch(
    context: TokenData,
    id: string,
    raw: unknown,
    key: unknown,
    match: unknown,
    lexeme?: string
  ) {
    const current = await this.records.get('evaluation', context, id);
    const lesson = current.data.lessonId!;
    const linked = await this.scope(context, lesson, lexeme);
    if (!linked) return this.records.patch('evaluation', context, id, raw, match);
    if (
      !isAcademicCommandKey(key) ||
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw)
    )
      return academicBadRequest();
    const receipt = await this.receipts.execute(context, {
      address: { key, method: 'PATCH', path: api + '/' + current.data.id },
      operationId: 'updateEvaluation',
      payload: this.payload(raw as Record<string, unknown>, lexeme),
      preconditions: typeof match === 'string' ? match : null,
      authorize: requester =>
        this.records.authorizeEvaluationWrite(requester, Action.UPDATE, {
          id: current.data.id,
        }),
      apply: async () => {
        if (typeof (raw as Record<string, unknown>).maxScore === 'number')
          academicMaximum(lexeme);
        const { data } = await this.records.patch(
          'evaluation',
          context,
          id,
          raw,
          match,
          linked
        );
        if (data.version !== current.data.version) this.advanceOfferings(context, lesson);
        return { resourceIds: [data.id, lesson], result: data };
      },
    });
    return this.envelope(receipt);
  }

  async deactivate(context: TokenData, id: string, key: unknown, match: unknown) {
    const current = await this.records.get('evaluation', context, id);
    const lesson = current.data.lessonId!;
    const linked = await this.scope(context, lesson);
    if (!linked) {
      await this.records.deactivate('evaluation', context, id, match);
      return undefined;
    }
    if (!isAcademicCommandKey(key)) return academicBadRequest();
    return (
      await this.receipts.execute(context, {
        address: { key, method: 'DELETE', path: api + '/' + current.data.id },
        operationId: 'deactivateEvaluation',
        payload: null,
        preconditions: typeof match === 'string' ? match : null,
        authorize: requester =>
          this.records.authorizeEvaluationWrite(requester, Action.DELETE, {
            id: current.data.id,
          }),
        apply: async () => {
          await this.records.deactivate('evaluation', context, id, match, linked);
          const { data } = await this.records.get('evaluation', context, id);
          if (data.version !== current.data.version)
            this.advanceOfferings(context, lesson);
          return { resourceIds: [data.id, lesson], result: data };
        },
      })
    ).receiptId;
  }

  private async scope(
    context: TokenData,
    lessonId: string,
    maxScoreLexeme?: string
  ): Promise<LinkedEvaluationWrite | undefined> {
    if (!academicId(lessonId)) return undefined;
    const ids = this.offerings.offeringIds(context, lessonId.toLowerCase());
    if (!ids.length) return undefined;
    const lesson = await this.lessons.getOfferingLesson(context, lessonId.toLowerCase());
    const offerings = ids.map(id => this.offerings.offering(context, id));
    const scales = offerings.map(offering =>
      offering.subjects.find(subject => subject.subjectId === lesson.subjectId)?.gradeCeiling
    );
    const [ceiling] = scales;
    if (ceiling === undefined)
      return academicInvalid(
        'ACADEMIC_SCALE_MAPPING_REQUIRED', 'As realizações precisam de escalas compatíveis.'
      );
    const maximum = academicMaximum(ceiling);
    if (scales.some(scale => scale === undefined || academicMaximum(scale).compare(maximum) !== 0))
      return academicInvalid(
        'ACADEMIC_SCALE_MAPPING_REQUIRED', 'As realizações precisam de escalas compatíveis.'
      );
    return {
      maxScoreLexeme,
      ceiling,
      periods: offerings,
      ...this.gradingCoverage(context, lesson.id),
      now: this.clock().toISOString(),
      requireOpen: () => {
        if (offerings.some(offer => offer.state !== 'open'))
          academicConflict('OFFERING_CONCLUDED', 'A realização concluída permanece preservada.');
      },
    };
  }

  private advanceOfferings(context: TokenData, lessonId: string) {
    this.offerings.advanceOfferings(context, this.offerings.offeringIds(context, lessonId));
  }

  private payload(raw: Record<string, unknown>, maxScoreLexeme?: string) {
    const value = { ...raw };
    if (typeof value.maxScore === 'number') {
      value.maxScore =
        maxScoreLexeme?.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') ?? null;
    }
    return value as Parameters<AcademicOperationReceipts['execute']>[1]['payload'];
  }

  private envelope(receipt: Awaited<ReturnType<AcademicOperationReceipts['execute']>>) {
    const data = receipt.result as EvaluationEnvelope['data'];
    return { data, meta: { version: data.version }, receiptId: receipt.receiptId };
  }
}
