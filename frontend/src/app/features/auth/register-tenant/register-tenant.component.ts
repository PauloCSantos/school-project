import { Component, DestroyRef, ElementRef, computed, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import {
  FormBuilder,
  Validators,
  ReactiveFormsModule,
  AbstractControl,
  ValidationErrors,
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { ErrorStateMatcher } from '@angular/material/core';
import { finalize } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { ApiError } from '../../../core/interceptors/api-error.interceptor';
import { Router, RouterLink } from '@angular/router';
import { TenantService } from './register-tenant.service';
import { RegisterTenantResponse } from './register-tenant.response';
import {
  PresentationState,
  StateBannerComponent,
} from '../../../shared/ui/state-banner/state-banner.component';
import { PublicAuthShellComponent } from '../public-auth-shell/public-auth-shell.component';

@Component({
  selector: 'app-register-tenant',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    RouterLink,
    StateBannerComponent,
    PublicAuthShellComponent,
  ],
  templateUrl: './register-tenant.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./register-tenant.component.scss'],
})
export class RegisterTenantComponent {
  private readonly destroy = inject(DestroyRef);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly outcomeUnknown = signal(false);
  readonly loading = signal(false);
  readonly apiError = signal<string | null>(null);
  private readonly conflict = signal(false);
  readonly feedbackState = computed<PresentationState>(() =>
    this.loading()
      ? 'loading'
      : this.outcomeUnknown()
        ? 'unknown'
        : this.conflict()
          ? 'conflict'
          : this.apiError()
            ? 'error'
            : 'ready',
  );
  readonly feedbackMessage = computed(() =>
    this.loading() ? 'Cadastrando instituição…' : this.apiError() ?? '',
  );
  private readonly fb = inject(FormBuilder);
  private readonly tenantService = inject(TenantService);
  private readonly router = inject(Router);
  readonly form = this.fb.nonNullable.group(
    {
      email: ['', [Validators.required, Validators.email]],
      // valida 14 dígitos, mesmo com máscara
      cnpj: ['', [Validators.required, cnpjValidator]],
      password: ['', [Validators.required, Validators.minLength(8)]],
      confirmPassword: ['', [Validators.required]],
    },
    { validators: [passwordsMatchValidator] },
  );

  protected readonly confirmationError: ErrorStateMatcher = {
    isErrorState: (control) =>
      !!control && (
        (control.touched && control.invalid) ||
        (this.form.touched && this.form.hasError('passwordsDontMatch'))
      ),
  };

  submit(): void {
    if (this.loading() || this.outcomeUnknown()) return;

    this.apiError.set(null);
    this.conflict.set(false);

    if (this.form.invalid) {
      this.form.markAllAsTouched();
      const invalidInput =
        this.element.nativeElement.querySelector<HTMLInputElement>('input.ng-invalid') ??
        (this.form.errors?.['passwordsDontMatch']
          ? this.element.nativeElement.querySelector<HTMLInputElement>('#confirmPassword')
          : null);
      invalidInput?.focus();
      return;
    }

    const { email, password, cnpj } = this.form.getRawValue();

    // Envia só números para o backend
    const cnpjDigits = cnpj.replace(/\D/g, '');

    this.loading.set(true);
    this.tenantService
      .registerTenant({
        email: email.trim().toLowerCase(),
        password,
        cnpj: cnpjDigits,
        role: 'master',
      })
      .pipe(
        takeUntilDestroyed(this.destroy),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: (res: RegisterTenantResponse) => {
          void this.router.navigate(['/login'], {
            state: {
              email: res.email,
              masterId: res.masterId,
              registrationComplete: true,
            },
          });
        },
        error: (err: unknown) => {
          const status =
            err instanceof ApiError
              ? err.envelope.statusCode
              : err instanceof HttpErrorResponse
                ? err.status
                : undefined;
          if (status === undefined || status === 0 || status === 408 || status >= 500) {
            this.outcomeUnknown.set(true);
            this.f.password.reset();
            this.f.confirmPassword.reset();
            this.apiError.set(
              'Não foi possível confirmar o resultado do cadastro. Antes de repetir, entre para conferir seus vínculos. O cadastro não será reenviado automaticamente.',
            );
          } else {
            this.conflict.set(status === 409);
            this.apiError.set(
              extractHttpErrorMessage(err) ??
                'Não foi possível cadastrar a instituição. Revise os dados.',
            );
          }
        },
      });
  }

  get loginState(): { registrationUnknown: boolean; email?: string } {
    return this.outcomeUnknown()
      ? { registrationUnknown: true, email: this.f.email.value.trim().toLowerCase() }
      : { registrationUnknown: false };
  }

  get f() {
    return this.form.controls;
  }

  formatCnpj(e: Event) {
    const el = e.target as HTMLInputElement;
    const digits = (el.value || '').replace(/\D/g, '').slice(0, 14);

    const masked = digits
      .replace(/^(\d{2})(\d)/, '$1.$2')
      .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
      .replace(/^(\d{2})\.(\d{3})\.(\d{3})(\d)/, '$1.$2.$3/$4')
      .replace(/^(\d{2})\.(\d{3})\.(\d{3})\/(\d{4})(\d)/, '$1.$2.$3/$4-$5');

    el.value = masked;
    this.f.cnpj.setValue(masked, { emitEvent: false });
  }
}

function cnpjValidator(ctrl: AbstractControl): ValidationErrors | null {
  const value = (ctrl.value ?? '') as string;
  if (!value) return null;
  const digits = value.replace(/\D/g, '');
  return digits.length === 14 && !/^(\d)\1{13}$/.test(digits) ? null : { cnpj: true };
}

function passwordsMatchValidator(group: AbstractControl): ValidationErrors | null {
  const password = group.get('password')?.value;
  const confirm = group.get('confirmPassword')?.value;
  if (!password || !confirm) return null;
  return password === confirm ? null : { passwordsDontMatch: true };
}

function extractHttpErrorMessage(err: unknown): string | null {
  if (err instanceof ApiError) return err.envelope.body.message;
  if (err instanceof HttpErrorResponse) {
    const body: unknown = err.error;
    if (body && typeof body === 'object' && 'message' in body && typeof body.message === 'string')
      return body.message;
  }
  return null;
}
