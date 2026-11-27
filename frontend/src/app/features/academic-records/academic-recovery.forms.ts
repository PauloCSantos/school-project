import { FormControl, FormGroup, Validators } from '@angular/forms';
import { academicDecimal, compareAcademicDecimals } from './academic-routine.forms';

export function recoveryForm() {
  const maximum = new FormControl('', {
    nonNullable: true,
    validators: [
      Validators.required,
      ({ value }) => {
        const sign = compareAcademicDecimals(value, '0');
        return sign !== null && sign > 0 ? null : { positiveMaximum: true };
      },
    ],
  });
  const score = new FormControl('', {
    nonNullable: true,
    validators: [
      Validators.required,
      ({ value }) => (academicDecimal(value) === null ? { decimal: true } : null),
    ],
  });

  return new FormGroup(
    { maximum, score },
    {
      validators: () => {
        const difference = compareAcademicDecimals(score.value, maximum.value);
        return difference !== null && difference > 0 ? { exceedsMaximum: true } : null;
      },
    },
  );
}

export function recoveryValues(form: ReturnType<typeof recoveryForm>) {
  if (!form.valid) return null;
  const { maximum, score } = form.getRawValue();
  const parsedMaximum = academicDecimal(maximum);
  const parsedScore = academicDecimal(score);
  return parsedMaximum !== null && parsedScore !== null
    ? { maximum: parsedMaximum, score: parsedScore }
    : null;
}
