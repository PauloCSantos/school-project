import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  AcademicDecimal,
  AcademicRatio,
} from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import type {
  AcademicAttendanceQueryFacade,
  AcademicAttendanceResult,
  AcademicClosedResultsFacade,
  ClosedOfferingResult,
  ClosedOfferingSnapshot,
  ConcludedCorrection,
  AcademicGradingQueryFacade,
  AcademicPolicy,
  AcademicRecoveryQueryFacade,
  AcademicRecognitionQueryFacade,
  FullRecognitionResult,
} from '@/modules/evaluation-note-attendance-management/application/public';
import {
  academicBadRequest,
  academicId,
  academicNotFound,
  type AcademicGradingStructureFacade,
  type AcademicRecoveryStructureFacade,
  type AcademicFulfillmentAttempt,
  type AcademicOfferingScheduleFacade,
  type AcademicStructureOperations,
} from '@/modules/subject-curriculum-management/application/public';

type Query = Record<string, unknown>;
type ResultStatus = 'pending' | 'approved' | 'failed';

function resultStatus(
  policy: AcademicPolicy,
  grade: string | null,
  attendance: string | null
): ResultStatus {
  if (
    (policy.requireGrade && grade === null) ||
    (policy.requireAttendance && attendance === null) ||
    (!policy.requireGrade && !policy.requireAttendance && grade === null && attendance === null)
  )
    return 'pending';
  const meetsGrade =
    !policy.requireGrade ||
    AcademicDecimal.parse(grade!).compare(
      AcademicDecimal.parse(policy.minimumGradePercent!)
    ) >= 0;
  const meetsAttendance =
    !policy.requireAttendance ||
    AcademicDecimal.parse(attendance!).compare(
      AcademicDecimal.parse(policy.minimumAttendancePercent!)
    ) >= 0;
  return meetsGrade && meetsAttendance ? 'approved' : 'failed';
}

export class AcademicResultsQueryService {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly structure: AcademicGradingStructureFacade &
      Pick<AcademicRecoveryStructureFacade, 'getRecoveryAttempt'>,
    private readonly grading: AcademicGradingQueryFacade,
    private readonly attendance: AcademicAttendanceQueryFacade,
    private readonly offerings: Pick<
      AcademicOfferingScheduleFacade,
      'offering' | 'offeringIds'
    >,
    private readonly boundPolicy: (
      context: TokenData,
      policyId: string
    ) => Promise<AcademicPolicy>,
    private readonly page: AcademicStructureOperations['page'],
    private readonly recoveries: AcademicRecoveryQueryFacade,
    private readonly recognition: AcademicRecognitionQueryFacade,
    private readonly closedResults: AcademicClosedResultsFacade
  ) {}

  evaluationRequirements(context: TokenData, attemptId: string, query: Query) {
    return this.unitOfWork.read(async () => {
      const attempt = await this.structure.getGradingAttempt(context, attemptId);
      if (
        !this.offerings
          .offeringIds(context, attempt.lessonId)
          .includes(attempt.offeringId)
      )
        return academicNotFound();
      const rows = await this.grading.evaluationRequirements(context, attempt);
      return this.page(rows, query, [
        context.masterId,
        context.role,
        context.email,
        'evaluation-requirements',
        attempt.id,
      ]);
    });
  }

  currentResults(context: TokenData, journeyId: string, query: Query) {
    return this.unitOfWork.read(async () => {
      const { attemptId } = query;
      if (attemptId !== undefined && !academicId(attemptId)) return academicBadRequest();
      const attempts = await this.structure.listGradingAttempts(context, journeyId);
      const journey = journeyId.toLowerCase();
      const scope = [context.masterId, context.role, context.email, 'current-results', journey];
      if (attemptId !== undefined) {
        const selected = attempts.find(attempt => attempt.id === attemptId.toLowerCase());
        if (!selected) return academicNotFound();
        const result = await this.attemptResult(context, journey, selected);
        return this.page([result], query, [...scope, selected.id], ['attemptId']);
      }
      const recognized = await this.recognition.listFullRecognitionResults(
        context,
        journey
      );
      const recognizedIds = new Set(recognized.map(row => row.obligationId));
      const latest = new Map<string, (typeof attempts)[number]>();
      for (const attempt of attempts) {
        if (recognizedIds.has(attempt.obligationId)) continue;
        const previous = latest.get(attempt.obligationId);
        if (
          !previous ||
          attempt.state === 'active' ||
          (previous.state === 'ended' &&
            attempt.closure.recordedAt > previous.closure.recordedAt)
        )
          latest.set(attempt.obligationId, attempt);
      }
      const localRows = await Promise.all(
        [...latest.values()].map(attempt => this.attemptResult(context, journey, attempt))
      );
      const recognizedRows = await Promise.all(
        recognized.map(row => this.recognitionResult(context, journey, row))
      );
      const rows = [...localRows, ...recognizedRows].sort((a, b) =>
        a.obligationId.localeCompare(b.obligationId)
      );
      return this.page(rows, query, scope);
    });
  }

  async attemptResult(context: TokenData, journeyId: string, attempt: AcademicFulfillmentAttempt) {
    const offering = this.offerings.offering(context, attempt.offeringId);
    if (offering.state === 'concluded') {
      const snapshot = this.closedResults.closedResult(context, attempt);
      if (!snapshot || snapshot.journeyId !== journeyId) return academicNotFound();
      return snapshot;
    }
    return this.calculateAttemptResult(context, journeyId, attempt);
  }

  async calculateAttemptResult(
    context: TokenData, journeyId: string, attempt: AcademicFulfillmentAttempt,
    frozen?: { frequency: AcademicAttendanceResult; localScores: Readonly<Record<string, string>> }
  ): Promise<ClosedOfferingResult> {
    if (
      !this.offerings
        .offeringIds(context, attempt.lessonId)
        .includes(attempt.offeringId)
    )
      return academicNotFound();
    const offering = this.offerings.offering(context, attempt.offeringId);
    const subject = offering.subjects.find(
      row => row.subjectId === attempt.subjectId
    );
    if (!subject) return academicNotFound();
    const policy = await this.boundPolicy(context, offering.policyId);
    const [calculated, frequency, recovery] = await Promise.all([
      this.grading.regularResult(context, attempt, subject.gradeCeiling, policy, frozen?.localScores),
      frozen?.frequency ?? this.attendance.attendanceResult(context, attempt),
      this.recoveries.current(context, attempt, subject.gradeCeiling, frozen?.localScores),
    ]);
    const gradePercent = recovery?.gradePercent ?? calculated.gradePercent;
    return {
      journeyId,
      obligationId: attempt.obligationId,
      attemptId: attempt.id,
      sourceKind: attempt.hasEntryCoverage
        ? ('partial_entry' as const)
        : ('local' as const),
      ceiling: calculated.ceiling,
      regularFinal: calculated.regularFinal,
      currentFinal: recovery?.currentFinal ?? calculated.regularFinal,
      gradePercent,
      ...(recovery ? { recoveryScore: recovery.recoveryScore } : {}),
      ...frequency,
      status: calculated.entryScoreMissing
        ? 'pending'
        : resultStatus(policy, gradePercent, frequency.attendancePercent),
    };
  }

  async recalculateFrozenResult(
    context: TokenData,
    snapshot: ClosedOfferingSnapshot,
    change: Pick<ConcludedCorrection, 'targetKind' | 'targetId' | 'after'>,
    evaluationId?: string
  ): Promise<ClosedOfferingSnapshot> {
    if (change.targetKind === 'attendance' && typeof change.after === 'boolean')
      return this.correctFrozenAttendance(context, snapshot, change.targetId, change.after);
    if (!evaluationId || typeof change.after !== 'string')
      throw new Error('Missing frozen grade reference');
    const { journeyId, attemptId, attendanceStatus, attendancePercent, presentCount, realizedCount } =
      snapshot.result;
    const localScores = { ...snapshot.localScores, [evaluationId]: change.after };
    const attempt = await this.structure.getRecoveryAttempt(context, attemptId);
    const result = await this.calculateAttemptResult(context, journeyId, attempt, {
      frequency: { attendanceStatus, attendancePercent, presentCount, realizedCount },
      localScores,
    });
    return { ...snapshot, localScores, result };
  }

  private async correctFrozenAttendance(
    context: TokenData, snapshot: ClosedOfferingSnapshot, attendanceId: string, present: boolean
  ): Promise<ClosedOfferingSnapshot> {
    const attendanceMarks = snapshot.attendanceMarks.map(mark =>
      mark.id === attendanceId ? { ...mark, present } : mark
    );
    const presentCount = attendanceMarks.filter(mark => mark.present).length;
    const realizedCount = attendanceMarks.length;
    const attendancePercent = AcademicRatio.fromFraction(BigInt(presentCount) * 100n, BigInt(realizedCount))
      .publish().toString();
    const policy = await this.boundPolicy(context, snapshot.policyId);
    return {
      ...snapshot,
      attendanceMarks,
      result: {
        ...snapshot.result,
        presentCount,
        realizedCount,
        attendancePercent,
        status: resultStatus(policy, snapshot.result.gradePercent, attendancePercent),
      },
    };
  }

  async recognitionResult(
    context: TokenData,
    journeyId: string,
    recognition: FullRecognitionResult
  ) {
    const {
      obligationId,
      destinationCeiling: ceiling,
      manualFinal: currentFinal,
    } = recognition;
    const policy = await this.boundPolicy(context, recognition.policyId);
    const gradePercent = AcademicDecimal.parse(currentFinal)
      .toRatio()
      .divide(AcademicDecimal.parse(ceiling).toRatio())
      .multiply(AcademicRatio.fromFraction(100n, 1n))
      .publish()
      .toString();
    const attendancePercent = recognition.finalAttendancePercent ?? null;
    return {
      journeyId,
      obligationId,
      sourceKind: 'full_recognition' as const,
      ceiling,
      currentFinal,
      gradePercent,
      attendancePercent,
      ...(attendancePercent !== null ? { attendanceStatus: 'calculated' as const } : {}),
      ...(attendancePercent === null && policy.requireAttendance
        ? { attendanceStatus: 'pending' as const }
        : {}),
      status: resultStatus(policy, gradePercent, attendancePercent),
    };
  }
}
