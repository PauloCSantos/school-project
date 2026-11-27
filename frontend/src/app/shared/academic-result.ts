export type AcademicResult = {
  journeyId: string;
  obligationId: string;
  attemptId?: string;
  sourceKind: 'local' | 'full_recognition' | 'partial_entry';
  ceiling: string;
  regularFinal?: string | null;
  currentFinal: string | null;
  recoveryScore?: string | null;
  gradePercent: string | null;
  attendancePercent: string | null;
  presentCount?: number;
  realizedCount?: number;
  status: 'pending' | 'approved' | 'failed';
  attendanceStatus?: 'calculated' | 'pending' | 'not_assessable';
};
