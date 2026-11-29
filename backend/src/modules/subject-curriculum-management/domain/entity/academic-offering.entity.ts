export type AcademicCalendar = { year: number; calendarPeriod: 1 | 2 };

export type AcademicOfferingInput = Readonly<{
  curriculumId: string;
  ordinal: number;
  calendar: AcademicCalendar;
  cohort: string;
  startsOn: string;
  endsOn: string;
}>;

export type AcademicOfferingSubject = Readonly<{
  subjectId: string;
  subjectName: string;
  gradeCeiling: string;
}>;

export type AcademicOffering = AcademicOfferingInput & {
  id: string;
  version: number;
  policyId: string;
  shiftId: string;
  state: 'open' | 'concluded';
  closedAt?: string;
  subjects: AcademicOfferingSubject[];
};

export function sameOfferingPeriod(
  one: AcademicOfferingInput,
  other: AcademicOfferingInput
): boolean {
  return (
    one.curriculumId === other.curriculumId &&
    one.ordinal === other.ordinal &&
    one.calendar.year === other.calendar.year &&
    one.calendar.calendarPeriod === other.calendar.calendarPeriod &&
    one.cohort === other.cohort
  );
}
