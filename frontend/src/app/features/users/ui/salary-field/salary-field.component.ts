import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { FormGroup, ReactiveFormsModule } from '@angular/forms';
import { SalaryFormControls } from '../../util/forms/user-form.types';

@Component({
  selector: 'app-salary-field',
  standalone: true,
  imports: [ReactiveFormsModule],
  templateUrl: './salary-field.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./salary-field.component.scss'],
})
export class SalaryFieldComponent {
  @Input({ required: true }) group!: FormGroup<SalaryFormControls>;
  readonly currencies = ['R$', '€', '$'] as const;
}
