import { Component, input, ChangeDetectionStrategy } from '@angular/core';

type RegistrationStepsContent =
  | { kind: 'progress'; titles: readonly string[]; current: number }
  | {
      kind: 'review';
      description: string;
      entries: readonly { label: string; value: string }[];
    };

@Component({
  selector: 'app-registration-steps',
  templateUrl: './registration-steps.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './registration-steps.component.scss',
})
export class RegistrationStepsComponent {
  readonly content = input.required<RegistrationStepsContent>();
}
