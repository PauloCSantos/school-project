import { AbstractControl, FormControl, FormGroup, Validators, ValidatorFn } from '@angular/forms';
import { Role } from '../../../../domain/users/role.type';
export type Draft = {
  role: Role;
  mode: 'complete' | 'partial';
  credentialMode: 'new' | 'existing';
  email: string;
  initialPassword: string;
  firstName: string;
  middleName: string;
  lastName: string;
  birthday: string;
  street: string;
  avenue: string;
  city: string;
  zip: string;
  number: number;
  addressState: string;
  graduation: string;
  academicTitle: string;
  salaryAmount: number;
  currency: 'BRL' | 'EUR' | 'USD';
  paymentYear: number;
  cnpj: string;
};
const blank = (): Draft => ({
  role: 'student',
  mode: 'complete',
  credentialMode: 'new',
  email: '',
  initialPassword: '',
  firstName: '',
  middleName: '',
  lastName: '',
  birthday: '',
  street: '',
  avenue: '',
  city: '',
  zip: '',
  number: 0,
  addressState: '',
  graduation: '',
  academicTitle: '',
  salaryAmount: 0,
  currency: 'BRL',
  paymentYear: 0,
  cnpj: '',
});

export function createPeopleForm() {
  const value = blank();
  const text = (v = '', validators: ValidatorFn[] = []) =>
    new FormControl(v, { nonNullable: true, validators });
  return new FormGroup({
    role: new FormControl<Role>(value.role, { nonNullable: true }),
    mode: new FormControl<Draft['mode']>(value.mode, { nonNullable: true }),
    credentialMode: new FormControl<Draft['credentialMode']>(value.credentialMode, {
      nonNullable: true,
    }),
    email: text('', [Validators.required, Validators.email, Validators.maxLength(254)]),
    initialPassword: text('', [
      Validators.required,
      Validators.minLength(8),
      Validators.maxLength(128),
    ]),
    name: new FormGroup({
      firstName: text('', [Validators.required, Validators.maxLength(100)]),
      middleName: text('', [Validators.maxLength(100)]),
      lastName: text('', [Validators.required, Validators.maxLength(100)]),
    }),
    birthday: text('', [Validators.required]),
    address: new FormGroup({
      street: text('', [Validators.required, Validators.maxLength(160)]),
      avenue: text('', [Validators.required, Validators.maxLength(160)]),
      city: text('', [Validators.required, Validators.maxLength(120)]),
      zip: text('', [Validators.required, Validators.pattern(/^[0-9]{8}$/)]),
      number: new FormControl(0, {
        nonNullable: true,
        validators: [Validators.required, Validators.min(0), Validators.pattern(/^[0-9]+$/)],
      }),
      state: text('', [Validators.required, Validators.pattern(/^[A-Z]{2}$/)]),
    }),
    graduation: text('', [Validators.required, Validators.maxLength(200)]),
    academicTitle: text('', [Validators.required, Validators.maxLength(500)]),
    salaryAmount: new FormControl(0, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(0.01)],
    }),
    currency: new FormControl<Draft['currency']>('BRL', { nonNullable: true }),
    paymentYear: new FormControl(0, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(0.01)],
    }),
    cnpj: text('', [Validators.required, Validators.pattern(/^[0-9]{14}$/)]),
  });
}
export type PeopleForm = ReturnType<typeof createPeopleForm>;
export function readDraft(form: PeopleForm): Draft {
  const { name, address, ...value } = form.getRawValue();
  return {
    ...value,
    ...name,
    street: address.street,
    avenue: address.avenue,
    city: address.city,
    zip: address.zip,
    number: address.number,
    addressState: address.state,
  };
}
export function patchDraft(form: PeopleForm, patch: Partial<Draft>): void {
  const {
    firstName,
    middleName,
    lastName,
    street,
    avenue,
    city,
    zip,
    number,
    addressState,
    ...value
  } = patch;
  const name = {
    ...(firstName !== undefined ? { firstName } : {}),
    ...(middleName !== undefined ? { middleName } : {}),
    ...(lastName !== undefined ? { lastName } : {}),
  };
  const address = {
    ...(street !== undefined ? { street } : {}),
    ...(avenue !== undefined ? { avenue } : {}),
    ...(city !== undefined ? { city } : {}),
    ...(zip !== undefined ? { zip } : {}),
    ...(number !== undefined ? { number } : {}),
    ...(addressState !== undefined ? { state: addressState } : {}),
  };
  form.patchValue({ ...value, name, address });
}
export { blank };

/** Irrelevant fields retain their draft values but do not invalidate another role or partial registration. */
export function configurePeopleForm(
  form: PeopleForm,
  editing: boolean,
  masterCompletion: boolean,
): void {
  const { role, mode, credentialMode } = form.getRawValue();
  const complete = editing || masterCompletion || mode === 'complete';
  const applicable = (control: AbstractControl, enabled: boolean) => {
    if (enabled && control.disabled) control.enable({ emitEvent: false });
    else if (!enabled && control.enabled) control.disable({ emitEvent: false });
  };
  applicable(form.controls.name, complete);
  applicable(form.controls.address, complete);
  applicable(form.controls.birthday, complete);
  applicable(
    form.controls.initialPassword,
    !editing && !masterCompletion && credentialMode === 'new',
  );
  applicable(
    form.controls.graduation,
    complete && (role === 'administrator' || role === 'teacher'),
  );
  applicable(form.controls.academicTitle, complete && role === 'teacher');
  applicable(
    form.controls.salaryAmount,
    complete && ['administrator', 'teacher', 'worker'].includes(role),
  );
  applicable(
    form.controls.currency,
    complete && ['administrator', 'teacher', 'worker'].includes(role),
  );
  applicable(form.controls.paymentYear, complete && role === 'student');
  applicable(form.controls.cnpj, complete && role === 'master' && !masterCompletion);
}
