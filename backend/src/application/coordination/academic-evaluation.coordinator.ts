import { FunctionCalledEnum as Action } from '@/modules/@shared/enums/enums';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  isAcademicCommandKey,
  type AcademicOperationReceipts,
} from '@/modules/@shared/application/operation-receipts';
import type {
  AcademicRecordsService,
  LinkedEvaluationWrite,
} from '@/modules/evaluation-note-attendance-management/application/services/academic-records.service';
import { academicMaximum } from '@/modules/evaluation-note-attendance-management/application/services/academic-distribution.service';
import {
  academicBadRequest,
  academicId,
} from '@/modules/subject-curriculum-management/application/public';

type EvaluationScope = (
  context: TokenData,
  lessonId: string,
  maxScoreLexeme?: string
) => Promise<LinkedEvaluationWrite | undefined>;

type EvaluationEnvelope = Awaited<ReturnType<AcademicRecordsService['get']>>;
const api = '/api/v1/evaluations';

export class AcademicEvaluationCoordinator {
  constructor(
    private readonly records: Pick<
      AcademicRecordsService,
      'create' | 'get' | 'patch' | 'deactivate' | 'authorizeEvaluationWrite'
    >,
    private readonly receipts: AcademicOperationReceipts,
    private readonly scope: EvaluationScope,
    private readonly advanceOfferings: (context: TokenData, lessonId: string) => void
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
