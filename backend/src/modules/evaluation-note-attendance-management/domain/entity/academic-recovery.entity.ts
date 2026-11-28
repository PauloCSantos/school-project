import type { AcademicRecoveryMode } from './academic-policy.entity';

export type AcademicRecovery = Readonly<{
  id: string;
  version: number;
  attemptId: string;
  mode: Exclude<AcademicRecoveryMode, 'none'>;
  maximum: string;
  score: string;
  targetEvaluationId?: string;
  convertedScore: string;
  beforeFinal: string;
  currentFinal: string;
  applied: boolean;
  createdAt: string;
}>;

export type AcademicRecoveryRecord = AcademicRecovery & Readonly<{ actorId: string }>;
