export type AcademicShift = {
  id: string;
  version: number;
  name: string;
  startMinute: number;
  endMinute: number;
  frozen: boolean;
};

export type AcademicCurriculumSubject = { subjectId: string; ordinal: number };

export type AcademicStructureDefinition = {
  id: string;
  curriculumId: string;
  shiftId?: string;
  policyId?: string;
  subjects: AcademicCurriculumSubject[];
  shiftLocked: boolean;
};

export type AcademicStructure = AcademicStructureDefinition & {
  version: number;
  readiness: 'partial' | 'ready';
  missingOrdinals: number[];
};

export function missingCurriculumOrdinals(
  yearsToComplete: number,
  subjects: readonly AcademicCurriculumSubject[]
): number[] {
  const covered = new Set(subjects.map(subject => subject.ordinal));
  return Array.from({ length: yearsToComplete * 2 }, (_, index) => index + 1).filter(
    ordinal => !covered.has(ordinal)
  );
}
