export type AcademicSource = Readonly<{
  institution: string;
  reference: string;
  evidence?: string;
}>;

export type AcademicExternalAssessment = Readonly<{
  label: string;
  score: string;
  maximum?: string;
}>;

/** Each revision preserves the original evidence and the historical destination scale. */
export type AcademicRecognition = Readonly<{
  id: string;
  version: number;
  journeyId: string;
  obligationId: string;
  source: AcademicSource;
  assessments?: readonly AcademicExternalAssessment[];
  originResult?: string;
  manualFinal: string;
  destinationCeiling: string;
  finalAttendancePercent?: string;
  reason: string;
  policyId: string;
  actorId: string;
  recordedAt: string;
}>;
