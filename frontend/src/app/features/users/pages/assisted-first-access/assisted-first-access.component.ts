import { DatePipe } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subject, firstValueFrom, merge, takeUntil } from 'rxjs';
import { ApiError } from '../../../../core/interceptors/api-error.interceptor';
import { AuthService } from '../../../../core/services/auth.service';
import { StateBannerComponent } from '../../../../shared/ui/state-banner/state-banner.component';
import { ThemeToggleComponent } from '../../../../shared/ui/theme-toggle/theme-toggle.component';
import {
  AssistedFirstAccessApi,
  type FirstAccessAttempt,
  type FirstAccessConfirmation,
  type FirstAccessReview,
} from '../../data-access/assisted-first-access-api.service';
import type { ProfileInput } from '../../data-access/dto/people.dto';

type Phase = 'entry' | 'attempt' | 'review' | 'recovery' | 'success';
type ConfirmationOperation = { attempt: FirstAccessAttempt; body: FirstAccessConfirmation; key: string };
const referencePattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

@Component({
  selector: 'app-assisted-first-access',
  standalone: true,
  imports: [DatePipe, ReactiveFormsModule, RouterLink, StateBannerComponent, ThemeToggleComponent],
  templateUrl: './assisted-first-access.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './assisted-first-access.component.scss',
})
export class AssistedFirstAccessComponent {
  private readonly api = inject(AssistedFirstAccessApi);
  private readonly auth = inject(AuthService);
  private readonly injector = inject(Injector);
  private readonly cancelRequest = new Subject<void>();
  private readonly stepHeading = viewChild<ElementRef<HTMLElement>>('stepHeading');
  private generation = 0;
  private attempt: FirstAccessAttempt | null = null;
  private verifiedReview: FirstAccessReview | null = null;
  private pendingConfirmation: ConfirmationOperation | null = null;
  private expiryTimer?: ReturnType<typeof setTimeout>;

  readonly phase = signal<Phase>('entry');
  readonly reference = signal<{ id: string; expiresAt: string } | null>(null);
  readonly reviewed = signal<Omit<FirstAccessReview, 'reviewProof'> | null>(null);
  readonly accountRequired = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly temporaryPassword = new FormControl('', {
    nonNullable: true, validators: [Validators.required, Validators.maxLength(256)],
  });
  readonly accountPassword = new FormControl('', {
    nonNullable: true, validators: [Validators.required, Validators.maxLength(256)],
  });
  readonly newPassword = new FormControl('', {
    nonNullable: true,
    validators: [(control) => {
      const password = String(control.value);
      const length = Array.from(password).length;
      return password.trim() && length >= 8 && length <= 128 ? null : { passwordPolicy: true };
    }],
  });
  readonly sessionContext = this.auth.context;
  readonly roleLabels = { administrator: 'Administrador', teacher: 'Professor', student: 'Aluno', worker: 'Colaborador' };
  profileSummary(profile: ProfileInput): { label: string; value: string }[] {
    return [
      ...(profile.paymentYear !== undefined ? [{ label: 'Valor anual', value: profile.paymentYear + ' BRL' }] : []),
      ...(profile.graduation ? [{ label: 'Formação', value: profile.graduation }] : []),
      ...(profile.academicTitle ? [{ label: 'Titulação acadêmica', value: profile.academicTitle }] : []),
      ...(profile.salary ? [{ label: 'Salário', value: profile.salary.amount + ' ' + profile.salary.currency }] : []),
    ];
  }

  constructor() {
    const destroy = inject(DestroyRef);
    merge(this.auth.contextChanged, this.auth.browserSelectionChanged).pipe(takeUntilDestroyed(destroy))
      .subscribe(() => {
        if (this.attempt || this.busy()) this.reset('A tentativa foi encerrada após a alteração da sessão.');
      });
    destroy.onDestroy(() => this.reset('', false));
  }

  async start(): Promise<void> {
    if (this.phase() !== 'entry' || this.busy()) return;
    const generation = this.generation;
    this.busy.set(true);
    this.error.set('');
    try {
      const { data } = await firstValueFrom(this.api.start().pipe(takeUntil(this.cancelRequest)));
      if (generation !== this.generation) return;
      const expires = Date.parse(data?.expiresAt);
      if (!referencePattern.test(data?.attemptId) || !data.attemptProof ||
        data.attemptId === data.attemptProof || !Number.isFinite(expires) || expires <= Date.now())
        throw new Error('A tentativa recebida não está disponível.');
      this.attempt = data;
      this.reference.set({ id: data.attemptId, expiresAt: data.expiresAt });
      this.expiryTimer = setTimeout(() => {
        if (generation === this.generation) this.reset('A tentativa expirou. Abra uma nova tentativa.');
      }, Math.min(expires - Date.now(), 2_147_483_647));
      this.phase.set('attempt');
      this.focusStep();
    } catch (error) {
      if (generation === this.generation) this.error.set(this.failure(error));
    } finally {
      if (generation === this.generation) this.busy.set(false);
    }
  }

  async review(): Promise<void> {
    const attempt = this.attempt;
    if (!attempt || this.phase() !== 'attempt' || this.busy() ||
      this.temporaryPassword.invalid || (this.accountRequired() && this.accountPassword.invalid)) return;
    const generation = this.generation;
    const input = {
      temporaryPassword: this.temporaryPassword.value,
      ...(this.accountRequired() ? { accountPassword: this.accountPassword.value } : {}),
    };
    this.busy.set(true);
    this.error.set('');
    try {
      const { data } = await firstValueFrom(this.api.review(attempt, input).pipe(takeUntil(this.cancelRequest)));
      if (generation !== this.generation) return;
      if ('action' in data && data.action === 'authenticate-account') {
        this.accountRequired.set(true);
        this.accountPassword.reset();
        this.focusStep();
        return;
      }
      if (!('submitted' in data) || !data.submitted?.person || !data.reviewProof ||
        !['define-password', 'reuse-account'].includes(data.accountAction))
        throw new Error('Os dados revisados não estão disponíveis.');
      this.verifiedReview = data;
      this.reviewed.set({ submitted: data.submitted, accountAction: data.accountAction });
      this.temporaryPassword.reset();
      this.accountPassword.reset();
      this.phase.set('review');
      this.focusStep();
    } catch (error) {
      if (generation !== this.generation) return;
      if (error instanceof ApiError && [401, 403].includes(error.envelope.statusCode)) {
        this.reset('A tentativa deixou de estar disponível.');
        return;
      }
      this.accountPassword.reset();
      this.error.set(this.failure(error));
    } finally {
      if (generation === this.generation) this.busy.set(false);
    }
  }

  reviewAgain(): void {
    if (this.phase() !== 'review' || !this.verifiedReview || this.busy()) return;
    this.returnToAttempt();
  }

  private returnToAttempt(message = ''): void {
    this.verifiedReview = null;
    this.reviewed.set(null);
    this.accountRequired.set(false);
    this.newPassword.reset();
    this.error.set(message);
    this.phase.set('attempt');
    this.focusStep();
  }

  async confirm(): Promise<void> {
    const attempt = this.attempt;
    const review = this.verifiedReview;
    if (this.phase() !== 'review' || !attempt || !review || this.pendingConfirmation || this.busy()) return;
    if (review.accountAction === 'define-password' && this.newPassword.invalid) return;
    const body: FirstAccessConfirmation = {
      confirmed: true,
      reviewProof: review.reviewProof,
      ...(review.accountAction === 'define-password' ? { newAccountPassword: this.newPassword.value } : {}),
    };
    this.pendingConfirmation = { attempt, body, key: crypto.randomUUID() };
    this.newPassword.reset();
    await this.sendConfirmation(this.pendingConfirmation, false);
  }

  async recover(): Promise<void> {
    const operation = this.pendingConfirmation;
    if (this.phase() !== 'recovery' || !operation || this.busy()) return;
    await this.sendConfirmation(operation, true);
  }

  private async sendConfirmation(operation: ConfirmationOperation, replayOnly: boolean): Promise<void> {
    const generation = this.generation;
    this.busy.set(true);
    this.error.set('');
    try {
      const { data } = await firstValueFrom(this.api.confirm(
        operation.attempt, operation.body, operation.key, replayOnly,
      ).pipe(takeUntil(this.cancelRequest)));
      if (generation !== this.generation) return;
      if (data?.eligible !== true || !referencePattern.test(data.membershipId))
        throw new Error('A confirmação não trouxe o resultado esperado.');
      this.reset('', false);
      this.phase.set('success');
      this.focusStep();
    } catch (error) {
      if (generation !== this.generation) return;
      const status = error instanceof ApiError ? error.envelope.statusCode : 0;
      if (status === 401 || status === 403) {
        this.reset('A tentativa deixou de estar disponível.');
      } else if (replayOnly || status === 0 || status === 408 || status >= 500 ||
        (status >= 200 && status < 300)) {
        this.verifiedReview = null;
        this.reviewed.set(null);
        this.phase.set('recovery');
        this.error.set(replayOnly
          ? 'O resultado ainda está indisponível. Consulte a confirmação original nesta tentativa.'
          : 'O resultado da confirmação está inconclusivo. Consulte o envio original antes de continuar.');
        this.focusStep();
      } else {
        this.pendingConfirmation = null;
        if (status === 404 || status === 409) {
          this.returnToAttempt('Os dados revisados deixaram de estar disponíveis. Revise o cadastro antes de confirmar.');
        } else {
          this.error.set(status === 429 ? this.failure(error) : 'A confirmação foi recusada. Revise os dados informados.');
        }
      }
    } finally {
      if (generation === this.generation) this.busy.set(false);
    }
  }

  endAttempt(): void {
    this.reset();
  }

  private reset(message = '', focus = true): void {
    this.generation++;
    this.cancelRequest.next();
    clearTimeout(this.expiryTimer);
    this.attempt = null;
    this.verifiedReview = null;
    this.pendingConfirmation = null;
    this.reference.set(null);
    this.reviewed.set(null);
    this.accountRequired.set(false);
    this.temporaryPassword.reset();
    this.accountPassword.reset();
    this.newPassword.reset();
    this.busy.set(false);
    this.error.set(message);
    this.phase.set('entry');
    if (focus) this.focusStep();
  }

  private failure(error: unknown): string {
    if (error instanceof ApiError && error.envelope.statusCode === 429)
      return 'Aguarde um instante antes de tentar novamente.';
    return 'Não foi possível verificar a tentativa. Confirme a entrega com a gestão e tente novamente.';
  }

  private focusStep(): void {
    const generation = this.generation;
    afterNextRender(() => {
      if (generation === this.generation) this.stepHeading()?.nativeElement.focus();
    }, { injector: this.injector });
  }
}
