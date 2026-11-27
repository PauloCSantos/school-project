import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import { AcademicDecimal } from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import type {
  AcademicAttendanceQueryFacade,
  AcademicGradingQueryFacade,
  AcademicPolicy,
  AcademicRecoveryQueryFacade,
} from '@/modules/evaluation-note-attendance-management/application/public';
import {
  academicNotFound,
  type AcademicGradingStructureFacade,
  type AcademicOfferingScheduleFacade,
  type AcademicStructureOperations,
} from '@/modules/subject-curriculum-management/application/public';

type Query = Record<string, unknown>;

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
    private readonly recoveries: AcademicRecoveryQueryFacade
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
      const latest = new Map<string, (typeof attempts)[number]>();
      for (const attempt of attempts) {
        const previous = latest.get(attempt.obligationId);
        if (
          !previous ||
          attempt.state === 'active' ||
          (previous.state === 'ended' &&
            attempt.closure.recordedAt > previous.closure.recordedAt)
        )
          latest.set(attempt.obligationId, attempt);
      }
      const rows = await Promise.all(
        [...latest.values()]
          .sort((a, b) => a.obligationId.localeCompare(b.obligationId))
          .map(async attempt => {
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
            let status: 'pending' | 'approved' | 'failed' = 'pending';
            if (
              gradePercent !== null &&
              (!policy.requireAttendance || frequency.attendancePercent !== null)
            ) {
              const meetsGrade =
                !policy.requireGrade ||
                AcademicDecimal.parse(gradePercent).compare(
                  AcademicDecimal.parse(policy.minimumGradePercent!)
                ) >= 0;
              const meetsAttendance =
                !policy.requireAttendance ||
                AcademicDecimal.parse(frequency.attendancePercent!).compare(
                  AcademicDecimal.parse(policy.minimumAttendancePercent!)
                ) >= 0;
              status = meetsGrade && meetsAttendance ? 'approved' : 'failed';
            }
            return {
              journeyId: journeyId.toLowerCase(),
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
              status,
            };
          })
      );
      return this.page(rows, query, [
        context.masterId,
        context.role,
        context.email,
        'current-results',
        journeyId.toLowerCase(),
      ]);
    });
  }
}
