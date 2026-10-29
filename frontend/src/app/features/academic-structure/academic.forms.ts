import { FormControl, FormGroup, ValidatorFn, Validators } from '@angular/forms';

const nonBlank: ValidatorFn = (control) =>
  typeof control.value === 'string' && control.value.trim() ? null : { required: true };
const integer: ValidatorFn = (control) =>
  Number.isInteger(control.value) ? null : { integer: true };
const name = () =>
  new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, nonBlank, Validators.maxLength(160)],
  });
export const subjectForm = () =>
  new FormGroup({
    name: name(),
    description: new FormControl('', { nonNullable: true, validators: Validators.maxLength(1000) }),
  });
export const curriculumForm = () =>
  new FormGroup({
    name: name(),
    yearsToComplete: new FormControl(1, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(20), integer],
    }),
    subjectIds: new FormControl<string[]>([], { nonNullable: true }),
  });
