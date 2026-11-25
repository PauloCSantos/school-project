import { AbstractControl, FormControl, FormGroup, Validators, ValidatorFn } from '@angular/forms';
import { Role } from '../../../../domain/users/role.type';
export type Draft = {
  role: Role;
  mode: 'complete' | 'partial';
  credentialMode: '' | 'new' | 'existing';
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
  number: number | null;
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
  credentialMode: '',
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
  number: null,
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
  const requiredText = (maxLength: number) =>
    [Validators.required, Validators.pattern(/\S/), Validators.maxLength(maxLength)];
  const civilDate: ValidatorFn = ({ value }: AbstractControl<string>) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value ? null : { civilDate: true };
  return new FormGroup({
    role: new FormControl<Role>(value.role, { nonNullable: true }),
    mode: new FormControl<Draft['mode']>(value.mode, { nonNullable: true }),
    credentialMode: new FormControl<Draft['credentialMode']>(value.credentialMode, {
      nonNullable: true,
      validators: [Validators.required],
    }),
    email: text('', [Validators.required, Validators.email, Validators.maxLength(254)]),
    initialPassword: text('', [
      Validators.required,
      Validators.minLength(8),
      Validators.maxLength(128),
    ]),
    name: new FormGroup({
      firstName: text('', requiredText(100)),
      middleName: text('', [Validators.maxLength(100)]),
      lastName: text('', requiredText(100)),
    }),
    birthday: text('', [Validators.required, civilDate]),
    address: new FormGroup({
      street: text('', requiredText(160)),
      avenue: text('', requiredText(160)),
      city: text('', requiredText(120)),
      zip: text('', [Validators.required, Validators.pattern(/^[0-9]{8}$/)]),
      number: new FormControl<number | null>(null, {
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
  editingShared: boolean,
): void {
  const { role, mode, credentialMode } = form.getRawValue();
  const shared = !editing || editingShared;
  const complete = !editingShared && (editing || masterCompletion || mode === 'complete');
  const applicable = (control: AbstractControl, enabled: boolean) => {
    if (enabled && control.disabled) control.enable({ emitEvent: false });
    else if (!enabled && control.enabled) control.disable({ emitEvent: false });
  };
  applicable(form.controls.credentialMode, !editing && !masterCompletion);
  applicable(form.controls.email, shared);
  applicable(form.controls.name, shared);
  applicable(form.controls.address, shared);
  applicable(form.controls.birthday, shared);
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
