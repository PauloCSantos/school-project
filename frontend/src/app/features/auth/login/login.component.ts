import { Component, DestroyRef, ElementRef, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { finalize, takeUntil } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LoginService } from './login.service';
import { TenantOption } from './login.response';
import { AuthService } from '../../../core/services/auth.service';
import { ApiError } from '../../../core/interceptors/api-error.interceptor';
import { Role } from '../../../domain/users/role.type';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, RouterLink],
  templateUrl: './login.component.html',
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
  readonly roles = signal<Role[]>([]);
  readonly roleLabels: Record<Role, string> = {
    master: 'Master',
    administrator: 'Administrador',
    teacher: 'Professor',
    student: 'Aluno',
    worker: 'Colaborador',
  };
  private creating = false;
  private preferredId: string | null = null;
  readonly credentials = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]],
    password: ['', [Validators.required, Validators.minLength(8), Validators.maxLength(128)]],
  });
  readonly contextForm = this.fb.nonNullable.group({
    organizationId: ['', Validators.required],
    role: ['' as Role | '', Validators.required],
  });
  constructor() {
    const state = this.router.currentNavigation()?.extras.state ?? history.state;
    if (state?.email) this.credentials.patchValue({ email: state.email });
    this.preferredId = state?.masterId ?? null;
    this.contextForm.controls.organizationId.valueChanges
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe((id) => {
        const roles = this.options().find((o) => o.organizationId === id)?.roles ?? [];
        this.roles.set(roles);
        this.contextForm.patchValue({ role: roles[0] ?? '' });
      });
  }
  ngAfterViewChecked(): void {
    if (!this.pendingFocus || this.loading()) return;
    const target = this.element.nativeElement.querySelector<HTMLElement>(this.pendingFocus);
    if (target) {
      target.focus();
      this.pendingFocus = null;
    }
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
        error: (error: unknown) =>
          this.error.set(
            this.errorMessage(
              error,
              'Não foi possível entrar. Confira e-mail e senha e tente novamente.',
            ),
          ),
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
      .createSession({ ...this.credentials.getRawValue(), organizationId, role })
      .pipe(
        takeUntilDestroyed(this.destroy),
        takeUntil(this.auth.contextChanged),
        finalize(() => {
          this.creating = false;
          this.loading.set(false);
        }),
      )
      .subscribe({
        next: (session) => {
          this.enter(session);
        },
        error: (error: unknown) => {
          const status = error instanceof ApiError ? error.envelope.statusCode : 0;
          this.outcomeUnknown.set(status < 400 || status >= 500);
          this.error.set(
            this.outcomeUnknown()
              ? 'Não foi possível confirmar a entrada. Confira a sessão antes de tentar novamente.'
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
    this.credentials.reset();
    this.contextForm.reset();
    this.options.set([]);
    this.roles.set([]);
    this.outcomeUnknown.set(false);
    void this.router.navigate(
      [['master', 'administrator'].includes(session.context.role) ? '/users' : '/profile'],
      { replaceUrl: true },
    );
  }
  checkSession(): void {
    if (this.loading() || !this.outcomeUnknown()) return;
    this.loading.set(true);
    this.auth
      .checkSession()
      .pipe(
        takeUntilDestroyed(this.destroy),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: (session) => {
          const selected = this.contextForm.getRawValue();
          const only =
            this.options().length === 1 && this.options()[0].roles.length === 1
              ? {
                  organizationId: this.options()[0].organizationId,
                  role: this.options()[0].roles[0],
                }
              : selected;
          if (
            session.context.organizationId !== only.organizationId ||
            session.context.role !== only.role
          ) {
            this.error.set(
              'A sessão encontrada pertence a outro contexto. Encerre o acesso antes de tentar novamente.',
            );
            const logout = this.auth.logout();
            const generation = this.auth.generation;
            logout.pipe(takeUntilDestroyed(this.destroy)).subscribe((confirmed) => {
              if (generation !== this.auth.generation) return;
              if (confirmed) {
                this.outcomeUnknown.set(false);
                this.error.set(
                  'O contexto anterior foi encerrado. Confirme novamente a entrada desejada.',
                );
              }
            });
            return;
          }
          this.enter(session);
        },
        error: (error: unknown) => {
          if (error instanceof ApiError && error.envelope.statusCode === 401) {
            this.outcomeUnknown.set(false);
            this.error.set('Nenhuma sessão ativa confirmada. Você pode tentar entrar novamente.');
          } else
            this.error.set('A conferência falhou. Confira novamente antes de repetir a entrada.');
        },
      });
  }
  back(): void {
    if (this.loading() || this.outcomeUnknown()) return;
    this.step.set('credentials');
    this.options.set([]);
    this.roles.set([]);
    this.error.set(null);
    this.credentials.controls.password.reset();
    this.contextForm.reset();
    this.pendingFocus = '#password';
  }
}
