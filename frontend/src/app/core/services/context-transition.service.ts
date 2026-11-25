import { HttpBackend, HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, NgZone, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, finalize, map, of, shareReplay, switchMap, takeUntil } from 'rxjs';
import { Role } from '../../domain/users/role.type';
import { mapHttpError } from '../mappers/http-error.mapper';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { AuthService, SessionResponse } from './auth.service';

type Destination = SessionResponse['context'];
type ContextOption = { organizationId: string; roles: Role[] };
type ReceiptIdentity = { operationId: string; destination: Destination; expiresAt: string };
type Preparation = ReceiptIdentity & { state: 'prepared'; proof: string; authExpiresAt: string };
type Receipt =
  | (ReceiptIdentity & { state: 'committed'; session: SessionResponse & { authExpiresAt: string } })
  | (ReceiptIdentity & { state: 'prepared' })
  | (ReceiptIdentity & { state: 'rejected'; error: { message: string } });
type Phase = 'idle' | 'loading' | 'selecting' | 'submitting' | 'unknown' | 'checking';

@Injectable({ providedIn: 'root' })
export class ContextTransitionService {
  private readonly auth = inject(AuthService);
  private readonly zone = inject(NgZone);
  private readonly http = new HttpClient(inject(HttpBackend));
  private readonly base = inject(API_BASE_URL) + '/api/v1/auth';
  private readonly operations = this.base + '/context-transitions';
  private readonly currentPhase = signal<Phase>('idle');
  private readonly visibleOptions = signal<ContextOption[]>([]);
  private readonly currentMessage = signal('');
  private preparation: Preparation | null = null;
  private entering?: Observable<boolean>;
  private expiryTimer?: ReturnType<typeof setTimeout>;

  readonly phase = this.currentPhase.asReadonly();
  readonly options = this.visibleOptions.asReadonly();
  readonly message = this.currentMessage.asReadonly();

  constructor() {
    const destroy = inject(DestroyRef);
    this.auth.contextChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      if (!this.auth.transitioning()) this.reset();
    });
    destroy.onDestroy(() => this.reset());
  }

  enter(): Observable<boolean> {
    if (this.entering) return this.entering;
    if (this.auth.transitioning()) {
      const valid = this.preparation
        ? this.proofExpiry(this.preparation) > Date.now()
        : !!this.auth.contextTransitionSource();
      if (!valid) this.auth.expire();
      return of(valid);
    }
    const entering = this.auth.ensureSession().pipe(
      switchMap((active) => active ? this.auth.beginContextTransition() : of(false)),
      map((started) => {
        const source = this.auth.contextTransitionSource();
        if (!started || !source) {
          if (this.auth.transitioning()) this.auth.expire();
          return false;
        }
        this.scheduleExpiry(source.expiresAt);
        return true;
      }),
      finalize(() => { this.entering = undefined; }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    this.entering = entering;
    return entering;
  }

  loadOptions(): void {
    if (this.phase() !== 'idle' && this.phase() !== 'selecting') return;
    const source = this.auth.contextTransitionSource();
    if (!source) {
      this.auth.expire();
      return;
    }
    this.currentPhase.set('loading');
    this.getOptions(source.token).pipe(takeUntil(this.auth.contextChanged)).subscribe({
      next: ({ data }) => {
        this.visibleOptions.set(data);
        this.currentPhase.set('selecting');
      },
      error: (error: unknown) => {
        if (this.lostAuthority(error)) {
          this.auth.expire();
          return;
        }
        this.currentPhase.set('selecting');
        this.currentMessage.set(this.errorMessage(error, 'Não foi possível carregar os vínculos.'));
      },
    });
  }

  select(destination: Destination): void {
    if (this.phase() !== 'selecting' || !this.matches(this.options(), destination)) return;
    const source = this.auth.contextTransitionSource();
    if (!source) {
      this.auth.expire();
      return;
    }
    this.currentMessage.set('');
    this.currentPhase.set('submitting');
    this.http
      .post<Preparation>(this.operations, destination, {
        headers: { ...this.bearer(source.token), 'Idempotency-Key': crypto.randomUUID() },
      })
      .pipe(
        switchMap((preparation) => {
          if (!this.sameDestination(preparation.destination, destination) ||
            !(this.proofExpiry(preparation) > Date.now()))
            throw new Error('Destino divergente.');
          this.preparation = preparation;
          this.scheduleExpiry(this.proofExpiry(preparation));
          return this.http.post<Receipt>(this.operationUrl(preparation) + '/confirm', null, {
            headers: { ...this.bearer(source.token), ...this.proofHeader(preparation) },
            withCredentials: true,
          });
        }),
        takeUntil(this.auth.contextChanged),
      )
      .subscribe({
        next: (receipt) => this.acceptReceipt(receipt),
        error: (error: unknown) => this.handleSubmissionError(error),
      });
  }

  recover(): void {
    const preparation = this.preparation;
    if (this.phase() !== 'unknown' || !preparation) return;
    if (this.proofExpiry(preparation) <= Date.now()) {
      this.auth.expire();
      return;
    }
    this.currentPhase.set('checking');
    this.getReceipt(preparation).pipe(takeUntil(this.auth.contextChanged)).subscribe({
      next: (receipt) => this.acceptReceipt(receipt),
      error: (error: unknown) => {
        if (error instanceof HttpErrorResponse && [401, 403, 404, 409].includes(error.status)) {
          this.auth.expire();
          return;
        }
        this.unknown('Não foi possível consultar o resultado. Consulte novamente ou saia.');
      },
    });
  }

  cancel(): void {
    if (this.phase() !== 'selecting') return;
    const source = this.auth.contextTransitionSource();
    if (!source) {
      this.auth.expire();
      return;
    }
    this.currentPhase.set('loading');
    this.getOptions(source.token).pipe(takeUntil(this.auth.contextChanged)).subscribe({
      next: ({ data }) => {
        if (!this.matches(data, source.context) || !this.auth.resumeContextTransition()) {
          this.auth.expire();
          return;
        }
        this.reset();
      },
      error: (error: unknown) => {
        if (this.lostAuthority(error)) this.auth.expire();
        else {
          this.currentPhase.set('selecting');
          this.currentMessage.set('Não foi possível revalidar o contexto anterior.');
        }
      },
    });
  }

  logout(): Observable<boolean> {
    const preparation = this.preparation;
    return this.auth.logout(preparation ? () =>
      this.getReceipt(preparation).pipe(
        map((receipt) => this.validCommit(receipt, preparation) ? receipt.session.accessToken : null),
      ) : undefined);
  }

  private getOptions(token: string): Observable<{ data: ContextOption[] }> {
    return this.http.get<{ data: ContextOption[] }>(this.base + '/context-options', {
      headers: this.bearer(token),
    });
  }

  private getReceipt(preparation: Preparation): Observable<Receipt> {
    return this.http.get<Receipt>(this.operationUrl(preparation), {
      headers: this.proofHeader(preparation),
      withCredentials: true,
    });
  }

  private operationUrl(preparation: Preparation): string {
    return this.operations + '/' + encodeURIComponent(preparation.operationId);
  }

  private proofHeader(preparation: Preparation) {
    return { 'X-Context-Transition-Proof': preparation.proof };
  }

  private bearer(token: string) {
    return { Authorization: `Bearer ${token}` };
  }

  private matches(options: ContextOption[], destination: Destination): boolean {
    return options.some((option) =>
      option.organizationId === destination.organizationId && option.roles.includes(destination.role),
    );
  }

  private sameDestination(left: Destination, right: Destination): boolean {
    return left.organizationId === right.organizationId && left.role === right.role;
  }

  private validCommit(receipt: Receipt, preparation: Preparation): receipt is Extract<Receipt, { state: 'committed' }> {
    return receipt.state === 'committed' && receipt.operationId === preparation.operationId &&
      this.sameDestination(receipt.destination, preparation.destination) &&
      this.sameDestination(receipt.session.context, preparation.destination) &&
      Date.parse(receipt.session.authExpiresAt) > Date.now() && receipt.session.expiresIn > 0;
  }

  private acceptReceipt(receipt: Receipt): void {
    const preparation = this.preparation;
    if (!preparation) return;
    if (this.validCommit(receipt, preparation)) {
      this.auth.setSession(receipt.session);
      return;
    }
    if (receipt.state === 'rejected' && receipt.operationId === preparation.operationId &&
      this.sameDestination(receipt.destination, preparation.destination)) {
      this.returnToSelection(receipt.error.message);
      return;
    }
    this.unknown('Resultado ainda não confirmado. Consulte o recibo antes de continuar.');
  }

  private handleSubmissionError(error: unknown): void {
    if (this.preparation && (!(error instanceof HttpErrorResponse) || error.status === 0 ||
      error.status === 408 || error.status >= 500)) {
      this.unknown('Resultado desconhecido. Consulte o recibo antes de continuar.');
      return;
    }
    if (error instanceof HttpErrorResponse &&
      (error.status === 401 || mapHttpError(error).body.code === 'TRANSITION_SUPERSEDED')) {
      this.auth.expire();
      return;
    }
    this.returnToSelection(this.errorMessage(error, 'Não foi possível trocar o contexto.'));
  }

  private returnToSelection(message: string): void {
    this.preparation = null;
    const source = this.auth.contextTransitionSource();
    if (!source) {
      this.auth.expire();
      return;
    }
    this.scheduleExpiry(source.expiresAt);
    this.currentPhase.set('selecting');
    this.currentMessage.set(message);
    this.loadOptions();
  }

  private lostAuthority(error: unknown): boolean {
    return error instanceof HttpErrorResponse && [401, 403].includes(error.status);
  }

  private errorMessage(error: unknown, fallback: string): string {
    return error instanceof HttpErrorResponse && error.status !== 0 ? mapHttpError(error).body.message : fallback;
  }

  private unknown(message: string): void {
    this.currentPhase.set('unknown');
    this.currentMessage.set(message);
  }

  private proofExpiry(preparation: Preparation): number {
    return Math.min(Date.parse(preparation.expiresAt), Date.parse(preparation.authExpiresAt));
  }

  private scheduleExpiry(deadline: number): void {
    clearTimeout(this.expiryTimer);
    this.expiryTimer = this.zone.runOutsideAngular(() => setTimeout(
      () => this.zone.run(() => this.auth.expire()),
      Math.max(0, deadline - Date.now()),
    ));
  }

  private reset(): void {
    clearTimeout(this.expiryTimer);
    this.preparation = null;
    this.currentPhase.set('idle');
    this.visibleOptions.set([]);
    this.currentMessage.set('');
  }
}
