import { FormControl, FormGroup, Validators } from '@angular/forms';
import { academicDecimal, compareAcademicDecimals } from '../../shared/academic-decimal';
import type {
  AttendanceOccurrence,
  Grade,
  ConcludedCorrectionWrite,
} from './academic-records.models';

export function correctionForm() {
  return new FormGroup({
    reason: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/\S/), Validators.maxLength(500)],
    }),
    score: new FormControl('', { nonNullable: true }),
    presence: new FormControl<'present' | 'absent' | ''>('', { nonNullable: true }),
    side: new FormControl<'before' | 'after' | ''>('', { nonNullable: true }),
  });
}

export type CorrectionDraft = ReturnType<ReturnType<typeof correctionForm>['getRawValue']>;

export function correctionBaseline(record?: Grade | AttendanceOccurrence): CorrectionDraft {
  return {
    reason: '',
    score: record && 'score' in record ? record.exactScore ?? String(record.score) : '',
    presence: record && 'present' in record ? record.present ? 'present' : 'absent' : '',
    side: '',
  };
}

export function correctionWrite(
  form: ReturnType<typeof correctionForm>,
  record: Grade | AttendanceOccurrence,
  maximum?: string,
): ConcludedCorrectionWrite | null {
  if (form.invalid) return null;
  const { reason, score: input, presence } = form.getRawValue();
  if ('score' in record) {
    const score = academicDecimal(input);
    if (score === null || !maximum || compareAcademicDecimals(score, maximum) === 1) return null;
    return {
      reason: reason.trim(),
      target: { kind: 'grade', gradeId: record.id, version: record.version, score },
    };
  }
  if (!presence) return null;
  return {
    reason: reason.trim(),
    target: {
      kind: 'attendance',
      attendanceId: record.id,
      version: record.version,
      present: presence === 'present',
    },
  };
}
