import type { AdvanceAcademicFulfillment } from '@/modules/subject-curriculum-management/application/public';
import { randomUUID } from 'crypto';
import {
  isAcademicCommandKey,
  type AcademicOperationReceipt,
  type AcademicOperationReceipts,
} from '@/modules/@shared/application/operation-receipts';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { AcademicDecimal } from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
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
  type AcademicRecognitionStructureFacade,
  type AcademicStructureOperations,
} from '@/modules/subject-curriculum-management/application/public';
import type {
  AcademicExternalAssessment,
  AcademicRecognition,
  AcademicSource,
} from '../../domain/entity/academic-recognition.entity';
import type { AcademicRecognitionGateway } from '../gateway/academic-recognition.gateway';
import type { AcademicRecognitionQueryFacade, FullRecognitionResult } from '../public';
import { academicDecimal } from './academic-distribution.service';

export const academicRecognitionPath = '/api/v1/academic/recognitions';
const createOperation = 'recognizeFullAcademicStudy';
const reviseOperation = 'reviseAcademicRecognition';
const zero = AcademicDecimal.parse('0');
const oneHundred = AcademicDecimal.parse('100');
const centScale = /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/;

type Dependencies = {
  unitOfWork: UnitOfWork;
  advanceFulfillment?: AdvanceAcademicFulfillment;
  compareFulfillment?: (
    context: TokenData,
    journeyId: string
  ) => Promise<((actorId: string, reason: string) => Promise<void>) | undefined>;
  structure: AcademicRecognitionStructureFacade;
  history: AcademicRecognitionGateway;
  receipts: AcademicOperationReceipts;
  operations: Pick<AcademicStructureOperations, 'management' | 'page'>;
  clock?: () => Date;
};

function nonblank(value: unknown, maximumLength: number): string {
  if (
    typeof value !== 'string' ||
    !value.trim().length ||
    [...value].length > maximumLength
  )
    return academicBadRequest();
  return value.trim();
}

export function readAcademicSource(raw: unknown): AcademicSource {
  const value = recordWithFields(raw, ['institution', 'reference', 'evidence']);
  if (!value) return academicBadRequest();
  return {
    institution: nonblank(value.institution, 200),
    reference: nonblank(value.reference, 500),
    ...(value.evidence === undefined ? {} : { evidence: nonblank(value.evidence, 2000) }),
  };
}

export function readAcademicReason(raw: unknown): string {
  return nonblank(raw, 500);
}

export function readAcademicDecimal(raw: unknown): AcademicDecimal {
  if (typeof raw !== 'string') return academicBadRequest();
  return academicDecimal(raw);
}

export function normalizeAcademicDecimal(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}

function readRecognitionId(raw: unknown): string {
  if (!academicId(raw)) return academicBadRequest();
  return raw.toLowerCase();
}

function readAssessments(raw: unknown): AcademicExternalAssessment[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return academicBadRequest();
  return raw.map(input => {
    const value = recordWithFields(input, ['label', 'score', 'maximum']);
    if (!value) return academicBadRequest();
    const score = readAcademicDecimal(value.score);
    const maximum =
      value.maximum === undefined ? undefined : readAcademicDecimal(value.maximum);
    if (maximum && (maximum.compare(zero) <= 0 || score.compare(maximum) > 0))
      return academicInvalid(
        'DECIMAL_RANGE',
        'Confira a pontuação e a escala de origem.'
      );
    return {
      label: nonblank(value.label, 160),
      score: score.toString(),
      ...(maximum ? { maximum: maximum.toString() } : {}),
    };
  });
}

function readAttendance(raw: unknown): AcademicDecimal {
  const percent = readAcademicDecimal(raw);
  if (percent.compare(oneHundred) > 0)
    return academicInvalid('DECIMAL_RANGE', 'A frequência deve estar entre zero e cem.');
  return percent;
}

function readCreate(raw: unknown) {
  const body = recordWithFields(raw, [
    'journeyId',
    'journeyVersion',
    'obligationId',
    'source',
    'assessments',
    'originResult',
    'manualFinal',
    'destinationCeiling',
    'finalAttendancePercent',
    'reason',
  ]);
  if (!body || !integerInRange(body.journeyVersion, 1, Number.MAX_SAFE_INTEGER))
    return academicBadRequest();

  const assessments = readAssessments(body.assessments);
  const originResult =
    body.originResult === undefined ? undefined : nonblank(body.originResult, 1000);
  if (!assessments?.length && originResult === undefined) return academicBadRequest();

  return {
    journeyId: readRecognitionId(body.journeyId),
    journeyVersion: body.journeyVersion,
    obligationId: readRecognitionId(body.obligationId),
    source: readAcademicSource(body.source),
    assessments,
    originResult,
    manualFinal: readAcademicDecimal(body.manualFinal),
    destinationCeiling: readAcademicDecimal(body.destinationCeiling),
    finalAttendancePercent:
      body.finalAttendancePercent === undefined
        ? undefined
        : readAttendance(body.finalAttendancePercent),
    reason: readAcademicReason(body.reason),
  };
}

function readRevision(raw: unknown) {
  const body = recordWithFields(raw, ['manualFinal', 'finalAttendancePercent', 'reason']);
  if (
    !body ||
    (body.manualFinal === undefined && body.finalAttendancePercent === undefined)
  )
    return academicBadRequest();
  return {
    manualFinal:
      body.manualFinal === undefined ? undefined : readAcademicDecimal(body.manualFinal),
    finalAttendancePercent:
      body.finalAttendancePercent === undefined || body.finalAttendancePercent === null
        ? body.finalAttendancePercent
        : readAttendance(body.finalAttendancePercent),
    reason: readAcademicReason(body.reason),
  };
}

function validateFinal(final: AcademicDecimal, ceiling: AcademicDecimal): void {
  if (final.compare(ceiling) > 0)
    academicInvalid('DECIMAL_RANGE', 'A nota final deve respeitar o teto de destino.');
}

function recognitionEffect(data: AcademicRecognition) {
  const { assessments, source, ...recognition } = data;
  return {
    resourceIds: [data.journeyId, data.obligationId, data.id],
    result: {
      ...recognition,
      source: { ...source },
      ...(assessments ? { assessments: assessments.map(row => ({ ...row })) } : {}),
    },
    aggregateVersion: data.version,
  };
}

function commandResponse(receipt: AcademicOperationReceipt) {
  if (receipt.aggregateVersion === undefined)
    throw new Error('Missing recognition version');
  return {
    data: receipt.result as unknown as AcademicRecognition,
    meta: { version: receipt.aggregateVersion },
    receiptId: receipt.receiptId,
  };
}

export class AcademicRecognitionService implements AcademicRecognitionQueryFacade {
  constructor(private readonly d: Dependencies) {
    for (const operation of [createOperation, reviseOperation]) {
      d.receipts.registerAuthorization(
        operation,
        async (context, [, , recognitionId]) => {
          await this.authorizeRecognition(context, recognitionId);
        }
      );
    }
  }

  private async authorizeJourney(
    context: TokenData,
    journeyId: string,
    obligationId: string
  ) {
    await this.d.operations.management(context);
    const journey = await this.d.structure.getRecognitionJourney(context, journeyId);
    const obligation = journey.obligations.find(row => row.id === obligationId);
    if (!obligation) return academicNotFound();
    return { journey, obligation };
  }

  private async authorizeRecognition(context: TokenData, recognitionId: string) {
    await this.d.operations.management(context);
    const recognition = this.d.history.getRecognition(context.masterId, recognitionId);
    if (!recognition) return academicNotFound();
    const journey = await this.d.structure.getRecognitionJourney(
      context,
      recognition.journeyId
    );
    if (!journey.obligations.some(row => row.id === recognition.obligationId))
      return academicNotFound();
    return { recognition, journey };
  }

  async listFullRecognitionResults(
    context: TokenData,
    journeyId: string
  ): Promise<readonly FullRecognitionResult[]> {
    if (context.role === 'teacher') return [];

    return this.d.unitOfWork.read(async () => {
      const journey = await this.d.structure.getRecognitionJourney(context, journeyId);
      const obligations = new Set(journey.obligations.map(row => row.id));
      return this.d.history
        .listRecognitions(context.masterId, journey.id)
        .filter(row => obligations.has(row.obligationId))
        .map(row => ({
          version: row.version,
          obligationId: row.obligationId,
          destinationCeiling: row.destinationCeiling,
          manualFinal: row.manualFinal,
          ...(row.finalAttendancePercent !== undefined
            ? { finalAttendancePercent: row.finalAttendancePercent }
            : {}),
          policyId: row.policyId,
        }));
    });
  }

  list(context: TokenData, query: Record<string, unknown>) {
    return this.d.unitOfWork.read(async () => {
      const actorId = await this.d.operations.management(context);
      const journeyId = readRecognitionId(query.journeyId);
      const journey = await this.d.structure.getRecognitionJourney(context, journeyId);
      const obligations = new Set(journey.obligations.map(row => row.id));
      const rows = this.d.history
        .listRecognitions(context.masterId, journeyId)
        .filter(row => obligations.has(row.obligationId))
        .sort((left, right) => left.id.localeCompare(right.id));
      return this.d.operations.page(
        rows,
        query,
        [context.masterId, context.role, actorId, 'recognitions', journeyId],
        ['journeyId']
      );
    });
  }

  get(context: TokenData, rawRecognitionId: string) {
    return this.d.unitOfWork.read(async () => {
      const { recognition } = await this.authorizeRecognition(
        context,
        readRecognitionId(rawRecognitionId)
      );
      return { data: recognition, meta: { version: recognition.version } };
    });
  }

  history(context: TokenData, rawRecognitionId: string, query: Record<string, unknown>) {
    return this.d.unitOfWork.read(async () => {
      const id = readRecognitionId(rawRecognitionId);
      await this.authorizeRecognition(context, id);
      const actor = await this.d.operations.management(context);
      return this.d.operations.page(
        this.d.history.recognitionHistory(context.masterId, id),
        query,
        [context.masterId, context.role, actor, 'recognition-revisions', id]
      );
    });
  }

  create(context: TokenData, raw: unknown, key: unknown) {
    return this.d.unitOfWork.write(async () => {
      const actorId = await this.d.operations.management(context);
      if (!isAcademicCommandKey(key)) return academicBadRequest();
      const body = readCreate(raw);
      const { journey, obligation } = await this.authorizeJourney(
        context,
        body.journeyId,
        body.obligationId
      );
      const receipt = await this.d.receipts.execute(context, {
        operationId: createOperation,
        address: { key, method: 'POST', path: academicRecognitionPath },
        payload: {
          journeyId: journey.id,
          obligationId: obligation.id,
          source: body.source,
          ...(body.assessments
            ? {
                assessments: body.assessments.map(row => ({
                  label: row.label,
                  score: normalizeAcademicDecimal(row.score),
                  ...(row.maximum === undefined
                    ? {}
                    : { maximum: normalizeAcademicDecimal(row.maximum) }),
                })),
              }
            : {}),
          ...(body.originResult === undefined ? {} : { originResult: body.originResult }),
          manualFinal: normalizeAcademicDecimal(body.manualFinal.toString()),
          destinationCeiling: normalizeAcademicDecimal(
            body.destinationCeiling.toString()
          ),
          ...(body.finalAttendancePercent === undefined
            ? {}
            : {
                finalAttendancePercent: normalizeAcademicDecimal(
                  body.finalAttendancePercent.toString()
                ),
              }),
          reason: body.reason,
        },
        preconditions: { journeyVersion: body.journeyVersion },
        authorize: async active => {
          await this.authorizeJourney(active, journey.id, obligation.id);
        },
        apply: async () => {
          if (journey.status !== 'ongoing')
            return academicConflict(
              'JOURNEY_COMPLETED',
              'O percurso concluído permanece preservado.'
            );
          checkVersion('"' + body.journeyVersion + '"', journey.version);
          if (
            this.d.history.recognitionForObligation(
              context.masterId,
              journey.id,
              obligation.id
            )
          )
            return academicConflict(
              'RECOGNITION_ALREADY_EXISTS',
              'Já há reconhecimento para esta obrigação.'
            );

          if (!centScale.test(obligation.gradeCeiling))
            return academicInvalid(
              'ACADEMIC_SCALE_MAPPING_REQUIRED',
              'Confira a escala histórica do percurso.'
            );
          const ceiling = AcademicDecimal.parse(obligation.gradeCeiling);
          if (ceiling.compare(zero) <= 0)
            return academicInvalid(
              'ACADEMIC_SCALE_MAPPING_REQUIRED',
              'Confira a escala histórica do percurso.'
            );
          if (
            !centScale.test(body.destinationCeiling.toString()) ||
            body.destinationCeiling.compare(ceiling) !== 0
          )
            return academicInvalid(
              'ACADEMIC_SCALE_INVALID',
              'Confira o teto histórico de destino.'
            );
          validateFinal(body.manualFinal, ceiling);

          const data: AcademicRecognition = {
            id: randomUUID(),
            version: 1,
            journeyId: journey.id,
            obligationId: obligation.id,
            source: body.source,
            ...(body.assessments === undefined ? {} : { assessments: body.assessments }),
            ...(body.originResult === undefined
              ? {}
              : { originResult: body.originResult }),
            manualFinal: body.manualFinal.publish().toString(),
            destinationCeiling: ceiling.toString(),
            ...(body.finalAttendancePercent === undefined
              ? {}
              : {
                  finalAttendancePercent: body.finalAttendancePercent
                    .publish()
                    .toString(),
                }),
            reason: body.reason,
            policyId: journey.policyId,
            actorId,
            recordedAt: (this.d.clock?.() ?? new Date()).toISOString(),
          };
          await this.d.structure.advanceRecognitionJourneyVersion(
            context,
            journey.id,
            journey.version
          );
          this.d.history.appendRecognition(context.masterId, data);
          this.d.advanceFulfillment?.(context.masterId, { journeyId: journey.id });
          return recognitionEffect(data);
        },
      });
      return commandResponse(receipt);
    });
  }

  revise(
    context: TokenData,
    rawRecognitionId: string,
    raw: unknown,
    key: unknown,
    match: unknown
  ) {
    return this.d.unitOfWork.write(async () => {
      const actorId = await this.d.operations.management(context);
      if (!isAcademicCommandKey(key)) return academicBadRequest();
      const id = readRecognitionId(rawRecognitionId);
      const { recognition, journey } = await this.authorizeRecognition(context, id);
      const body = readRevision(raw);

      const receipt = await this.d.receipts.execute(context, {
        operationId: reviseOperation,
        address: {
          key,
          method: 'POST',
          path: academicRecognitionPath + '/' + id + '/revisions',
        },
        payload: {
          ...(body.manualFinal === undefined
            ? {}
            : {
                manualFinal: normalizeAcademicDecimal(body.manualFinal.toString()),
              }),
          ...(body.finalAttendancePercent === undefined
            ? {}
            : {
                finalAttendancePercent:
                  body.finalAttendancePercent === null
                    ? null
                    : normalizeAcademicDecimal(body.finalAttendancePercent.toString()),
              }),
          reason: body.reason,
        },
        preconditions: typeof match === 'string' ? match : null,
        authorize: async active => {
          await this.authorizeRecognition(active, id);
        },
        apply: async () => {
          checkVersion(match, recognition.version);
          if (body.manualFinal)
            validateFinal(
              body.manualFinal,
              AcademicDecimal.parse(recognition.destinationCeiling)
            );

          const reconcile = await this.d.compareFulfillment?.(context, journey.id);
          const { finalAttendancePercent, ...prior } = recognition;
          const attendance =
            body.finalAttendancePercent === undefined
              ? finalAttendancePercent
              : body.finalAttendancePercent?.publish().toString();
          const data: AcademicRecognition = {
            ...prior,
            version: recognition.version + 1,
            manualFinal:
              body.manualFinal?.publish().toString() ?? recognition.manualFinal,
            ...(attendance === undefined ? {} : { finalAttendancePercent: attendance }),
            reason: body.reason,
            actorId,
            recordedAt: (this.d.clock?.() ?? new Date()).toISOString(),
          };
          await this.d.structure.advanceRecognitionJourneyVersion(
            context,
            journey.id,
            journey.version
          );
          this.d.history.appendRecognition(context.masterId, data);
          this.d.advanceFulfillment?.(context.masterId, { journeyId: journey.id });
          await reconcile?.(actorId, body.reason);
          return recognitionEffect(data);
        },
      });
      return commandResponse(receipt);
    });
  }
}
