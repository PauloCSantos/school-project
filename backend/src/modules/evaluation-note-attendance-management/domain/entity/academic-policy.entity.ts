import { AcademicDecimal } from '@/modules/@shared/domain/value-object/academic-decimal.value-object';

export type AcademicRecoveryMode = 'none' | 'replace_final' | 'replace_lowest';

export type AcademicPolicyCriteria = {
  requireGrade: boolean;
  minimumGradePercent?: string;
  requireAttendance: boolean;
  minimumAttendancePercent?: string;
  recoveryMode: AcademicRecoveryMode;
};

const criteriaKeys = new Set([
  'requireGrade',
  'minimumGradePercent',
  'requireAttendance',
  'minimumAttendancePercent',
  'recoveryMode',
]);
const maximumPercent = AcademicDecimal.parse('100');

function recoveryMode(value: unknown): value is AcademicRecoveryMode {
  return value === 'none' || value === 'replace_final' || value === 'replace_lowest';
}

function percentage(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return AcademicDecimal.parse(value).compare(maximumPercent) <= 0;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

/** Configured minima retain their exact precision for later comparisons. */
export function parseAcademicPolicyCriteria(raw: unknown): AcademicPolicyCriteria | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const {
    requireGrade,
    minimumGradePercent,
    requireAttendance,
    minimumAttendancePercent,
  } = body;
  if (
    Object.keys(body).some(key => !criteriaKeys.has(key)) ||
    typeof requireGrade !== 'boolean' ||
    typeof requireAttendance !== 'boolean' ||
    !recoveryMode(body.recoveryMode)
  )
    return null;
  if (requireGrade ? !percentage(minimumGradePercent) : 'minimumGradePercent' in body)
    return null;
  if (
    requireAttendance
      ? !percentage(minimumAttendancePercent)
      : 'minimumAttendancePercent' in body
  )
    return null;

  return {
    requireGrade,
    requireAttendance,
    recoveryMode: body.recoveryMode,
    ...(typeof minimumGradePercent === 'string' ? { minimumGradePercent } : {}),
    ...(typeof minimumAttendancePercent === 'string' ? { minimumAttendancePercent } : {}),
  };
}
