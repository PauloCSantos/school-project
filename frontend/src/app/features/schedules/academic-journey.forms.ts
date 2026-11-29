import { AbstractControl, FormControl, FormGroup, Validators } from '@angular/forms';

const civilDate = (control: AbstractControl<string>) => {
  const value = control.value;
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return { civilDate: true };
  const utc = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(utc.getTime()) && utc.toISOString().slice(0, 10) === value
    ? null
    : { civilDate: true };
};
const date = (required = true) =>
  new FormControl('', {
    nonNullable: true,
    validators: required ? [Validators.required, civilDate] : [civilDate],
  });
const id = () => new FormControl('', { nonNullable: true, validators: Validators.required });
export const academicReason = () =>
  new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.pattern(/\S/), Validators.maxLength(500)],
  });

export const journeyForm = () =>
  new FormGroup({
    studentId: id(),
    curriculumId: id(),
    enteredOn: date(),
  });
export const placementForm = () =>
  new FormGroup({
    baseDate: date(),
    baseOrdinal: new FormControl<number | null>(null, [
      Validators.required,
      Validators.min(1),
      Validators.max(40),
      Validators.pattern(/^\d+$/),
    ]),
    reason: academicReason(),
  });
export const participationForm = () =>
  new FormGroup({
    participationFrom: date(),
    participationTo: date(false),
    localEvaluationIds: new FormControl<string[]>([], { nonNullable: true }),
    coveredEvaluationIds: new FormControl<string[]>([], { nonNullable: true }),
  });
export const additionsForm = () =>
  new FormGroup({
    journeyIds: new FormControl<string[]>([], {
      nonNullable: true,
      validators: Validators.required,
    }),
    subjectId: id(),
    ordinal: new FormControl<number | null>(null, [
      Validators.required,
      Validators.min(1),
      Validators.max(40),
      Validators.pattern(/^\d+$/),
    ]),
    reason: academicReason(),
  });
