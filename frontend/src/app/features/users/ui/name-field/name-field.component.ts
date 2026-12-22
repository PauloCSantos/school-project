import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { NameFormControls } from '../../util/forms/user-form.types';

@Component({
  selector: 'app-name-field',
  standalone: true,
  imports: [ReactiveFormsModule],
  templateUrl: './name-field.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./name-field.component.scss'],
})
export class NameFieldComponent {
  @Input() preserved: ReadonlySet<string> = new Set();
  @Input() readonly = false;
  @Input({ required: true }) group!:
    | FormGroup<NameFormControls>
    | FormGroup<{ [K in keyof NameFormControls]: FormControl<string> }>;
}
