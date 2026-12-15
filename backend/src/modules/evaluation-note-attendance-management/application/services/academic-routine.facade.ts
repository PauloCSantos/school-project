import type { AcademicGradingAttempt } from '@/modules/subject-curriculum-management/application/public';
import {
  AcademicDecimal,
  AcademicRatio,
} from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import type { AcademicRecognitionGateway } from '../gateway/academic-recognition.gateway';
import {
  publishFinalWithinCeiling,
  type RecoveryContribution,
} from './academic-recovery-calculation';
import { isRequiredAfterWithdrawal } from '../../domain/entity/evaluation-application';
import type {
  AcademicGradingFactsGateway,
  AcademicResultsGateway,
  GradingEvaluation,
} from '../gateway/academic-results.gateway';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type {
  AcademicAttemptEvaluationRequirement,
  AcademicClosedResultsFacade,
  AcademicClosedResultsPublicationFacade,
  ClosedOfferingSnapshot,
  ClosedOfferingResultsGateway,
  AcademicGradingQueryFacade,
  AcademicRoutineFacade,
  AcademicPolicy,
  AcademicRegularResult,
  EvaluationReference,
  GradeReference,
  AttendanceRecord,
  EvaluationTeacherTransferFacade,
} from '../public';
import type {
  AcademicRoutineQueryFacade,
  AttendanceOccurrenceQuery,
} from '../academic-query.public';
import type { AcademicRecordsService } from './academic-records.service';
import type { Weekday } from '@/modules/schedule-lesson-management/application/public';

/** Routine exposes complete authorized DTO sets; persistence and entities stay private. */
export class AcademicRoutineService
  implements AcademicRoutineFacade, AcademicRoutineQueryFacade, AcademicClosedResultsFacade, AcademicClosedResultsPublicationFacade
{
  constructor(
    private readonly records: AcademicRecordsService,
    private readonly transfers: EvaluationTeacherTransferFacade,
    private readonly closedResults?: ClosedOfferingResultsGateway
  ) {}
  publishClosedResults(
    context: TokenData,
    offeringId: string,
    snapshots: readonly ClosedOfferingSnapshot[]
  ): void {
    if (!this.closedResults) throw new Error('Closed results are not configured');
    for (const snapshot of snapshots)
      this.closedResults.save(context.masterId, offeringId, snapshot);
  }

  closedResult(
    context: TokenData,
    attempt: Pick<AcademicGradingAttempt, 'id' | 'offeringId' | 'studentId' | 'lessonId'>
  ) {
    const snapshot = this.closedResults?.find(context.masterId, attempt.offeringId, attempt.id);
    return snapshot?.studentId === attempt.studentId && snapshot.lessonId === attempt.lessonId
      ? snapshot.result
      : undefined;
  }

  countAttendanceOccurrences(
    context: TokenData,
    input: AttendanceOccurrenceQuery
  ): Promise<number> {
    return this.records.countAttendanceOccurrences(context, input);
  }
  async listEvaluations(context: TokenData): Promise<EvaluationReference[]> {
    return (await this.records.all('evaluation', context)).map(row => ({
      id: row.id,
      version: row.version,
      state: row.state,
      lessonId: row.lessonId!,
      teacherId: row.teacherId!,
      type: row.type!,
      maxScore: row.maxScore!,
      assessedOn: row.assessedOn,
      applicationStatus: row.applicationStatus,
    }));
  }
  async listGrades(context: TokenData): Promise<GradeReference[]> {
    return (await this.records.all('note', context)).map(row => ({
      id: row.id,
      version: row.version,
      state: row.state,
      evaluationId: row.evaluationId!,
      studentId: row.studentId!,
      score: row.score!,
    }));
  }
  async listAttendance(context: TokenData): Promise<AttendanceRecord[]> {
    return (await this.records.all('attendance', context)).map(row => ({
      id: row.id,
      version: row.version,
      state: row.state,
      lessonId: row.lessonId!,
      studentId: row.studentId!,
      student: row.student!,
      occurredOn: row.occurredOn!,
      weekday: row.weekday! as Weekday,
      startTime: row.startTime!,
      present: row.present!,
      ...(row.realizedOccurrenceId ? { realizedOccurrenceId: row.realizedOccurrenceId } : {}),
    }));
  }
  transferTeacher(
    context: TokenData,
    input: { lessonId: string; teacherId: string }
  ): Promise<void> {
    return this.transfers.transferTeacher(context, input);
  }
}

/** Uses the caller's authorized attempt and the Routine module's grading facts. */
export class AcademicGradingQueryService implements AcademicGradingQueryFacade {
  constructor(
    private readonly facts: AcademicGradingFactsGateway,
    private readonly results: AcademicResultsGateway,
    private readonly entries: Pick<AcademicRecognitionGateway, 'currentEntryScore'>
  ) {}

  async regularResult(
    context: TokenData,
    attempt: AcademicGradingAttempt,
    ceiling: string,
    policy: AcademicPolicy,
    frozenScores?: Readonly<Record<string, string>>
  ): Promise<AcademicRegularResult> {
    const { evaluations, localGrades } = await this.gradingSnapshot(context, attempt, frozenScores);
    const pendingEvaluationIds: string[] = [];
    const localScores: Record<string, string> = {};
    let total = AcademicRatio.fromFraction(0n, 1n);
    for (const { evaluationId, score } of localGrades) {
      if (!score) pendingEvaluationIds.push(evaluationId);
      else {
        localScores[evaluationId] = score.toString();
        total = total.add(score.publish().toRatio());
      }
    }
    const origin = this.originContributions(context, attempt, evaluations);
    const complete =
      origin !== null &&
      localGrades.length + origin.length > 0 &&
      pendingEvaluationIds.length === 0;
    if (origin) {
      for (const contribution of origin) total = total.add(contribution.points);
    }
    const maximum = AcademicDecimal.parse(ceiling);
    // Local notes are already published in cents. Rounding their sum with the
    // exact origin total is equivalent to publishing the origin segment once.
    const regularFinal = complete ? publishFinalWithinCeiling(total, maximum) : null;
    const percentage = regularFinal
      ?.toRatio()
      .divide(maximum.toRatio())
      .multiply(AcademicRatio.fromFraction(100n, 1n));
    return {
      attemptId: attempt.id,
      ceiling,
      regularFinal: regularFinal?.toString() ?? null,
      gradePercent: percentage?.publish().toString() ?? null,
      pendingEvaluationIds,
      entryScoreMissing: origin === null,
      localScores,
      policy,
    };
  }

  async recoverySnapshot(context: TokenData, attempt: AcademicGradingAttempt, frozenScores?: Readonly<Record<string, string>>) {
    const { evaluations, localGrades } = await this.gradingSnapshot(context, attempt, frozenScores);
    const versions = evaluations.map(row => ({ resourceId: row.id, version: row.version }));
    const origin = this.originContributions(context, attempt, evaluations);
    if (!origin || localGrades.length + origin.length === 0)
      return { versions, contributions: null };

    const maxima = new Map(evaluations.map(row => [row.id, row.exactMaximum]));
    const contributions: RecoveryContribution[] = [];
    for (const { evaluationId, score } of localGrades) {
      const maximum = maxima.get(evaluationId);
      if (!score || maximum === undefined) return { versions, contributions: null };
      const scale = AcademicDecimal.parse(maximum);
      if (scale.compare(AcademicDecimal.parse('0')) <= 0 || score.compare(scale) > 0)
        return { versions, contributions: null };
      contributions.push({
        evaluationId,
        maximum: scale,
        points: score.publish().toRatio(),
        exactPoints: score.toRatio(),
        source: 'local',
      });
    }
    return { versions, contributions: [...contributions, ...origin] };
  }

  private originContributions(
    context: TokenData,
    attempt: AcademicGradingAttempt,
    evaluations: readonly GradingEvaluation[]
  ): RecoveryContribution[] | null {
    if (!attempt.hasEntryCoverage) return [];

    const entry = this.entries.currentEntryScore(context.masterId, attempt.id);
    const covered = new Set(attempt.coveredEvaluationIds);
    const prior = new Set(
      evaluations
        .filter(
          row => row.applicationStatus === 'applied' && row.assessedOn < attempt.participationFrom
        )
        .map(row => row.id)
    );
    if (
      !entry ||
      entry.coveredEvaluations.length !== covered.size ||
      entry.coveredEvaluations.some(row => !covered.has(row.evaluationId) || !prior.has(row.evaluationId))
    )
      return null;

    const ratio = AcademicDecimal.parse(entry.score)
      .toRatio()
      .divide(AcademicDecimal.parse(entry.maximum).toRatio());
    return entry.coveredEvaluations.map(row => {
      const maximum = AcademicDecimal.parse(row.maximum);
      const exactPoints = maximum.toRatio().multiply(ratio);
      return {
        evaluationId: row.evaluationId,
        maximum,
        points: exactPoints,
        exactPoints,
        source: 'origin',
      };
    });
  }

  private async gradingSnapshot(context: TokenData, attempt: AcademicGradingAttempt, frozenScores?: Readonly<Record<string, string>>) {
    const facts = await this.facts.readGradingFacts(
      context.masterId,
      attempt.lessonId,
      attempt.studentId
    );
    if (frozenScores) {
      return {
        evaluations: facts.evaluations,
        localGrades: Object.entries(frozenScores).map(([evaluationId, score]) => ({
          evaluationId,
          score: AcademicDecimal.parse(score),
        })),
      };
    }
    const exempt = new Set(
      this.requirements(context, attempt, facts)
        .filter(row => row.status === 'exempt')
        .map(row => row.evaluationId)
    );
    const covered = new Set(attempt.coveredEvaluationIds);
    const selected = new Set(attempt.localEvaluationIds);
    const candidates = attempt.state === 'active'
      ? facts.evaluations.filter(row => !attempt.explicitEvaluationSelection || selected.has(row.id))
          .map(row => row.id)
      : attempt.localEvaluationIds;
    const localGrades = candidates.filter(id => !exempt.has(id) && !covered.has(id)).map(evaluationId => {
      const reference = this.results.gradeForObligation({
        organizationId: context.masterId,
        obligationId: attempt.obligationId,
        studentId: attempt.studentId,
        evaluationId,
      });
      const grade = facts.grades.find(row => row.evaluationId === evaluationId &&
        (row.attemptId === attempt.id || row.id === reference));
      const score = grade?.exactScore === undefined
        ? undefined
        : AcademicDecimal.parse(grade.exactScore);
      return { evaluationId, score };
    });
    return { evaluations: facts.evaluations, localGrades };
  }

  async evaluationRequirements(
    context: TokenData,
    attempt: AcademicGradingAttempt
  ): Promise<AcademicAttemptEvaluationRequirement[]> {
    if (attempt.state === 'active' || !attempt.localEvaluationIds.length) return [];

    const facts = await this.facts.readGradingFacts(
      context.masterId,
      attempt.lessonId,
      attempt.studentId
    );
    return this.requirements(context, attempt, facts);
  }

  private requirements(
    context: TokenData,
    attempt: AcademicGradingAttempt,
    facts: Awaited<ReturnType<AcademicGradingFactsGateway['readGradingFacts']>>
  ): AcademicAttemptEvaluationRequirement[] {
    if (attempt.state === 'active' || !attempt.localEvaluationIds.length) return [];
    const evaluations = new Map(facts.evaluations.map(item => [item.id, item]));

    return [...new Set(attempt.localEvaluationIds)].sort().map(evaluationId => {
      const evaluation = evaluations.get(evaluationId);
      if (
        evaluation?.applicationStatus !== 'applied' ||
        !isRequiredAfterWithdrawal(
          evaluation,
          attempt.participationFrom,
          attempt.closure.effectiveThrough,
          attempt.closure.recordedAt
        )
      ) {
        return { evaluationId, status: 'exempt' };
      }

      const referencedGradeId = this.results.gradeForObligation({
        organizationId: context.masterId,
        obligationId: attempt.obligationId,
        studentId: attempt.studentId,
        evaluationId,
      });
      const recorded = facts.grades.some(
        grade =>
          grade.studentId === attempt.studentId &&
          grade.evaluationId === evaluationId &&
          (grade.attemptId === attempt.id || grade.id === referencedGradeId)
      );

      return {
        evaluationId,
        status: recorded ? 'required_recorded' : 'required_pending',
      };
    });
  }
}
