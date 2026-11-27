import { FormArray, FormControl, FormGroup, Validators } from '@angular/forms';
import { AcademicDistributionItem, AcademicOccurrenceState, EvaluationApplicationStatus } from './academic-records.models';

const text = (value = '') => new FormControl(value, { nonNullable: true });
const required = (value = '') =>
  new FormControl(value, { nonNullable: true, validators: Validators.required });

export function evaluationForm() {
  return new FormGroup({
    lessonId: required(),
    type: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    maxScore: new FormControl<number | null>(null, [
      Validators.required,
      Validators.min(Number.MIN_VALUE),
    ]),
    applicationStatus: new FormControl<EvaluationApplicationStatus | ''>('', {
      nonNullable: true,
    }),
    assessedOn: text(),
    appliedAt: text(),
  });
}

export function gradeForm() {
  return new FormGroup({
    evaluationId: required(),
    studentId: required(),
    attemptId: text(),
    linkedScore: text(),
    score: new FormControl<number | null>(null, [Validators.required, Validators.min(0)]),
    reason: new FormControl('', { nonNullable: true, validators: Validators.maxLength(500) }),
  });
}

export function distributionForm(items: readonly AcademicDistributionItem[] = []) {
  return new FormArray(
    items.map((item) =>
      new FormGroup({
        evaluationId: required(item.evaluationId),
        version: new FormControl(item.version, { nonNullable: true }),
        maximum: required(item.maximum),
      }),
    ),
  );
}

export function gradeBatchItemForm(studentId: string, attemptId: string, score = '') {
  return new FormGroup({
    studentId: required(studentId),
    attemptId: required(attemptId),
    score: text(score),
  });
}

export function gradeBatchForm() {
  return new FormGroup({
    evaluationId: required(),
    items: new FormArray<ReturnType<typeof gradeBatchItemForm>>([]),
  });
}

export function occurrenceForm() {
  return new FormGroup({
    occurredOn: required(),
    meetingId: required(),
    state: new FormControl<AcademicOccurrenceState>('realized', { nonNullable: true }),
  });
}

export function occurrenceStateForm() {
  return new FormGroup({
    state: new FormControl<AcademicOccurrenceState>('cancelled', { nonNullable: true }),
    reason: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(500)],
    }),
  });
}

export function validCivilDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validApplicationInstant(value: string, civilDate: string): boolean {
  return (
    validCivilDate(civilDate) &&
    value.slice(0, 10) === civilDate &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.test(value) &&
    !value.endsWith('-00:00') &&
    Number.isFinite(Date.parse(value))
  );
}

export function academicDecimal(value: string): string | null {
  const normalized = value.trim().replace(',', '.');
  return /^(0|[1-9]\d{0,11})(\.\d{1,12})?$/.test(normalized) ? normalized : null;
}

export function academicScaleMaximum(value: string): string | null {
  const decimal = academicDecimal(value);
  if (decimal === null || !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(decimal)) return null;
  return decimalUnits(decimal) > 0n ? decimal : null;
}

export function compareAcademicDecimals(first: string, second: string): number | null {
  const a = academicDecimal(first);
  const b = academicDecimal(second);
  if (a === null || b === null) return null;
  const left = decimalUnits(a);
  const right = decimalUnits(b);
  return left === right ? 0 : left < right ? -1 : 1;
}

const unitsPerCent = 10n ** 10n;

function decimalUnits(value: string): bigint {
  const [integer, fraction = ''] = value.split('.');
  return BigInt(integer + fraction.padEnd(12, '0'));
}

function halfUp(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  return (numerator % denominator) * 2n >= denominator ? quotient + 1n : quotient;
}

export function academicDecimalCents(value: string): bigint | null {
  const decimal = academicDecimal(value);
  return decimal === null ? null : halfUp(decimalUnits(decimal), unitsPerCent);
}

export function formatAcademicCents(cents: bigint): string {
  return (cents / 100n).toString() + '.' + (cents % 100n).toString().padStart(2, '0');
}

export function previewConvertedGrade(
  score: string,
  oldMaximum: string,
  newMaximum: string,
): string | null {
  const current = academicDecimal(score);
  const before = academicScaleMaximum(oldMaximum);
  const after = academicScaleMaximum(newMaximum);
  if (current === null || before === null || after === null) return null;
  const cents =
    halfUp(decimalUnits(current) * decimalUnits(after), decimalUnits(before) * unitsPerCent);
  return formatAcademicCents(cents);
}
