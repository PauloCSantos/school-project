export type AcademicObligation = Readonly<{
  id: string;
  subjectId: string;
  subjectName: string;
  ordinal: number;
  gradeCeiling: string;
}>;

export type AcademicJourney = Readonly<{
  id: string;
  version: number;
  studentId: string;
  curriculumId: string;
  enteredOn: string;
  baseDate: string;
  baseOrdinal: number;
  currentOrdinal: number;
  status: 'ongoing' | 'completed';
  policyId: string;
}>;

export type AcademicJourneyRecord = Omit<AcademicJourney, 'currentOrdinal'> & {
  readonly shiftId: string;
  readonly obligations: readonly AcademicObligation[];
};

export type AcademicPlacement = Readonly<{
  id: string;
  version: number;
  journeyId: string;
  beforeDate: string;
  beforeOrdinal: number;
  baseDate: string;
  baseOrdinal: number;
  reason: string;
  actorId: string;
  recordedAt: string;
}>;

export type AcademicParticipation = Readonly<{
  participationFrom: string;
  participationTo?: string;
  localEvaluationIds: readonly string[];
  coveredEvaluationIds: readonly string[];
}>;

export type AcademicAttempt = AcademicParticipation &
  Readonly<{
    id: string;
    version: number;
    studentId: string;
    journeyId: string;
    obligationId: string;
    destinationCurriculumId: string;
    originCurriculumId: string;
    offeringId: string;
    lessonId: string;
  }> &
  Readonly<{ state: 'active' } | { state: 'ended'; endedOn: string }>;

export type AcademicAttemptRecord = AcademicAttempt &
  Readonly<{
    explicitEvaluationSelection?: boolean;
    closure?: Readonly<{
      actorId: string;
      recordedAt: string;
      effectiveThrough: string;
    }>;
  }>;

export type AcademicParticipationAdjustment = Readonly<{
  attemptId: string;
  version: number;
  before: AcademicParticipation;
  after: AcademicParticipation;
  reason: string;
  actorId: string;
  recordedAt: string;
}>;

export type AcademicJourneyAddition = Readonly<{
  id: string;
  curriculumId: string;
  reason: string;
  actorId: string;
  recordedAt: string;
  affected: ReadonlyArray<
    Readonly<{
      journeyId: string;
      journeyVersion: number;
      obligationIds: readonly string[];
    }>
  >;
}>;
