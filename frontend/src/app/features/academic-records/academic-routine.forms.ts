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

export {
  academicDecimal,
  academicDecimalCents,
  academicScaleMaximum,
  compareAcademicDecimals,
  formatAcademicCents,
  previewConvertedGrade,
} from '../../shared/academic-decimal';
