import type { AdvanceAcademicFulfillment } from '@/modules/subject-curriculum-management/application/public';
import { randomUUID } from 'crypto';
import {
  isAcademicCommandKey,
  type AcademicOperationReceipts,
} from '@/modules/@shared/application/operation-receipts';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import {
  AcademicDecimal,
  AcademicRatio,
} from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  academicNotFound,
  checkVersion,
  integerInRange,
  recordWithFields,
  type AcademicOfferingScheduleFacade,
  type AcademicRecoveryAttempt,
  type AcademicRecoveryStructureFacade,
  type AcademicStructureOperations,
} from '@/modules/subject-curriculum-management/application/public';
import type {
  CoveredEntryEvaluation,
  PartialEntryScore,
} from '../../domain/entity/partial-entry-score.entity';
import type { AcademicRecognitionGateway } from '../gateway/academic-recognition.gateway';
import type {
  AcademicGradingFactsGateway,
  GradingEvaluation,
} from '../gateway/academic-results.gateway';
import {
  normalizeAcademicDecimal,
  readAcademicDecimal,
  readAcademicReason,
  readAcademicSource,
} from './academic-recognition.service';

const operationId = 'confirmPartialEntryScore';
const entryScorePath = (attemptId: string) =>
  '/api/v1/academic/attempts/' + attemptId + '/entry-score';
const zero = AcademicDecimal.parse('0');

type Dependencies = {
  unitOfWork: UnitOfWork;
  advanceFulfillment?: AdvanceAcademicFulfillment;
  structure: AcademicRecoveryStructureFacade;
  offerings: Pick<
    AcademicOfferingScheduleFacade,
    'offering' | 'offeringIds' | 'advanceOfferings'
  >;
  facts: AcademicGradingFactsGateway;
  history: Pick<
    AcademicRecognitionGateway,
    'appendEntryScore' | 'currentEntryScore' | 'entryScoreHistory'
  >;
  receipts: AcademicOperationReceipts;
  operations: Pick<AcademicStructureOperations, 'management' | 'page'>;
  clock?: () => Date;
};

function sortedIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.length) return academicBadRequest();
  const ids = raw.map((value: unknown) =>
    academicId(value) ? value.toLowerCase() : academicBadRequest()
  );
  if (new Set(ids).size !== ids.length) return academicBadRequest();
  return ids.sort();
}

function readWrite(raw: unknown) {
  const body = recordWithFields(raw, [
    'source',
    'score',
    'maximum',
    'coveredEvaluationIds',
    'evaluationVersions',
    'reason',
  ]);
  if (!body || !Array.isArray(body.evaluationVersions) || !body.evaluationVersions.length)
    return academicBadRequest();

  const evaluationVersions = body.evaluationVersions.map((value: unknown) => {
    const item = recordWithFields(value, ['resourceId', 'version']);
    if (
      !item ||
      !academicId(item.resourceId) ||
      !integerInRange(item.version, 1, Number.MAX_SAFE_INTEGER)
    )
      return academicBadRequest();
    return { resourceId: item.resourceId.toLowerCase(), version: item.version };
  });
  if (
    new Set(evaluationVersions.map(row => row.resourceId)).size !==
    evaluationVersions.length
  )
    return academicBadRequest();
  evaluationVersions.sort((a, b) => a.resourceId.localeCompare(b.resourceId));
  return {
    source: readAcademicSource(body.source),
    score: readAcademicDecimal(body.score),
    maximum: readAcademicDecimal(body.maximum),
    coveredEvaluationIds: sortedIds(body.coveredEvaluationIds),
    evaluationVersions,
    reason: readAcademicReason(body.reason),
  };
}

function projectEntryScore({ coveredEvaluations: _coverage, ...row }: PartialEntryScore) {
  return { ...row, coveredEvaluationIds: [...row.coveredEvaluationIds] };
}

function snapshotCoverage(
  attempt: AcademicRecoveryAttempt,
  body: ReturnType<typeof readWrite>,
  evaluations: readonly GradingEvaluation[],
  previous?: PartialEntryScore
): CoveredEntryEvaluation[] {
  const expected = new Set(attempt.coveredEvaluationIds);
  const ids = body.coveredEvaluationIds;
  if (
    expected.size !== ids.length ||
    ids.some(id => !expected.has(id) || attempt.localEvaluationIds.includes(id))
  )
    return academicInvalid(
      'INVALID_EVALUATION_COVERAGE',
      'Informe todas as avaliações anteriores da tentativa.'
    );

  const current = new Map(evaluations.map(row => [row.id, row]));
  const versions = new Map(
    body.evaluationVersions.map(row => [row.resourceId, row.version])
  );
  if (
    versions.size !== expected.size ||
    ids.some(id => !versions.has(id) || versions.get(id) !== current.get(id)?.version)
  )
    return academicConflict(
      'VERSION_CONFLICT',
      'Versão desatualizada. Consulte novamente.'
    );

  const historical = new Map(
    previous?.coveredEvaluations.map(row => [row.evaluationId, row])
  );
  return ids.map(id => {
    const row = current.get(id);
    if (
      row?.applicationStatus !== 'applied' ||
      row.assessedOn >= attempt.participationFrom
    )
      return academicInvalid(
        'INVALID_EVALUATION_COVERAGE',
        'A equivalência abrange apenas avaliações aplicadas antes da participação.'
      );
    const retained = historical.get(id);
    if (retained) return retained;
    if (!row.exactMaximum || AcademicDecimal.parse(row.exactMaximum).compare(zero) <= 0)
      return academicInvalid('DECIMAL_RANGE', 'A avaliação exige um máximo positivo.');
    return { evaluationId: id, version: row.version, maximum: row.exactMaximum };
  });
}

export class AcademicEntryScoreService {
  constructor(private readonly d: Dependencies) {
    d.receipts.registerAuthorization(operationId, async (context, [attemptId]) => {
      await this.authorize(context, attemptId);
    });
  }

  private async authorize(context: TokenData, attemptId: string) {
    const actorId = await this.d.operations.management(context);
    const attempt = await this.d.structure.getRecoveryAttempt(context, attemptId);
    return { actorId, attempt };
  }

  list(context: TokenData, rawAttemptId: string, query: Record<string, unknown>) {
    return this.d.unitOfWork.read(async () => {
      if (!academicId(rawAttemptId)) return academicBadRequest();
      const { actorId, attempt } = await this.authorize(
        context,
        rawAttemptId.toLowerCase()
      );
      const rows = this.d.history
        .entryScoreHistory(context.masterId, attempt.id)
        .map(projectEntryScore);
      return this.d.operations.page(rows, query, [
        actorId,
        context.masterId,
        context.role,
        'entry-score-history',
        attempt.id,
      ]);
    });
  }

  confirm(
    context: TokenData,
    rawAttemptId: string,
    raw: unknown,
    key: unknown,
    match: unknown
  ) {
    return this.d.unitOfWork.write(async () => {
      if (!academicId(rawAttemptId) || !isAcademicCommandKey(key))
        return academicBadRequest();

      const attemptId = rawAttemptId.toLowerCase();
      const { actorId, attempt } = await this.authorize(context, attemptId);
      const body = readWrite(raw);
      const receipt = await this.d.receipts.execute(context, {
        operationId,
        address: { key, method: 'PUT', path: entryScorePath(attemptId) },
        payload: {
          ...body,
          score: normalizeAcademicDecimal(body.score.toString()),
          maximum: normalizeAcademicDecimal(body.maximum.toString()),
        },
        preconditions: typeof match === 'string' ? match : null,
        authorize: async active => {
          await this.authorize(active, attemptId);
        },
        apply: async () => {
          checkVersion(match, attempt.version);
          if (
            !this.d.offerings
              .offeringIds(context, attempt.lessonId)
              .includes(attempt.offeringId)
          )
            return academicNotFound();
          const offering = this.d.offerings.offering(context, attempt.offeringId);
          if (offering.state !== 'open')
            return academicConflict(
              'OFFERING_CONCLUDED',
              'A realização concluída permanece preservada.'
            );

          if (body.maximum.compare(zero) <= 0 || body.score.compare(body.maximum) > 0)
            return academicInvalid(
              'DECIMAL_RANGE',
              'A nota deve estar entre zero e o máximo positivo.'
            );

          const { evaluations } = await this.d.facts.readGradingFacts(
            context.masterId,
            attempt.lessonId,
            attempt.studentId
          );
          const previous = this.d.history.currentEntryScore(context.masterId, attemptId);
          const coveredEvaluations = snapshotCoverage(
            attempt,
            body,
            evaluations,
            previous
          );
          const coveredMaximum = coveredEvaluations.reduce(
            (sum, row) => sum.add(AcademicDecimal.parse(row.maximum).toRatio()),
            AcademicRatio.fromFraction(0n, 1n)
          );
          const recognized = body.score
            .toRatio()
            .divide(body.maximum.toRatio())
            .multiply(coveredMaximum)
            .publish();
          const data: PartialEntryScore = {
            id: randomUUID(),
            version: (previous?.version ?? 0) + 1,
            attemptId,
            source: body.source,
            score: body.score.toString(),
            maximum: body.maximum.toString(),
            coveredEvaluationIds: body.coveredEvaluationIds,
            coveredEvaluations,
            recognizedPoints: recognized.toString(),
            reason: body.reason,
            actorId,
            recordedAt: (this.d.clock?.() ?? new Date()).toISOString(),
          };
          const aggregateVersion = await this.d.structure.advanceAcademicAttemptVersion(
            context,
            attemptId,
            attempt.version
          );
          this.d.history.appendEntryScore(context.masterId, data);
          this.d.advanceFulfillment?.(context.masterId, { attemptId: data.attemptId });
          this.d.offerings.advanceOfferings(context, [offering.id]);
          return {
            resourceIds: [attemptId, data.id],
            result: projectEntryScore(data),
            aggregateVersion,
          };
        },
      });
      if (receipt.aggregateVersion === undefined)
        throw new Error('Missing attempt version');
      return {
        data: receipt.result as unknown as ReturnType<typeof projectEntryScore>,
        meta: { version: receipt.aggregateVersion },
        receiptId: receipt.receiptId,
      };
    });
  }
}
