import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import type { FormControl, FormGroup } from '@angular/forms';

type EventPeriodForm = FormGroup<{
  dateFrom: FormControl<string>;
  dateTo: FormControl<string>;
}>;

@Component({
  selector: 'app-events-period-filter',
  imports: [ReactiveFormsModule, MatButtonModule],
  templateUrl: './events-period-filter.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './events-period-filter.component.scss',
})
export class EventsPeriodFilterComponent {
  readonly form = input.required<EventPeriodForm>();
  readonly periodError = input.required<string>();
  readonly consultDisabled = input.required<boolean>();
  readonly periodEdited = output<void>();
  readonly consultRequested = output<void>();
}
