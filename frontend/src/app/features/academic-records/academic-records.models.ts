import { academicDecimal } from '../../shared/academic-decimal';
import { DisplayReference } from '../users';

export type Kind = 'evaluations' | 'grades' | 'attendance-occurrences';
type Resource = { id: string; version: number; state: 'active' | 'inactive' };
export type EvaluationApplicationStatus = 'planned' | 'applied';
export type EvaluationApplication = {
  assessedOn?: string;
  applicationStatus?: EvaluationApplicationStatus;
  appliedAt?: string;
};
export type EvaluationWrite = EvaluationApplication & {
  lessonId: string;
  teacherId: string;
  type: string;
  maxScore: number;
};
export type EvaluationPatch = Partial<EvaluationWrite>;
export type Evaluation = Resource & EvaluationWrite & {
  teacher: DisplayReference;
  exactMaxScore?: string;
};
export type GradeWrite = {
  evaluationId: string;
  studentId: string;
  score: number;
  attemptId?: string;
};
export type GradePatch = { score: number; reason?: string; attemptId?: string };
export type Grade = Resource & GradeWrite & {
  student: DisplayReference;
  exactScore?: string;
};
export type AttendanceWrite = {
  lessonId: string;
  studentId: string;
  occurredOn: string;
  weekday: string;
  startTime: string;
  present: boolean;
  realizedOccurrenceId?: string;
};
export type AttendancePatch = Partial<
  Pick<AttendanceWrite, 'occurredOn' | 'weekday' | 'startTime' | 'present'>
>;
export type AttendanceOccurrence = Resource & AttendanceWrite & { student: DisplayReference };
export type Records = {
  evaluations: Evaluation;
  grades: Grade;
  'attendance-occurrences': AttendanceOccurrence;
};
export type Writes = {
  evaluations: EvaluationWrite;
  grades: GradeWrite;
  'attendance-occurrences': AttendanceWrite;
};
export type Patches = {
  evaluations: EvaluationPatch;
  grades: GradePatch;
  'attendance-occurrences': AttendancePatch;
};
export type AcademicRecord = Records[Kind];
export type Envelope<T> = { data: T; meta: { version: number } };
export const isEvaluation = (x: AcademicRecord): x is Evaluation => 'maxScore' in x;
export const isGrade = (x: AcademicRecord): x is Grade => 'score' in x;
export const isAttendance = (x: AcademicRecord): x is AttendanceOccurrence => 'present' in x;

export type AcademicVersion = { resourceId: string; version: number };
export type AcademicDistributionItem = { evaluationId: string; version: number; maximum: string };
export type AcademicDistributionWrite = {
  evaluations: AcademicDistributionItem[];
  offeringVersions: AcademicVersion[];
};
export type AcademicDistribution = {
  lessonId: string;
  gradeCeiling: string;
  regularMaximumTotal: string;
  complete: boolean;
  evaluations: AcademicDistributionItem[];
  offerings?: {
    offeringId: string;
    version: number;
    minimumGradePercent?: string;
    minimumAttendancePercent?: string;
  }[];
};

export type AcademicGradeBatchItem = {
  studentId: string;
  attemptId: string;
  score: string;
  expected: { kind: 'absent' } | { kind: 'existing'; gradeId: string; version: number };
};
export type AcademicGradeBatchWrite = {
  items: AcademicGradeBatchItem[];
  lessonVersion: number;
  offeringVersions: AcademicVersion[];
};
export type AcademicGradeBatchResult = {
  evaluationId: string;
  grades: Grade[];
  receiptId: string;
};

export type AcademicAttemptEvaluationRequirement = {
  evaluationId: string;
  status: 'required_pending' | 'required_recorded' | 'exempt';
};
export type AcademicRecoveryWrite = {
  attemptId: string;
  attemptVersion: number;
  maximum: string;
  score: string;
  evaluationVersions: AcademicVersion[];
};
export type AcademicRecovery = {
  id: string;
  version: number;
  attemptId: string;
  mode: 'replace_final' | 'replace_lowest';
  maximum: string;
  score: string;
  targetEvaluationId?: string;
  convertedScore: string;
  beforeFinal: string;
  currentFinal: string;
  applied: boolean;
  createdAt: string;
};

export type { AcademicResult } from '../../shared/academic-result';

export type AcademicOccurrenceState = 'realized' | 'cancelled';
export type AcademicOccurrenceWrite = {
  lessonId: string;
  lessonVersion: number;
  occurredOn: string;
  meetingId: string;
  state: AcademicOccurrenceState;
};
export type AcademicOccurrence = Omit<AcademicOccurrenceWrite, 'lessonVersion'> & {
  id: string;
  version: number;
  weekday: string;
  startMinute: number;
  endMinute: number;
  coverageVersion: number;
};
export type AcademicOccurrenceStateWrite = { state: AcademicOccurrenceState; reason: string };
export type AcademicRosterEntry = { studentId: string; attemptId: string } & (
  | { status: 'pending'; attendanceId?: never; attendanceVersion?: never; present?: never }
  | { status: 'recorded'; attendanceId: string; attendanceVersion: number; present: boolean }
);

export type OfferingPending = {
  code:
    | 'STRUCTURE_INCOMPLETE'
    | 'POLICY_MISSING'
    | 'DISTRIBUTION_INCOMPLETE'
    | 'GRADE_MISSING'
    | 'ENTRY_SCORE_MISSING'
    | 'ATTENDANCE_MISSING'
    | 'NO_REALIZED_OCCURRENCES'
    | 'RECOGNIZED_FREQUENCY_MISSING'
    | 'OFFERING_SUBJECT_UNOFFERED';
  resourceId: string;
  studentId?: string;
  message: string;
};
export type OfferingPendingSummary = {
  offeringId: string;
  pendingCount: number;
  canClose: boolean;
};
export type ConcludedCorrection = {
  id: string;
  version: number;
  offeringId: string;
  targetId: string;
  previousVersion: number;
  newVersion: number;
  reason: string;
  actorId: string;
  recordedAt: string;
  reversesId?: string;
} & (
  | { targetKind: 'grade'; before: string; after: string }
  | { targetKind: 'attendance'; before: boolean; after: boolean }
);
const resourceId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isResourceId = (value: unknown): value is string =>
  typeof value === 'string' && resourceId.test(value);
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function isAcademicTimestamp(value: unknown): value is string {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
    Number.isFinite(Date.parse(value));
}

function isWireDecimal(value: unknown): value is string {
  return typeof value === 'string' && academicDecimal(value) === value;
}

export function isConcludedCorrection(value: unknown): value is ConcludedCorrection {
  if (typeof value !== 'object' || value === null) return false;
  const event = value as Record<string, unknown>;
  if (!isResourceId(event['id']) || !isResourceId(event['offeringId']) ||
      !isResourceId(event['targetId']) || !isResourceId(event['actorId']) ||
      !isVersion(event['version']) || !isVersion(event['previousVersion']) ||
      !isVersion(event['newVersion']) || event['newVersion'] < event['previousVersion'] ||
      event['newVersion'] > event['previousVersion'] + 1 ||
      typeof event['reason'] !== 'string' || !event['reason'].trim() ||
      [...event['reason']].length > 500 || !isAcademicTimestamp(event['recordedAt']) ||
      (event['reversesId'] !== undefined && !isResourceId(event['reversesId']))) return false;
  return event['targetKind'] === 'grade'
    ? isWireDecimal(event['before']) && isWireDecimal(event['after'])
    : event['targetKind'] === 'attendance' &&
        typeof event['before'] === 'boolean' && typeof event['after'] === 'boolean';
}

export type ConcludedCorrectionWrite = {
  reason: string;
  target:
    | { kind: 'grade'; gradeId: string; version: number; score: string }
    | { kind: 'attendance'; attendanceId: string; version: number; present: boolean };
};
export type ConcludedReversalWrite = {
  historicalCorrectionId: string;
  targetVersion: number;
  valueSide: 'before' | 'after';
  reason: string;
};
