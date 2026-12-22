import {
  Component,
  DestroyRef,
  ElementRef,
  afterEveryRender,
  computed,
  inject,
  signal,
  ChangeDetectionStrategy,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { finalize, takeUntil, tap } from 'rxjs';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { LoginService } from './login.service';
import { TenantOption } from './login.response';
import { AuthService } from '../../../core/services/auth.service';
import { ApiError } from '../../../core/interceptors/api-error.interceptor';
import { Role } from '../../../domain/users/role.type';
import {
  PresentationState,
  StateBannerComponent,
} from '../../../shared/ui/state-banner/state-banner.component';
import { PublicAuthShellComponent } from '../public-auth-shell/public-auth-shell.component';
import { ThemeToggleComponent } from '../../../shared/ui/theme-toggle/theme-toggle.component';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    RouterLink,
    StateBannerComponent,
    PublicAuthShellComponent,
    ThemeToggleComponent,
  ],
  templateUrl: './login.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./login.component.scss'],
})
export class LoginComponent {
  readonly auth = inject(AuthService);
  private readonly service = inject(LoginService);
  private readonly router = inject(Router);
  private readonly destroy = inject(DestroyRef);
  private readonly fb = inject(FormBuilder);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private pendingFocus: string | null = null;
  readonly step = signal<'credentials' | 'context'>('credentials');
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly outcomeUnknown = signal(false);
  readonly options = signal<ReadonlyArray<TenantOption>>([]);
  readonly roleLabels: Record<Role, string> = {
    master: 'Master',
    administrator: 'Administrador',
    teacher: 'Professor',
    student: 'Aluno',
    worker: 'Colaborador',
  };
  private readonly navigation = this.router.currentNavigation();
  readonly registrationComplete =
    this.navigation?.trigger === 'imperative' &&
    this.navigation.extras.state?.['registrationComplete'] === true;
  readonly registrationUnknown =
    (this.navigation?.extras.state ?? history.state)?.['registrationUnknown'] === true;
  private creating = false;
  private preferredId: string | null = null;
  readonly feedbackState = computed<PresentationState>(() =>
    this.loading()
      ? 'loading'
      : this.outcomeUnknown()
        ? 'unknown'
        : this.error()
          ? 'error'
          : 'ready',
  );
  readonly feedbackMessage = computed(() =>
    this.loading()
      ? this.step() === 'credentials'
        ? 'Entrando…'
        : 'Iniciando sessão…'
      : this.error() ?? '',
  );
  readonly credentials = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]],
    password: ['', [Validators.required, Validators.minLength(8), Validators.maxLength(128)]],
  });
  readonly contextForm = this.fb.nonNullable.group({
    organizationId: ['', Validators.required],
    role: ['' as Role | '', Validators.required],
  });
  private readonly selectedOrganization = toSignal(
    this.contextForm.controls.organizationId.valueChanges,
    { initialValue: '' },
  );
  readonly roles = computed(
    () =>
      this.options().find((option) => option.organizationId === this.selectedOrganization())
        ?.roles ?? [],
  );
  constructor() {
    afterEveryRender({ write: () => this.focusPendingControl() });
    const state = this.navigation?.extras.state ?? history.state;
    if (state?.email) this.credentials.patchValue({ email: state.email });
    this.preferredId = state?.masterId ?? null;
    this.contextForm.controls.organizationId.valueChanges
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe((id) => {
        const roles = this.options().find((o) => o.organizationId === id)?.roles ?? [];
        this.contextForm.patchValue({ role: roles[0] ?? '' });
      });
    this.auth.contextChanged
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe(() => this.clearDraft());
    this.destroy.onDestroy(() => this.clearDraft());
  }
  private clearDraft(): void {
    this.credentials.reset();
    this.contextForm.reset();
    this.options.set([]);
    this.step.set('credentials');
    this.error.set(null);
    this.outcomeUnknown.set(false);
    this.preferredId = null;
    this.pendingFocus = '#email';
  }
  private focusPendingControl(): void {
    if (!this.pendingFocus || this.loading()) return;
    const target = this.element.nativeElement.querySelector<HTMLElement>(this.pendingFocus);
    target?.focus();
    if (target && target.ownerDocument.activeElement === target) this.pendingFocus = null;
  }
  discover(): void {
    if (this.loading() || this.outcomeUnknown()) return;
    if (this.credentials.invalid) {
      this.credentials.markAllAsTouched();
      this.element.nativeElement.querySelector<HTMLInputElement>('input.ng-invalid')?.focus();
      return;
    }
    this.error.set(null);
    this.loading.set(true);
    this.service
      .discoverTenants(this.credentials.getRawValue())
      .pipe(
        takeUntilDestroyed(this.destroy),
        takeUntil(this.auth.contextChanged),
        finalize(() => {
          if (!this.creating) this.loading.set(false);
        }),
      )
      .subscribe({
        next: (result) => {
          const options = result.data.filter((x) => x.roles.length > 0);
          this.options.set(options);
          if (!options.length) {
            this.credentials.controls.password.reset();
            this.error.set('Nenhum vínculo ativo disponível para esta conta.');
            return;
          }
          if (options.length === 1 && options[0].roles.length === 1) {
            this.loading.set(false);
            this.create(options[0].organizationId, options[0].roles[0]);
            return;
          }
          const selected = options.find((x) => x.organizationId === this.preferredId) ?? options[0];
          this.step.set('context');
          this.pendingFocus = '#organization';
          this.contextForm.patchValue({ organizationId: selected.organizationId });
        },
        error: (error: unknown) => {
          const status = error instanceof ApiError ? error.envelope.statusCode : 0;
          if (status < 400 || status === 408 || status >= 500) {
            this.credentials.controls.password.reset();
            this.pendingFocus = '#password';
            this.error.set('Não foi possível consultar os vínculos. Informe a senha e tente novamente.');
          } else {
            this.error.set(this.errorMessage(error, 'Confira o e-mail e a senha.'));
          }
        },
      });
  }
  confirm(): void {
    if (this.contextForm.invalid || this.loading() || this.outcomeUnknown()) return;
    const { organizationId, role } = this.contextForm.getRawValue();
    if (
      role &&
      this.options().some((o) => o.organizationId === organizationId && o.roles.includes(role))
    )
      this.create(organizationId, role);
  }
  private create(organizationId: string, role: Role): void {
    this.creating = true;
    this.loading.set(true);
    this.error.set(null);
    this.service
      .createSession({ ...this.credentials.getRawValue(), organizationId, role, sessionMode: 'slot' })
      .pipe(
        takeUntilDestroyed(this.destroy),
        takeUntil(this.auth.contextChanged),
        tap((session) => this.enter(session)),
        finalize(() => {
          this.creating = false;
          this.loading.set(false);
        }),
      )
      .subscribe({
        error: (error: unknown) => {
          const status = error instanceof ApiError ? error.envelope.statusCode : 0;
          this.outcomeUnknown.set(status < 400 || status === 408 || status >= 500);
          if (this.outcomeUnknown()) this.credentials.controls.password.reset();
          this.error.set(
            this.outcomeUnknown()
              ? 'A entrada ficou inconclusiva. Inicie uma nova entrada para continuar.'
              : this.errorMessage(
                  error,
                  'Não foi possível iniciar a sessão nesse contexto. Volte e confira seus vínculos.',
                ),
          );
        },
      });
  }
  private errorMessage(error: unknown, fallback: string): string {
    return error instanceof ApiError ? error.envelope.body.message : fallback;
  }
  private enter(session: import('../../../core/services/auth.service').SessionResponse): void {
    this.auth.setSession(session);
    this.clearDraft();
    void this.router.navigate(
      [['master', 'administrator'].includes(session.context.role) ? '/users' : '/profile'],
      { replaceUrl: true },
    );
  }
  restartSignIn(): void {
    if (this.loading() || !this.outcomeUnknown()) return;
    const email = this.credentials.controls.email.value;
    this.clearDraft();
    this.credentials.controls.email.setValue(email);
    this.pendingFocus = '#password';
  }
  back(): void {
    if (this.loading() || this.outcomeUnknown()) return;
    this.step.set('credentials');
    this.options.set([]);
    this.error.set(null);
    this.credentials.controls.password.reset();
    this.contextForm.reset();
    this.pendingFocus = '#password';
  }
}
