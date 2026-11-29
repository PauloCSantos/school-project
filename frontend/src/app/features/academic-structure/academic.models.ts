/** Manual counterparts of the selected canonical Subject/Curriculum schemas. */
export type Kind = 'subjects' | 'curricula';
export type Subject = {
  id: string;
  name: string;
  description: string;
  gradeCeiling?: string;
  state: 'active' | 'inactive' | 'pending';
  version: number;
};
export type Curriculum = {
  id: string;
  name: string;
  yearsToComplete: number;
  subjectIds: string[];
  academicStructureId?: string;
  state: 'active' | 'inactive' | 'pending';
  version: number;
};
export type RecordData = Subject | Curriculum;
export type SubjectWrite = { name: string; description: string; gradeCeiling?: string };
export type SubjectPatch = Partial<SubjectWrite>;
export type CurriculumWrite = { name: string; yearsToComplete: number; subjectIds?: string[] };
export type CurriculumPatch = Partial<Pick<CurriculumWrite, 'name' | 'yearsToComplete'>>;
export type Write = SubjectWrite | CurriculumWrite;
export type Patch = SubjectPatch | CurriculumPatch;
export type Envelope<T> = { data: T; meta: { version: number } };
export type Page<T> = { data: T[]; page: { next: string | null } };

export type ShiftWrite = { name: string; startMinute: number; endMinute: number };
export type Shift = ShiftWrite & { id: string; version: number; frozen: boolean };
export type PolicyWrite = {
  requireGrade: boolean;
  requireAttendance: boolean;
  minimumGradePercent?: string;
  minimumAttendancePercent?: string;
  recoveryMode: 'none' | 'replace_final' | 'replace_lowest';
};
export type Policy = PolicyWrite & { id: string; version: number; createdAt: string };
export type StructureWrite = {
  shiftId?: string;
  subjects: { subjectId: string; ordinal: number }[];
};
export type Structure = StructureWrite & {
  id: string;
  version: number;
  curriculumId: string;
  policyId?: string;
  readiness: 'partial' | 'ready';
  missingOrdinals: number[];
  shiftLocked: boolean;
};
export type ReadyCurriculum = {
  curriculumId: string;
  name: string;
  yearsToComplete: number;
  structureId: string;
  shiftId: string;
  readiness: 'ready';
};
export type OfferingWrite = {
  curriculumId: string;
  ordinal: number;
  calendar: { year: number; calendarPeriod: 1 | 2 };
  cohort: string;
  startsOn: string;
  endsOn: string;
};
export type OfferingSubject = { subjectId: string; subjectName: string; gradeCeiling: string };
export type Offering = OfferingWrite & {
  id: string;
  version: number;
  state: 'open' | 'concluded';
  policyId: string;
  shiftId: string;
  closedAt?: string;
  subjects: OfferingSubject[];
};
export type OfferingLesson = OfferingSubject & {
  offeringId: string;
  lessonId: string;
  lessonName: string;
  lessonVersion: number;
};
export const weekdays = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;
export type OfferingLessonWrite = {
  lessonVersion: number;
  initialSchedule?: {
    teacherId: string;
    durationMinutes: number;
    meetings: {
      weekday: (typeof weekdays)[number];
      startMinute: number;
      endMinute: number;
      meetingId?: string;
    }[];
  };
};

export type CatalogOperation =
  | 'createAcademicShift'
  | 'updateUnusedAcademicShift'
  | 'createAcademicPolicy'
  | 'configureAcademicStructure'
  | 'createAcademicOffering'
  | 'associateAcademicOfferingLesson';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const civilDate = /^\d{4}-\d{2}-\d{2}$/;
export const academicPercentagePattern = /^(?:100(?:\.0{1,12})?|(?:0|[1-9]\d?)(?:\.\d{1,12})?)$/;
export const gradeCeilingPattern = /^(?!0(?:\.0{1,2})?$)(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function matches(value: unknown, pattern: RegExp): boolean {
  return typeof value === 'string' && pattern.test(value);
}

function integerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validCatalogResult(
  operation: CatalogOperation,
  data: unknown,
  targetId?: string,
): data is { id: string; version: number } {
  if (!isRecord(data) || !matches(data['id'], uuid) ||
      !integerIn(data['version'], 1, Number.MAX_SAFE_INTEGER)) return false;
  switch (operation) {
    case 'createAcademicShift':
    case 'updateUnusedAcademicShift':
      return (targetId === undefined || data['id'] === targetId) &&
        nonEmpty(data['name']) && typeof data['frozen'] === 'boolean' &&
        integerIn(data['startMinute'], 0, 1439) && integerIn(data['endMinute'], 1, 1440) &&
        data['startMinute'] < data['endMinute'];
    case 'createAcademicPolicy':
      return typeof data['requireGrade'] === 'boolean' &&
        typeof data['requireAttendance'] === 'boolean' &&
        (data['requireGrade'] ? matches(data['minimumGradePercent'], academicPercentagePattern) :
          data['minimumGradePercent'] === undefined) &&
        (data['requireAttendance'] ? matches(data['minimumAttendancePercent'], academicPercentagePattern) :
          data['minimumAttendancePercent'] === undefined) &&
        ['none', 'replace_final', 'replace_lowest'].some((mode) => mode === data['recoveryMode']) &&
        typeof data['createdAt'] === 'string' && Number.isFinite(Date.parse(data['createdAt']));
    case 'configureAcademicStructure':
      return data['curriculumId'] === targetId && matches(data['curriculumId'], uuid) &&
        (data['shiftId'] === undefined || matches(data['shiftId'], uuid)) &&
        (data['policyId'] === undefined || matches(data['policyId'], uuid)) &&
        (data['readiness'] === 'ready' || data['readiness'] === 'partial') &&
        typeof data['shiftLocked'] === 'boolean' &&
        Array.isArray(data['missingOrdinals']) &&
        data['missingOrdinals'].every((ordinal) => integerIn(ordinal, 1, 40)) &&
        Array.isArray(data['subjects']) && data['subjects'].every((row: unknown) =>
          isRecord(row) && matches(row['subjectId'], uuid) && integerIn(row['ordinal'], 1, 40));
    case 'createAcademicOffering':
    case 'associateAcademicOfferingLesson':
      return isOffering(data) &&
        (operation === 'createAcademicOffering' ? data.curriculumId : data.id) === targetId;
  }
}

export function isOffering(value: unknown): value is Offering {
  if (!isRecord(value) || !matches(value['id'], uuid) ||
      !integerIn(value['version'], 1, Number.MAX_SAFE_INTEGER)) return false;
  const calendar = value['calendar'];
  return matches(value['curriculumId'], uuid) &&
    matches(value['shiftId'], uuid) && matches(value['policyId'], uuid) &&
    integerIn(value['ordinal'], 1, 40) && isRecord(calendar) &&
    integerIn(calendar['year'], 1, 9999) &&
    (calendar['calendarPeriod'] === 1 || calendar['calendarPeriod'] === 2) &&
    nonEmpty(value['cohort']) && matches(value['startsOn'], civilDate) &&
    matches(value['endsOn'], civilDate) &&
    (value['state'] === 'open' || value['state'] === 'concluded') &&
    Array.isArray(value['subjects']) && value['subjects'].length > 0 &&
    value['subjects'].every((row: unknown) => isRecord(row) &&
      matches(row['subjectId'], uuid) && nonEmpty(row['subjectName']) &&
      matches(row['gradeCeiling'], gradeCeilingPattern));
}
