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
import { ErrorKindEnum, RoleUsersEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  academicNotFound,
  integerInRange,
  recordWithFields,
  type AcademicGradingAttempt,
  type AcademicOfferingScheduleFacade,
  type AcademicRecoveryStructureFacade,
  type AcademicStructureOperations,
} from '@/modules/subject-curriculum-management/application/public';
import type {
  AcademicRecovery,
  AcademicRecoveryRecord,
} from '../../domain/entity/academic-recovery.entity';
import type { AcademicRecoveryGateway } from '../gateway/academic-recovery.gateway';
import type { AcademicPolicy, AcademicRecoveryQueryFacade } from '../public';
import {
  calculateRecovery,
  publishFinalWithinCeiling,
  type RecoveryContribution,
} from './academic-recovery-calculation';
import type { AcademicGradingQueryService } from './academic-routine.facade';

export const academicRecoveryPath = '/api/v1/academic/recoveries';
const operationId = 'recordAcademicRecovery';
const zero = AcademicDecimal.parse('0');

type Dependencies = {
  unitOfWork: UnitOfWork;
  advanceFulfillment?: AdvanceAcademicFulfillment;
  structure: AcademicRecoveryStructureFacade;
  offerings: Pick<
    AcademicOfferingScheduleFacade,
    'offeringIds' | 'offering' | 'advanceOfferings'
  >;
  grading: Pick<AcademicGradingQueryService, 'recoverySnapshot'>;
  policy(context: TokenData, id: string): Promise<AcademicPolicy>;
  history: AcademicRecoveryGateway;
  receipts: AcademicOperationReceipts;
  operations: Pick<AcademicStructureOperations, 'identity' | 'page'>;
  clock?: () => Date;
};

function decimal(value: string): AcademicDecimal {
  try {
    return AcademicDecimal.parse(value);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return academicInvalid('DECIMAL_RANGE', 'Pontuação fora do formato aceito.');
  }
}

function normalizeDecimal(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}

function readWrite(raw: unknown) {
  const body = recordWithFields(raw, [
    'attemptId',
    'attemptVersion',
    'maximum',
    'score',
    'evaluationVersions',
  ]);
  if (
    !body ||
    !academicId(body.attemptId) ||
    !integerInRange(body.attemptVersion, 1, Number.MAX_SAFE_INTEGER) ||
    typeof body.maximum !== 'string' ||
    typeof body.score !== 'string' ||
    !Array.isArray(body.evaluationVersions) ||
    !body.evaluationVersions.length
  )
    return academicBadRequest();

  const evaluationVersions = body.evaluationVersions
    .map(rawVersion => {
      const item = recordWithFields(rawVersion, ['resourceId', 'version']);
      if (
        !item ||
        !academicId(item.resourceId) ||
        !integerInRange(item.version, 1, Number.MAX_SAFE_INTEGER)
      )
        return academicBadRequest();
      return { resourceId: item.resourceId.toLowerCase(), version: item.version };
    })
    .sort((a, b) => a.resourceId.localeCompare(b.resourceId));
  if (
    new Set(evaluationVersions.map(row => row.resourceId)).size !==
    evaluationVersions.length
  )
    return academicBadRequest();

  return {
    attemptId: body.attemptId.toLowerCase(),
    attemptVersion: body.attemptVersion,
    maximum: body.maximum,
    score: body.score,
    evaluationVersions,
  };
}

function bestResult(
  ceiling: AcademicDecimal,
  contributions: readonly RecoveryContribution[],
  history: readonly AcademicRecoveryRecord[]
) {
  const base = contributions.reduce(
    (total, item) => total.add(item.points),
    zero.toRatio()
  );
  let final = publishFinalWithinCeiling(base, ceiling);
  if (!final) return null;
  const latest = history.at(-1);
  let score = latest?.score ?? null;
  for (const row of history) {
    const candidate = calculateRecovery(
      { ceiling, contributions },
      {
        mode: row.mode,
        maximum: AcademicDecimal.parse(row.maximum),
        score: AcademicDecimal.parse(row.score),
        targetEvaluationId: row.targetEvaluationId,
      }
    );
    if (candidate && candidate.final.compare(final) > 0) {
      final = candidate.final;
      score = row.score;
    }
  }
  return { final, score };
}

export class AcademicRecoveryService implements AcademicRecoveryQueryFacade {
  constructor(private readonly d: Dependencies) {
    d.receipts.registerAuthorization(operationId, async (context, [attemptId]) => {
      await this.authorize(context, attemptId);
    });
  }

  private authorize(context: TokenData, attemptId: string) {
    if (
      context.role !== RoleUsersEnum.MASTER &&
      context.role !== RoleUsersEnum.ADMINISTRATOR &&
      context.role !== RoleUsersEnum.TEACHER
    )
      throw new AppError(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não permitida.');
    return this.d.structure.getRecoveryAttempt(context, attemptId);
  }

  list(context: TokenData, rawAttemptId: string, query: Record<string, unknown>) {
    return this.d.unitOfWork.read(async () => {
      if (!academicId(rawAttemptId)) return academicBadRequest();
      const attempt = await this.authorize(context, rawAttemptId.toLowerCase());
      const rows = this.d.history
        .list(context.masterId, attempt.id)
        .map(({ actorId: _actorId, ...row }) => row);
      return this.d.operations.page(rows, query, [
        context.masterId,
        context.role,
        context.email,
        'recoveries',
        attempt.id,
      ]);
    });
  }

  record(context: TokenData, raw: unknown, key: unknown) {
    return this.d.unitOfWork.write(async () => {
      if (!isAcademicCommandKey(key)) return academicBadRequest();
      const body = readWrite(raw);
      const attempt = await this.authorize(context, body.attemptId);
      const maximum = decimal(body.maximum);
      const score = decimal(body.score);
      const receipt = await this.d.receipts.execute(context, {
        operationId,
        address: { key, method: 'POST', path: academicRecoveryPath },
        payload: {
          attemptId: attempt.id,
          maximum: normalizeDecimal(body.maximum),
          score: normalizeDecimal(body.score),
        },
        preconditions: {
          attemptVersion: body.attemptVersion,
          evaluationVersions: body.evaluationVersions,
        },
        authorize: async active => {
          await this.authorize(active, attempt.id);
        },
        apply: async () => {
          const offeringIds = this.d.offerings.offeringIds(context, attempt.lessonId);
          if (!offeringIds.includes(attempt.offeringId)) return academicNotFound();
          const offering = this.d.offerings.offering(context, attempt.offeringId);
          if (offering.state !== 'open')
            return academicConflict(
              'OFFERING_CONCLUDED',
              'A realização concluída permanece preservada.'
            );

          const snapshot = await this.d.grading.recoverySnapshot(context, attempt);
          const versions = new Map(
            body.evaluationVersions.map(row => [row.resourceId, row.version])
          );
          if (
            body.attemptVersion !== attempt.version ||
            versions.size !== snapshot.versions.length ||
            snapshot.versions.some(row => versions.get(row.resourceId) !== row.version)
          )
            return academicConflict(
              'VERSION_CONFLICT',
              'Versão desatualizada. Consulte novamente.'
            );

          if (maximum.compare(zero) <= 0 || score.compare(maximum) > 0)
            return academicInvalid(
              'DECIMAL_RANGE',
              'A nota deve estar entre zero e o máximo positivo.'
            );
          const mode = (await this.d.policy(context, offering.policyId)).recoveryMode;
          if (mode === 'none')
            return academicInvalid(
              'RECOVERY_NOT_ALLOWED',
              'A política histórica não prevê recuperação.'
            );
          const subject = offering.subjects.find(
            row => row.subjectId === attempt.subjectId
          );
          if (!subject) return academicNotFound();
          const ceiling = AcademicDecimal.parse(subject.gradeCeiling);
          const contributions = snapshot.contributions;
          if (!contributions)
            return academicInvalid(
              'RECOVERY_INCOMPLETE',
              'Complete as notas exigíveis antes da recuperação.'
            );
          const history = this.d.history.list(context.masterId, attempt.id);
          const before = bestResult(ceiling, contributions, history);
          const candidate = calculateRecovery(
            { ceiling, contributions },
            { mode, maximum, score }
          );
          if (
            !candidate ||
            !before ||
            candidate.final.compare(ceiling) > 0
          )
            return academicInvalid(
              'RECOVERY_INCOMPLETE',
              'Confira a distribuição e as notas regulares.'
            );

          const applied = candidate.final.compare(before.final) > 0;
          const data: AcademicRecovery = {
            id: randomUUID(),
            version: 1,
            attemptId: attempt.id,
            mode,
            maximum: maximum.toString(),
            score: score.toString(),
            ...(candidate.targetEvaluationId
              ? { targetEvaluationId: candidate.targetEvaluationId }
              : {}),
            convertedScore: candidate.convertedScore.toString(),
            beforeFinal: before.final.toString(),
            currentFinal: (applied ? candidate.final : before.final).toString(),
            applied,
            createdAt: (this.d.clock?.() ?? new Date()).toISOString(),
          };
          const actorId = await this.d.operations.identity(context);
          const aggregateVersion = await this.d.structure.advanceAcademicAttemptVersion(
            context,
            attempt.id,
            body.attemptVersion
          );
          this.d.history.append(context.masterId, { ...data, actorId });
          this.d.advanceFulfillment?.(context.masterId, { attemptId: data.attemptId });
          this.d.offerings.advanceOfferings(context, [offering.id]);
          return { resourceIds: [attempt.id, data.id], result: data, aggregateVersion };
        },
      });
      if (receipt.aggregateVersion === undefined)
        throw new Error('Missing attempt version');
      return {
        data: receipt.result as unknown as AcademicRecovery,
        meta: { version: receipt.aggregateVersion },
        receiptId: receipt.receiptId,
      };
    });
  }

  async current(context: TokenData, attempt: AcademicGradingAttempt, ceiling: string, frozenScores?: Readonly<Record<string, string>>) {
    const history = this.d.history.list(context.masterId, attempt.id);
    if (!history.length) return null;
    const { contributions } = await this.d.grading.recoverySnapshot(context, attempt, frozenScores);
    if (!contributions) return null;
    const maximum = AcademicDecimal.parse(ceiling);
    const result = bestResult(maximum, contributions, history);
    if (!result) return null;
    const { final, score } = result;
    return {
      currentFinal: final.toString(),
      recoveryScore: score,
      gradePercent: final
        .toRatio()
        .divide(maximum.toRatio())
        .multiply(AcademicRatio.fromFraction(100n, 1n))
        .publish()
        .toString(),
    };
  }
}
