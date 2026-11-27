import type { AcademicGradingAttempt } from '@/modules/subject-curriculum-management/application/public';
import {
  AcademicGradeBatchService,
  parseGradeBatchItems,
} from '@/modules/evaluation-note-attendance-management/application/services/academic-grade-batch.service';
import type { OfferingLessonFacade } from '@/modules/schedule-lesson-management/application/public';
import { AcademicDecimal } from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import {
  isAcademicCommandKey,
  type AcademicOperationReceipts,
} from '@/modules/@shared/application/operation-receipts';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import { ErrorKindEnum, RoleUsersEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import type {
  AcademicIndividualGrade,
  AcademicIndividualGradeFacade,
} from '@/modules/evaluation-note-attendance-management/application/public';
import {
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  academicNotFound,
  checkVersion,
  recordWithFields,
  type AcademicOfferingScheduleFacade,
} from '@/modules/subject-curriculum-management/application/public';

const gradePath = '/api/v1/grades';
const operation = 'createGrade';
const correction = 'correctGrade';
const inactivation = 'inactivateGrade';
const batchOperation = 'writeAtomicGradeBatch';
const forbidden = (): never => {
  throw new AppError(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não permitida.');
};

type Attempts = {
  getGradingAttempt(context: TokenData, id: string): Promise<AcademicGradingAttempt>;
};
type GradeEnvelope = { data: AcademicIndividualGrade; meta: { version: number } };
type BatchEnvelope = {
  data: { evaluationId: string; grades: AcademicIndividualGrade[]; receiptId: string };
  meta: { version: number };
};
type BatchDependencies = {
  grades: AcademicGradeBatchService;
  lessons: Pick<OfferingLessonFacade, 'getOfferingLesson'>;
  evaluation(
    context: TokenData,
    id: string
  ): Promise<{ lessonId?: string; version: number }>;
  advanceEvaluation(context: TokenData, id: string): Promise<number>;
};

function positiveVersion(input: unknown): input is number {
  return typeof input === 'number' && Number.isSafeInteger(input) && input > 0;
}

function versionConflict(): never {
  return academicConflict(
    'VERSION_CONFLICT',
    'Versão desatualizada. Consulte novamente.'
  );
}

export class AcademicGradeCoordinator {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly attempts: Attempts,
    private readonly offerings: Pick<
      AcademicOfferingScheduleFacade,
      'offeringIds' | 'offering' | 'advanceOfferings'
    >,
    private readonly routine: AcademicIndividualGradeFacade,
    private readonly receipts: AcademicOperationReceipts,
    private readonly readGrade: (
      context: TokenData,
      gradeId: string
    ) => Promise<{ attemptId?: string; studentId?: string; version: number }>,
    private readonly batch: BatchDependencies
  ) {
    receipts.registerAuthorization(operation, async (context, [attemptId, studentId]) => {
      await this.authorize(context, attemptId, studentId);
    });
    for (const operationId of [correction, inactivation]) {
      receipts.registerAuthorization(
        operationId,
        async (context, [gradeId, attemptId]) => {
          const grade = await this.readGrade(context, gradeId);
          if (!grade.studentId || grade.attemptId !== attemptId)
            return academicNotFound();
          await this.authorize(context, attemptId, grade.studentId);
        }
      );
    }
    receipts.registerAuthorization(
      batchOperation,
      async (context, [evaluationId, ...attemptIds]) => {
        await this.authorizeBatch(context, evaluationId, attemptIds);
      }
    );
  }

  private async authorize(context: TokenData, attemptId: string, studentId: string) {
    if (
      context.role !== RoleUsersEnum.MASTER &&
      context.role !== RoleUsersEnum.ADMINISTRATOR &&
      context.role !== RoleUsersEnum.TEACHER
    )
      return forbidden();

    const attempt = await this.attempts.getGradingAttempt(context, attemptId);
    if (attempt.studentId !== studentId) return academicNotFound();
    if (attempt.state === 'ended' && context.role === RoleUsersEnum.TEACHER)
      return forbidden();

    return attempt;
  }

  private openOfferings(context: TokenData, attempt: AcademicGradingAttempt): string[] {
    const ids = this.offerings.offeringIds(context, attempt.lessonId);
    if (!ids.includes(attempt.offeringId)) return academicNotFound();
    if (ids.some(id => this.offerings.offering(context, id).state !== 'open')) {
      return academicConflict(
        'OFFERING_CONCLUDED',
        'A realização concluída permanece preservada.'
      );
    }
    return ids;
  }

  create(
    context: TokenData,
    raw: unknown,
    key: unknown,
    scoreLexeme?: string
  ): Promise<GradeEnvelope & { receiptId: string }> {
    return this.unitOfWork.write(async () => {
      const body = recordWithFields(raw, [
        'evaluationId',
        'studentId',
        'score',
        'attemptId',
      ]);
      if (
        !body ||
        !academicId(body.evaluationId) ||
        !academicId(body.studentId) ||
        !academicId(body.attemptId) ||
        typeof body.score !== 'number' ||
        !isAcademicCommandKey(key)
      )
        return academicBadRequest();

      const attemptId = body.attemptId.toLowerCase();
      const studentId = body.studentId.toLowerCase();
      const evaluationId = body.evaluationId.toLowerCase();
      const attempt = await this.authorize(context, attemptId, studentId);

      const exactScore = this.exactScore(scoreLexeme);

      const receipt = await this.receipts.execute(context, {
        address: { key, path: gradePath, method: 'POST' },
        operationId: operation,
        payload: {
          attemptId,
          studentId,
          evaluationId,
          score: this.fingerprintScore(exactScore),
        },
        preconditions: null,
        authorize: async active => {
          await this.authorize(active, attemptId, studentId);
        },
        apply: async () => {
          const ids = this.openOfferings(context, attempt);
          const grade = await this.routine.createIndividualGrade(context, {
            body: { evaluationId, studentId, score: body.score },
            attempt,
            scoreLexeme: exactScore,
          });
          this.offerings.advanceOfferings(context, ids);
          return {
            resourceIds: [attemptId, studentId, grade.data.id],
            result: grade.data,
          };
        },
      });

      const data = receipt.result as unknown as AcademicIndividualGrade;
      return { data, meta: { version: data.version }, receiptId: receipt.receiptId };
    });
  }

  correct(
    context: TokenData,
    rawGradeId: string,
    raw: unknown,
    key: unknown,
    match: unknown,
    scoreLexeme?: string
  ): Promise<GradeEnvelope & { receiptId: string }> {
    return this.unitOfWork.write(async () => {
      const body = recordWithFields(raw, ['score', 'reason', 'attemptId']);
      if (
        !academicId(rawGradeId) ||
        !body ||
        !academicId(body.attemptId) ||
        typeof body.score !== 'number' ||
        !isAcademicCommandKey(key)
      )
        return academicBadRequest();
      const reason = body.reason;
      if (
        reason !== undefined &&
        (typeof reason !== 'string' || !reason.trim() || reason.length > 500)
      )
        return academicBadRequest();

      const gradeId = rawGradeId.toLowerCase();
      const attemptId = body.attemptId.toLowerCase();
      const grade = await this.readGrade(context, gradeId);
      if (grade.attemptId !== attemptId) {
        return academicInvalid(
          'ACADEMIC_MAPPING_REQUIRED',
          'O vínculo original da nota deve ser preservado.'
        );
      }
      if (!grade.studentId) return academicNotFound();
      const studentId = grade.studentId;
      const attempt = await this.authorize(context, attemptId, studentId);
      const exactScore = this.exactScore(scoreLexeme);
      const receipt = await this.receipts.execute(context, {
        address: { key, path: gradePath + '/' + gradeId, method: 'PATCH' },
        operationId: correction,
        payload: {
          attemptId,
          score: this.fingerprintScore(exactScore),
          reason: reason ?? null,
        },
        preconditions: typeof match === 'string' ? match : null,
        authorize: async active => {
          await this.authorize(active, attemptId, studentId);
        },
        apply: async () => {
          const ids = this.openOfferings(context, attempt);
          const result = await this.routine.correctIndividualGrade(context, {
            gradeId,
            match,
            attempt,
            reason,
            score: exactScore,
          });
          if (result.data.version !== grade.version)
            this.offerings.advanceOfferings(context, ids);
          return { resourceIds: [gradeId, attemptId], result: result.data };
        },
      });

      const data = receipt.result as unknown as AcademicIndividualGrade;
      return { data, meta: { version: data.version }, receiptId: receipt.receiptId };
    });
  }

  deactivate(context: TokenData, gradeId: string, key: unknown, match: unknown) {
    return this.unitOfWork.write(async () => {
      if (!academicId(gradeId) || !isAcademicCommandKey(key)) return academicBadRequest();
      const id = gradeId.toLowerCase();
      const { attemptId, studentId, version } = await this.readGrade(context, id);
      if (!attemptId || !studentId) return academicNotFound();
      const attempt = await this.authorize(context, attemptId, studentId);
      return (
        await this.receipts.execute(context, {
          address: { key, method: 'DELETE', path: gradePath + '/' + id },
          operationId: inactivation,
          payload: null,
          preconditions: typeof match === 'string' ? match : null,
          authorize: async active => {
            await this.authorize(active, attemptId, studentId);
          },
          apply: async () => {
            const ids = this.openOfferings(context, attempt);
            const grade = await this.routine.deactivateIndividualGrade(context, {
              gradeId: id,
              match,
              attempt,
            });
            if (grade.version !== version) this.offerings.advanceOfferings(context, ids);
            return { resourceIds: [id, attemptId], result: grade };
          },
        })
      ).receiptId;
    });
  }

  private async authorizeBatch(
    context: TokenData,
    evaluationId: string,
    attemptIds: readonly string[]
  ) {
    if (
      context.role !== RoleUsersEnum.MASTER &&
      context.role !== RoleUsersEnum.ADMINISTRATOR &&
      context.role !== RoleUsersEnum.TEACHER
    )
      return forbidden();

    const evaluation = await this.batch.evaluation(context, evaluationId);
    if (!evaluation.lessonId) return academicNotFound();
    const lesson = await this.batch.lessons.getOfferingLesson(
      context,
      evaluation.lessonId
    );
    const attempts = [];
    for (const id of attemptIds) {
      const attempt = await this.attempts.getGradingAttempt(context, id);
      if (attempt.lessonId !== lesson.id) return academicNotFound();
      attempts.push(attempt);
    }
    return { evaluation, lesson, attempts };
  }

  writeBatch(
    context: TokenData,
    rawEvaluationId: string,
    raw: unknown,
    key: unknown,
    match: unknown
  ): Promise<BatchEnvelope> {
    return this.unitOfWork.write(async () => {
      const body = recordWithFields(raw, ['items', 'lessonVersion', 'offeringVersions']);
      if (
        !academicId(rawEvaluationId) ||
        !isAcademicCommandKey(key) ||
        !body ||
        !positiveVersion(body.lessonVersion) ||
        !Array.isArray(body.offeringVersions) ||
        !body.offeringVersions.length
      )
        return academicBadRequest();
      const evaluationId = rawEvaluationId.toLowerCase();
      await this.authorizeBatch(context, evaluationId, []);
      const items = parseGradeBatchItems(body.items);
      const offeringVersions = body.offeringVersions
        .map(raw => {
          const entry = recordWithFields(raw, ['resourceId', 'version']);
          if (!entry || !academicId(entry.resourceId) || !positiveVersion(entry.version))
            return academicBadRequest();
          return { resourceId: entry.resourceId.toLowerCase(), version: entry.version };
        })
        .sort((a, b) => a.resourceId.localeCompare(b.resourceId));
      const versions = new Map(
        offeringVersions.map(row => [row.resourceId, row.version])
      );
      if (offeringVersions.length !== versions.size) return academicBadRequest();
      const attemptIds = items.map(item => item.attemptId);
      const { evaluation, lesson, attempts } = await this.authorizeBatch(
        context,
        evaluationId,
        attemptIds
      );
      const receipt = await this.receipts.execute(context, {
        address: {
          key,
          method: 'POST',
          path: '/api/v1/evaluations/' + evaluationId + '/grade-batches',
        },
        operationId: batchOperation,
        payload: {
          items: items.map(item => ({
            ...item,
            score: this.fingerprintScore(item.score),
          })),
          lessonVersion: body.lessonVersion,
          offeringVersions,
        },
        preconditions: typeof match === 'string' ? match : null,
        authorize: async active => {
          await this.authorizeBatch(active, evaluationId, attemptIds);
        },
        apply: async receiptId => {
          checkVersion(match, evaluation.version);
          if (lesson.version !== body.lessonVersion) return versionConflict();
          const ids = this.openOfferings(context, attempts[0]);
          if (
            versions.size !== ids.length ||
            ids.some(
              id => versions.get(id) !== this.offerings.offering(context, id).version
            )
          )
            return versionConflict();
          const grades = await this.batch.grades.write(
            context,
            evaluationId,
            items.map((item, index) => ({ item, attempt: attempts[index] }))
          );
          const version = await this.batch.advanceEvaluation(context, evaluationId);
          this.offerings.advanceOfferings(context, ids);
          return {
            resourceIds: [evaluationId, ...attemptIds],
            result: { evaluationId, grades, receiptId },
            aggregateVersion: version,
          };
        },
      });
      return {
        data: receipt.result as unknown as BatchEnvelope['data'],
        meta: { version: receipt.aggregateVersion! },
      };
    });
  }

  private exactScore(lexeme: string | undefined): string {
    try {
      if (lexeme === undefined) throw new RangeError('Missing grade lexeme');
      return AcademicDecimal.parse(lexeme).toString();
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return academicInvalid('DECIMAL_RANGE', 'Pontuação fora do formato aceito.');
    }
  }

  private fingerprintScore(score: string): string {
    return score.includes('.') ? score.replace(/\.?0+$/, '') : score;
  }
}
