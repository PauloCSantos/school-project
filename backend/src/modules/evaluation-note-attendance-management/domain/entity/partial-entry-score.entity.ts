import type { AcademicSource } from './academic-recognition.entity';

export type CoveredEntryEvaluation = Readonly<{
  evaluationId: string;
  version: number;
  maximum: string;
}>;

/** The exact origin score and maximum retain the unrounded ratio for recalculation. */
export type PartialEntryScore = Readonly<{
  id: string;
  version: number;
  attemptId: string;
  source: AcademicSource;
  score: string;
  maximum: string;
  coveredEvaluationIds: readonly string[];
  /** Historical maxima for equivalence and recovery, kept internal to Routine. */
  coveredEvaluations: readonly CoveredEntryEvaluation[];
  recognizedPoints: string;
  reason: string;
  actorId: string;
  recordedAt: string;
}>;
