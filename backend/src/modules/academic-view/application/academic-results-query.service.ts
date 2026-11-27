import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  AcademicDecimal,
  AcademicRatio,
} from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import type {
  AcademicAttendanceQueryFacade,
  AcademicGradingQueryFacade,
  AcademicPolicy,
  AcademicRecoveryQueryFacade,
  AcademicRecognitionQueryFacade,
  FullRecognitionResult,
} from '@/modules/evaluation-note-attendance-management/application/public';
import {
  academicNotFound,
  type AcademicGradingStructureFacade,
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
  if (grade === null || (policy.requireAttendance && attendance === null))
    return 'pending';
  const meetsGrade =
    !policy.requireGrade ||
    AcademicDecimal.parse(grade).compare(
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
    private readonly structure: AcademicGradingStructureFacade,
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
    private readonly recognition: AcademicRecognitionQueryFacade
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
      const attempts = await this.structure.listGradingAttempts(context, journeyId);
      const journey = journeyId.toLowerCase();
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
        [...latest.values()].map(async attempt => {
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
            this.grading.regularResult(context, attempt, subject.gradeCeiling, policy),
            this.attendance.attendanceResult(context, attempt),
            this.recoveries.current(context, attempt, subject.gradeCeiling),
          ]);
          const gradePercent = recovery?.gradePercent ?? calculated.gradePercent;
          return {
            journeyId: journey,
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
            status: resultStatus(policy, gradePercent, frequency.attendancePercent),
          };
        })
      );
      const recognizedRows = await Promise.all(
        recognized.map(row => this.recognitionResult(context, journey, row))
      );
      const rows = [...localRows, ...recognizedRows].sort((a, b) =>
        a.obligationId.localeCompare(b.obligationId)
      );
      return this.page(rows, query, [
        context.masterId,
        context.role,
        context.email,
        'current-results',
        journey,
      ]);
    });
  }

  private async recognitionResult(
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
