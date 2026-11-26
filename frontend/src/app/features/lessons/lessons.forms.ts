import { FormControl, FormGroup, Validators } from '@angular/forms';

export const lessonForm = () =>
  new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(160), Validators.pattern(/\S/)],
    }),
    subjectId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    teacherId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    durationMinutes: new FormControl<number | null>(null, [
      Validators.required,
      Validators.min(1),
      Validators.max(1440),
      Validators.pattern(/^\d+$/),
    ]),
    semester: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^[12]$/)],
    }),
  });
export const meetingForm = () =>
  new FormGroup({
    weekday: new FormControl('', { nonNullable: true, validators: Validators.required }),
    startTime: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^([01][0-9]|2[0-3]):[0-5][0-9]$/)],
    }),
  });

export function meetingStart(startTime: string): number {
  const [hours, minutes] = startTime.split(':').map(Number);
  return hours * 60 + minutes;
}
