export type ResultObligationReference = Readonly<{
  organizationId: string;
  obligationId: string;
  studentId: string;
  evaluationId: string;
  gradeId: string;
}>;

export interface AcademicResultsGateway {
  gradeForObligation(
    scope: Omit<ResultObligationReference, 'gradeId'>
  ): string | undefined;
  saveGradeReference(reference: ResultObligationReference): void;
}

export type GradingEvaluation = Readonly<{ id: string; version: number; exactMaximum?: string }> &
  (
    | Readonly<{ applicationStatus: 'applied'; assessedOn: string; appliedAt: string }>
    | Readonly<{ applicationStatus: 'planned' | 'legacy' }>
  );

export type CurrentAcademicGradeReference = Readonly<{
  id: string;
  evaluationId: string;
  studentId: string;
  attemptId?: string;
  exactScore?: string;
}>;

export interface AcademicGradingFactsGateway {
  readGradingFacts(
    organizationId: string,
    lessonId: string,
    studentId: string
  ): Promise<{
    evaluations: readonly GradingEvaluation[];
    grades: readonly CurrentAcademicGradeReference[];
  }>;
}
