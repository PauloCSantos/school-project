import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { AddressFormControls } from '../../util/forms/user-form.types';

@Component({
  selector: 'app-address-field',
  standalone: true,
  imports: [ReactiveFormsModule],
  templateUrl: './address-field.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./address-field.component.scss'],
})
export class AddressFieldComponent {
  @Input() preserved: ReadonlySet<string> = new Set();
  @Input() readonly = false;
  @Input({ required: true }) group!:
    | FormGroup<AddressFormControls>
    | FormGroup<{
        [K in keyof AddressFormControls]: FormControl<K extends 'number' ? number : string>;
      }>
    | FormGroup<{
        [K in keyof AddressFormControls]: FormControl<K extends 'number' ? number | null : string>;
      }>;
}
