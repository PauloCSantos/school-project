import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  academicBadRequest,
  academicConflict,
  academicId,
  academicNotFound,
  integerInRange,
  recordWithFields,
  type AcademicGradingAttempt,
} from '@/modules/subject-curriculum-management/application/public';
import type { ConcludedCorrection, ConcludedCorrectionsGateway } from '../gateway/concluded-corrections.gateway';
import type { ClosedOfferingResultsGateway, ClosedOfferingSnapshot } from '../public';
import { academicDecimal } from './academic-distribution.service';
import type { AcademicRecordsService } from './academic-records.service';

export type CorrectionTarget =
  | { kind: 'grade'; id: string; version: number; score: string }
  | { kind: 'attendance'; id: string; version: number; present: boolean };

function version(value: unknown): value is number {
  return integerInRange(value, 1, Number.MAX_SAFE_INTEGER);
}

function reason(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || [...value].length > 500)
    return academicBadRequest();
  return value.trim();
}

export function correctionInput(raw: unknown): {
  target: CorrectionTarget;
  reason: string;
} {
  const body = recordWithFields(raw, ['target', 'reason']) ?? academicBadRequest();
  const target = recordWithFields(body.target, ['kind', 'gradeId', 'version', 'score']);
  if (
    target?.kind === 'grade' &&
    academicId(target.gradeId) &&
    version(target.version) &&
    typeof target.score === 'string'
  ) {
    const score = academicDecimal(target.score).toString();
    return {
      target: {
        kind: 'grade',
        id: target.gradeId.toLowerCase(),
        version: target.version,
        score,
      } as const,
      reason: reason(body.reason),
    };
  }
  const mark = recordWithFields(body.target, [
    'kind',
    'attendanceId',
    'version',
    'present',
  ]);
  if (
    mark?.kind === 'attendance' &&
    academicId(mark.attendanceId) &&
    version(mark.version) &&
    typeof mark.present === 'boolean'
  )
    return {
      target: {
        kind: 'attendance',
        id: mark.attendanceId.toLowerCase(),
        version: mark.version,
        present: mark.present,
      } as const,
      reason: reason(body.reason),
    };
  return academicBadRequest();
}

export function reversalInput(raw: unknown): {
  historicalCorrectionId: string;
  targetVersion: number;
  valueSide: 'before' | 'after';
  reason: string;
} {
  const body = recordWithFields(raw, [
    'historicalCorrectionId',
    'targetVersion',
    'valueSide',
    'reason',
  ]);
  if (
    !body ||
    !academicId(body.historicalCorrectionId) ||
    !version(body.targetVersion) ||
    (body.valueSide !== 'before' && body.valueSide !== 'after')
  )
    return academicBadRequest();
  return {
    historicalCorrectionId: body.historicalCorrectionId.toLowerCase(),
    targetVersion: body.targetVersion,
    valueSide: body.valueSide,
    reason: reason(body.reason),
  };
}

export function reversedTarget(
  event: ConcludedCorrection,
  input: ReturnType<typeof reversalInput>
): CorrectionTarget {
  const common = { id: event.targetId, version: input.targetVersion };
  return event.targetKind === 'grade'
    ? { ...common, kind: 'grade', score: event[input.valueSide] }
    : { ...common, kind: 'attendance', present: event[input.valueSide] };
}

export class ConcludedCorrectionsService {
  constructor(
    private readonly records: Pick<
      AcademicRecordsService,
      'get' | 'correctIndividualGrade' | 'advanceClosedAttendanceVersion'
    >,
    private readonly snapshots: ClosedOfferingResultsGateway,
    private readonly history: ConcludedCorrectionsGateway,
    private readonly resolveAttempt: (
      context: TokenData,
      id: string
    ) => Promise<AcademicGradingAttempt>
  ) {}

  list(context: TokenData, offeringId: string) {
    return this.history.list(context.masterId, offeringId);
  }

  record(context: TokenData, event: ConcludedCorrection): void {
    this.history.append(context.masterId, event);
  }

  async authorizeReceiptTarget(context: TokenData, event: ConcludedCorrection): Promise<void> {
    const { data } = await this.records.get(contextualKind(event.targetKind), context, event.targetId);
    if (data.state !== 'active') return academicNotFound();
    if (event.targetKind === 'grade') {
      if (!data.attemptId) return academicNotFound();
      await this.resolveAttempt(context, data.attemptId);
    }
  }

  async prepare(
    context: TokenData,
    offeringId: string,
    target: CorrectionTarget,
    justification: string
  ) {
    const { data } = await this.records.get(contextualKind(target.kind), context, target.id);
    const snapshots = this.snapshots.list(context.masterId, offeringId);

    const checkTargetVersion = () => {
      if (data.version !== target.version)
        academicConflict('VERSION_CONFLICT', 'Versão desatualizada. Consulte novamente.');
    };
    if (data.state !== 'active') return academicNotFound();

    const common = {
      targetId: target.id,
      previousVersion: target.version,
    };
    const match = '"' + target.version + '"';
    if (target.kind === 'grade') {
      const { attemptId, evaluationId, exactScore } = data;
      if (!attemptId || !evaluationId || exactScore === undefined)
        return academicNotFound();
      const snapshot = snapshots.find(
        row =>
          row.result.attemptId === attemptId &&
          row.localScores[evaluationId] !== undefined
      );
      if (!snapshot) return academicNotFound();
      const attempt = await this.resolveAttempt(context, attemptId);
      if (attempt.state === 'ended' && !attempt.localEvaluationIds.includes(evaluationId))
        return academicNotFound();
      if (attempt.coveredEvaluationIds.includes(evaluationId)) return academicNotFound();
      checkTargetVersion();
      return {
        snapshots: [snapshot],
        evaluationId,
        apply: async () => {
          const result = await this.records.correctIndividualGrade(context, {
            gradeId: target.id,
            match,
            attempt,
            score: target.score,
            reason: justification,
          });
          return {
            ...common,
            targetKind: 'grade' as const,
            before: snapshot.localScores[evaluationId],
            after: result.data.exactScore ?? target.score,
            newVersion: result.meta.version,
          };
        },
      };
    }
    const { realizedOccurrenceId } = data;
    if (!realizedOccurrenceId || data.present === undefined) return academicNotFound();
    const affected: ClosedOfferingSnapshot[] = snapshots.filter(
      row =>
        row.studentId === data.studentId &&
        row.attendanceMarks.some(
          mark => mark.id === target.id && mark.occurrenceId === realizedOccurrenceId
        )
    );
    const before = affected[0]?.attendanceMarks.find(mark => mark.id === target.id)
      ?.present;
    if (before === undefined) return academicNotFound();
    checkTargetVersion();
    return {
      snapshots: affected,
      evaluationId: undefined,
      apply: async () => {
        const newVersion = before === target.present
          ? target.version
          : await this.records.advanceClosedAttendanceVersion(context, target.id, match);
        return {
          ...common,
          targetKind: 'attendance' as const,
          before,
          after: target.present,
          newVersion,
        };
      },
    };
  }
}

function contextualKind(kind: ConcludedCorrection['targetKind']) {
  return kind === 'grade' ? 'note' : 'attendance';
}
