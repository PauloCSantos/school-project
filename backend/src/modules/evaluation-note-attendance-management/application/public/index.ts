import type { FunctionCalledEnum as Action } from '@/modules/@shared/enums/enums';
import type { ConcludedCorrectionsService } from '../services/concluded-corrections.service';
import type { AcademicPendingService } from '../services/academic-pending.service';
import type { AcademicGradingAttempt } from '@/modules/subject-curriculum-management/application/public';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { Weekday } from '@/modules/schedule-lesson-management/application/public';

export type EvaluationReference = {
  id: string;
  version: number;
  state: string;
  lessonId: string;
  teacherId: string;
  type: string;
  maxScore: number;
  assessedOn?: string;
  applicationStatus?: string;
};
export type GradeReference = {
  id: string;
  version: number;
  state: string;
  evaluationId: string;
  studentId: string;
  score: number;
};
export type AttendanceInput = {
  lessonId: string;
  studentId: string;
  occurredOn: string;
  weekday: Weekday;
  startTime: string;
  present: boolean;
};
export type AttendanceRecord = AttendanceInput & {
  id: string;
  version: number;
  state: string;
  realizedOccurrenceId?: string;
  student: { id: string; displayName: string | null };
};
/** Target individual attendance contract; a collective legacy facade is not an implementation. */
export interface AcademicRoutineFacade {
  listEvaluations(context: TokenData): Promise<EvaluationReference[]>;
  listGrades(context: TokenData): Promise<GradeReference[]>;
  listAttendance(context: TokenData): Promise<AttendanceRecord[]>;
  transferTeacher(
    context: TokenData,
    input: { lessonId: string; teacherId: string }
  ): Promise<void>;
}
export type { default as LegacyEvaluationFacade } from '../facade/interface/evaluation.interface';
export type { default as LegacyNoteFacade } from '../facade/interface/note.interface';

/** Narrow coordination surface implemented before the remaining routine operations. */
export type EvaluationTeacherTransferFacade = Pick<
  AcademicRoutineFacade,
  'transferTeacher'
>;

export type { AcademicRecoveryMode } from '../../domain/entity/academic-policy.entity';

export type AcademicPolicy = Readonly<{
  id: string;
  version: number;
  requireGrade: boolean;
  minimumGradePercent?: string;
  requireAttendance: boolean;
  minimumAttendancePercent?: string;
  recoveryMode: import('../../domain/entity/academic-policy.entity').AcademicRecoveryMode;
  createdAt: string;
}>;

/** An authorized coordinator can read the current policy or a bound historical record. */
export interface AcademicPolicyFacade {
  current(context: TokenData): Promise<AcademicPolicy>;
  get(context: TokenData, policyId: string): Promise<AcademicPolicy>;
}

export type AcademicAttemptEvaluationRequirement = Readonly<{
  evaluationId: string;
  status: 'required_pending' | 'required_recorded' | 'exempt';
}>;

/** The caller resolves the authorized attempt in the same read snapshot. */
export interface AcademicGradingQueryFacade {
  evaluationRequirements(
    context: TokenData,
    attempt: AcademicGradingAttempt
  ): Promise<AcademicAttemptEvaluationRequirement[]>;
  regularResult(
    context: TokenData,
    attempt: AcademicGradingAttempt,
    ceiling: string,
    policy: AcademicPolicy,
    frozenScores?: Readonly<Record<string, string>>
  ): Promise<AcademicRegularResult>;
}

export type AcademicIndividualGrade = Readonly<{
  id: string;
  version: number;
  state: string;
  evaluationId: string;
  studentId: string;
  score: number;
  exactScore?: string;
  attemptId?: string;
  student: Readonly<{ id: string; displayName: string | null }>;
}>;

/** The caller resolves the authorized attempt in the same write candidate. */
export interface AcademicIndividualGradeFacade {
  createIndividualGrade(
    context: TokenData,
    input: Readonly<{
      body: unknown;
      scoreLexeme: string;
      attempt: AcademicGradingAttempt;
    }>
  ): Promise<{ data: AcademicIndividualGrade; meta: { version: number } }>;
  deactivateIndividualGrade(
    context: TokenData,
    input: { gradeId: string; match: unknown; attempt: AcademicGradingAttempt }
  ): Promise<AcademicIndividualGrade>;
  correctIndividualGrade(
    context: TokenData,
    input: Readonly<{
      gradeId: string;
      score: string;
      reason?: string;
      match: unknown;
      attempt: AcademicGradingAttempt;
    }>
  ): Promise<{ data: AcademicIndividualGrade; meta: { version: number } }>;
}

export type AcademicDistribution = Readonly<{
  lessonId: string;
  gradeCeiling: string;
  regularMaximumTotal: string;
  complete: boolean;
  evaluations: readonly Readonly<{
    evaluationId: string;
    version: number;
    maximum: string;
  }>[];
  offerings: readonly Readonly<{
    offeringId: string;
    version: number;
    minimumGradePercent?: string;
    minimumAttendancePercent?: string;
  }>[];
}>;

export type LinkedEvaluationWrite = Readonly<{
  maxScoreLexeme?: string;
  ceiling: string;
  periods: readonly Readonly<{ startsOn: string; endsOn: string }>[];
  attempts: readonly AcademicGradingAttempt[];
  coveredEvaluationIds: readonly string[];
  now: string;
  requireOpen(): void;
}>;

type EvaluationCommandEnvelope = {
  data: { id: string; version: number; lessonId?: string };
  meta: { version: number };
};

export interface AcademicEvaluationRecordsFacade {
  get(kind: 'evaluation', context: TokenData, id: string): Promise<EvaluationCommandEnvelope>;
  create(
    kind: 'evaluation', context: TokenData, body: unknown, key: unknown,
    linked?: LinkedEvaluationWrite
  ): Promise<EvaluationCommandEnvelope>;
  patch(
    kind: 'evaluation', context: TokenData, id: string, body: unknown, match: unknown,
    linked?: LinkedEvaluationWrite
  ): Promise<EvaluationCommandEnvelope>;
  deactivate(
    kind: 'evaluation', context: TokenData, id: string, match: unknown,
    linked?: LinkedEvaluationWrite
  ): Promise<void>;
  authorizeEvaluationWrite(
    context: TokenData, action: Action.CREATE | Action.UPDATE | Action.DELETE,
    references: { id?: string; lesson?: string; teacher?: string }
  ): Promise<void>;
}

export interface AcademicDistributionRecordsFacade {
  distributionEvaluations(
    context: TokenData, lessonId: string, linked: boolean
  ): Promise<AcademicDistribution['evaluations']>;
  replaceDistributionMaxima(
    context: TokenData, lessonId: string, evaluations: AcademicDistribution['evaluations']
  ): Promise<void>;
}

type ExpectedGrade =
  | Readonly<{ kind: 'absent' }>
  | Readonly<{ kind: 'existing'; gradeId: string; version: number }>;

export type GradeBatchItem = Readonly<{
  studentId: string;
  attemptId: string;
  score: string;
  expected: ExpectedGrade;
}>;

export interface AcademicGradeBatchFacade {
  write(
    context: TokenData,
    evaluationId: string,
    items: readonly Readonly<{ item: GradeBatchItem; attempt: AcademicGradingAttempt }>[]
  ): Promise<AcademicIndividualGrade[]>;
}

export { academicMaximum, distribution } from '../services/academic-distribution.service';
export { parseGradeBatchItems } from '../services/academic-grade-batch.service';

export type AcademicRegularResult = Readonly<{
  attemptId: string;
  ceiling: string;
  regularFinal: string | null;
  gradePercent: string | null;
  pendingEvaluationIds: readonly string[];
  entryScoreMissing: boolean;
  localScores: Readonly<Record<string, string>>;
  policy: AcademicPolicy;
}>;

export type {
  AcademicOccurrenceParticipant,
  AcademicOccurrenceState,
  RealizedAcademicOccurrence,
} from '../../domain/entity/realized-academic-occurrence.entity';

export type AcademicOccurrenceRosterEntry = Readonly<{
  studentId: string;
  attemptId: string;
}> &
  (
    | Readonly<{ status: 'pending' }>
    | Readonly<{
        status: 'recorded';
        attendanceId: string;
        attendanceVersion: number;
        present: boolean;
      }>
  );

export type AcademicAttendanceResult = Readonly<{
  attendanceStatus: 'calculated' | 'pending' | 'not_assessable';
  attendancePercent: string | null;
  presentCount: number;
  realizedCount: number;
}>;

export interface AcademicAttendanceQueryFacade {
  attendanceResult(
    context: TokenData,
    attempt: AcademicGradingAttempt
  ): Promise<AcademicAttendanceResult>;
}

export interface AcademicRecoveryQueryFacade {
  current(context: TokenData, attempt: AcademicGradingAttempt, ceiling: string, frozenScores?: Readonly<Record<string, string>>): Promise<Readonly<{
    currentFinal: string;
    recoveryScore: string | null;
    gradePercent: string;
  }> | null>;
}

export type FullRecognitionResult = Readonly<{
  obligationId: string;
  version: number;
  destinationCeiling: string;
  manualFinal: string;
  finalAttendancePercent?: string;
  policyId: string;
}>;

/** The caller resolves and authorizes the journey in the same read snapshot. */
export interface AcademicRecognitionQueryFacade {
  listFullRecognitionResults(
    context: TokenData,
    journeyId: string
  ): Promise<readonly FullRecognitionResult[]>;
}

export type {
  ClosedOfferingResult,
  ClosedOfferingSnapshot,
  ClosedOfferingResultsGateway,
} from '../gateway/closed-offering-results.gateway';

export type { ConcludedCorrection } from '../gateway/concluded-corrections.gateway';
export { correctionInput, reversalInput, reversedTarget } from '../services/concluded-corrections.service';

export type ConcludedCorrectionsFacade = Pick<
  ConcludedCorrectionsService,
  'prepare' | 'list' | 'record' | 'authorizeReceiptTarget'
>;

export type AcademicOfferingPendingFacade = Pick<AcademicPendingService, 'scan'>;

export interface AcademicClosedResultsPublicationFacade {
  publishClosedResults(
    context: TokenData,
    offeringId: string,
    snapshots: readonly import('../gateway/closed-offering-results.gateway').ClosedOfferingSnapshot[]
  ): void;
}

export interface AcademicClosedResultsFacade {
  closedResult(
    context: TokenData,
    attempt: Pick<AcademicGradingAttempt, 'id' | 'offeringId' | 'studentId' | 'lessonId'>
  ): import('../gateway/closed-offering-results.gateway').ClosedOfferingResult | undefined;
}
