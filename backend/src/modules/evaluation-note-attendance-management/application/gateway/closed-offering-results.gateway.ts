import type { AcademicAttendanceResult } from '../public';

/** Frozen academic projection and the original inputs used to calculate it. */
export type ClosedOfferingResult = AcademicAttendanceResult & {
  journeyId: string;
  obligationId: string;
  attemptId: string;
  sourceKind: 'local' | 'partial_entry';
  ceiling: string;
  regularFinal: string | null;
  currentFinal: string | null;
  gradePercent: string | null;
  recoveryScore?: string | null;
  status: 'pending' | 'approved' | 'failed';
};

export type ClosedOfferingSnapshot = {
  result: ClosedOfferingResult;
  policyId: string;
  lessonId: string;
  studentId: string;
  localScores: Readonly<Record<string, string>>;
  attendanceMarks: readonly { id: string; occurrenceId: string; present: boolean }[];
};

export interface ClosedOfferingResultsGateway {
  find(
    schoolId: string,
    offeringId: string,
    attemptId: string
  ): ClosedOfferingSnapshot | undefined;
  list(schoolId: string, offeringId: string): readonly ClosedOfferingSnapshot[];
  save(schoolId: string, offeringId: string, snapshot: ClosedOfferingSnapshot): void;
}
