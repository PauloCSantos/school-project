import { FormControl, FormGroup, ValidatorFn, Validators } from '@angular/forms';
import {
  PolicyWrite,
  StructureWrite,
  academicPercentagePattern,
  gradeCeilingPattern,
} from './academic.models';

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
    gradeCeiling: new FormControl('', {
      nonNullable: true,
      validators: Validators.pattern(gradeCeilingPattern),
    }),
  });

const text = (value = '') => new FormControl(value, { nonNullable: true });
const number = (min: number, max: number) =>
  new FormControl<number | null>(null, [
    Validators.required,
    Validators.min(min),
    Validators.max(max),
    integer,
  ]);
const percentage = () =>
  new FormControl('', {
    nonNullable: true,
    validators: Validators.pattern(academicPercentagePattern),
  });
export const shiftForm = () =>
  new FormGroup({ name: name(), startMinute: number(0, 1439), endMinute: number(1, 1440) });
export const policyForm = () =>
  new FormGroup({
    requireGrade: new FormControl(false, { nonNullable: true }),
    requireAttendance: new FormControl(false, { nonNullable: true }),
    minimumGradePercent: percentage(),
    minimumAttendancePercent: percentage(),
    recoveryMode: new FormControl<PolicyWrite['recoveryMode']>('none', { nonNullable: true }),
  });
export const structureForm = () =>
  new FormGroup({
    shiftId: text(),
    subjects: new FormControl<StructureWrite['subjects']>([], { nonNullable: true }),
  });
export const offeringForm = () =>
  new FormGroup({
    curriculumId: text(),
    ordinal: number(1, 40),
    year: number(1, 9999),
    calendarPeriod: new FormControl<1 | 2 | null>(null, Validators.required),
    cohort: new FormControl('', {
      nonNullable: true,
      validators: [nonBlank, Validators.maxLength(100)],
    }),
    startsOn: text(),
    endsOn: text(),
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
