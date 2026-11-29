import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { AddressFormControls } from '../../util/forms/user-form.types';

@Component({
  selector: 'app-address-field',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './address-field.component.html',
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
