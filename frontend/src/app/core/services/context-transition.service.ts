import { HttpBackend, HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, NgZone, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, catchError, map, of, switchMap, takeUntil, tap, throwError } from 'rxjs';
import { Role } from '../../domain/users/role.type';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { AuthService, ContextOptions, SessionResponse, SessionSelection } from './auth.service';

type Destination = SessionResponse['context'];
type SelectorSource = {
  context: Destination | null;
  token?: string;
  expiresAt: number;
  selection: SessionSelection;
};
type ContextOption = { organizationId: string; roles: Role[] };
type ReceiptIdentity = { operationId: string; destination: Destination; expiresAt: string };
type Preparation = ReceiptIdentity & { state: 'prepared'; proof: string; authExpiresAt: string };
type Receipt =
  | (ReceiptIdentity & { state: 'committed'; committedAt: string })
  | (ReceiptIdentity & { state: 'prepared' })
  | (ReceiptIdentity & { state: 'rejected'; error: { message: string } });
type Committed = Extract<Receipt, { state: 'committed' }> & {
  refreshSlot: string;
  session: SessionResponse;
};
type Operation = { preparation: Preparation; selection: SessionSelection };
type Phase =
  | 'idle' | 'loading' | 'selecting' | 'submitting' | 'unknown' | 'checking'
  | 'committed' | 'revalidating' | 'another-tab';

const inconclusive = 'A troca ficou inconclusiva.';
const remoteLogoutUnknown =
  'O acesso local foi encerrado. Não foi possível confirmar o encerramento no servidor.';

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
  private readonly visibleOrigin = signal<Destination | null>(null);
  private operation?: Operation;
  private originSelection?: SessionSelection;
  private expiryTimer?: ReturnType<typeof setTimeout>;
  private originTimer?: ReturnType<typeof setTimeout>;
  private returning = false;

  readonly phase = this.currentPhase.asReadonly();
  readonly options = this.visibleOptions.asReadonly();
  readonly message = this.currentMessage.asReadonly();
  readonly origin = this.visibleOrigin.asReadonly();

  constructor() {
    const destroy = inject(DestroyRef);
    this.auth.contextChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      if (!this.auth.transitioning()) this.reset();
    });
    this.auth.browserSelectionChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      const origin = this.originSelection;
      if (origin && !this.auth.isCurrent(origin)) this.invalidateProof(origin);
    });
    destroy.onDestroy(() => this.reset());
  }

  enter(): Observable<boolean> {
    if (this.auth.transitioning()) return of(!!this.originSelection || this.openSelector());
    if (!this.auth.isAuthenticated()) {
      this.auth.closeLocalSession(inconclusive + ' Entre novamente.');
      return of(false);
    }
    return this.auth.beginContextTransition().pipe(map((started) => {
      if ((started || this.auth.contextRestoration()) && this.openSelector()) return true;
      this.auth.closeLocalSession('Entre novamente para trocar o contexto.');
      return false;
    }));
  }

  loadOptions(): void {
    if (!['idle', 'selecting', 'revalidating'].includes(this.phase())) return;
    const restoration = this.auth.contextRestoration();
    if (restoration?.kind === 'retry') {
      this.currentPhase.set('revalidating');
      this.currentMessage.set('Não foi possível revalidar os vínculos. Tente novamente ou saia.');
      return;
    }
    const source = this.source();
    if (!source) return this.sourceUnavailable();
    const cached = this.phase() === 'idle' && restoration?.kind === 'selection'
      ? restoration.options : undefined;
    this.currentPhase.set('loading');
    const options = cached ? of(cached) : this.auth.contextOptions(source.selection, source.token);
    options.pipe(takeUntil(this.auth.contextChanged)).subscribe({
      next: (result) => {
        if (!this.auth.isCurrent(source.selection)) return this.invalidateProof(source.selection);
        this.updateOptions(source, result);
      },
      error: (error: unknown) => this.optionFailure(error, source.selection),
    });
  }

  select(destination: Destination): void {
    if (this.phase() !== 'selecting' || !this.matches(this.options(), destination)) return;
    const source = this.source();
    if (!source) return this.sourceUnavailable();
    if (source.context && this.sameDestination(source.context, destination)) return;

    this.currentMessage.set('');
    this.currentPhase.set('submitting');
    this.http.post<Preparation>(this.operations, destination, {
      headers: { ...this.selectionHeaders(source), 'Idempotency-Key': crypto.randomUUID() },
      withCredentials: !!source.selection.refreshSlot,
    }).pipe(
      switchMap((preparation) => {
        if (!this.sameDestination(preparation.destination, destination) ||
          !(this.proofExpiry(preparation) > Date.now())) {
          return throwError(() => new Error('A preparação não corresponde ao destino.'));
        }
        return this.auth.coordinateSession(source.selection, () => {
          if (!this.source()) {
            return throwError(() => new Error('A autorização de origem terminou.'));
          }
          const operation = { preparation, selection: source.selection };
          this.operation = operation;
          this.auth.retainProofSuspension();
          this.expiryTimer = this.schedule(this.proofExpiry(preparation), () => this.invalidateProof(source.selection));
          return this.http.post<Committed>(this.operationUrl(preparation) + '/confirm', null, {
            headers: { ...this.selectionHeaders(source), ...this.proofHeader(preparation) },
            withCredentials: true,
          }).pipe(tap((result) => this.applyCommit(result, operation)));
        });
      }),
      takeUntil(this.auth.contextChanged),
    ).subscribe({ error: (error: unknown) => this.handleSubmissionError(error, source.selection) });
  }

  recover(): void {
    const operation = this.operation;
    if (this.phase() !== 'unknown' || !operation || !this.usable(operation)) return;

    this.currentPhase.set('checking');
    const { preparation } = operation;
    this.http.get<Receipt>(this.operationUrl(preparation), {
      headers: this.proofHeader(preparation),
      credentials: 'omit',
    }).pipe(takeUntil(this.auth.contextChanged)).subscribe({
      next: (receipt) => {
        if (!this.usable(operation)) return;
        if (this.belongsTo(receipt, preparation) && receipt.state === 'committed') {
          this.currentPhase.set('committed');
          this.currentMessage.set('Troca confirmada. Retome a sessão para abrir o destino.');
        } else if (this.belongsTo(receipt, preparation) && receipt.state === 'rejected') {
          this.returnToSelection(receipt.error.message);
        } else {
          this.unknown('Resultado ainda não confirmado. Consulte o recibo antes de continuar.');
        }
      },
      error: (error: unknown) => {
        if (!this.usable(operation)) return;
        if (this.permanentProofFailure(error)) this.invalidateProof(operation.selection);
        else this.unknown('Não foi possível consultar o resultado. Consulte novamente ou saia.');
      },
    });
  }

  resume(): void {
    const operation = this.operation;
    if (this.phase() !== 'committed' || !operation || !this.usable(operation)) return;
    this.currentPhase.set('checking');
    const { preparation, selection } = operation;
    this.auth.coordinateSession(selection, () => this.http.post<Committed>(
      this.operationUrl(preparation) + '/session', null, {
        headers: { ...this.proofHeader(preparation), ...this.auth.slotHeaders(selection) },
        withCredentials: true,
      },
    ).pipe(tap((result) => this.applyCommit(result, operation))))
      .pipe(takeUntil(this.auth.contextChanged)).subscribe({
        error: (error: unknown) => {
          if (!this.usable(operation)) return;
          if (this.permanentProofFailure(error)) this.invalidateProof(selection);
          else {
            this.currentPhase.set('committed');
            this.currentMessage.set('Não foi possível retomar o destino. Tente novamente ou saia.');
          }
        },
      });
  }

  resumeAnotherTab(): void {
    const origin = this.originSelection;
    if (this.phase() !== 'another-tab' || !origin) return;
    this.currentPhase.set('checking');
    this.auth.resumeFromAnotherTab(origin).pipe(takeUntil(this.auth.contextChanged)).subscribe({
      error: (error: unknown) => {
        if (this.permanentProofFailure(error) || !this.auth.canResumeFromAnotherTab(origin)) {
          this.auth.expire(inconclusive + ' Entre novamente.');
        } else {
          this.currentPhase.set('another-tab');
          this.currentMessage.set(inconclusive + ' Não foi possível revalidar o vínculo atual.');
        }
      },
    });
  }

  cancel(): void {
    if (this.phase() !== 'selecting' && !(this.phase() === 'revalidating' && this.returning)) return;
    const source = this.source();
    if (!source) return this.sourceUnavailable();
    if (!source.context) return;
    this.returning = true;
    this.currentPhase.set('loading');
    this.auth.contextOptions(source.selection, source.token).pipe(takeUntil(this.auth.contextChanged)).subscribe({
      next: (result) => {
        if (!this.auth.isCurrent(source.selection)) return this.invalidateProof(source.selection);
        const originAvailable = this.updateOptions(source, result);
        if (!originAvailable) {
          this.currentMessage.set('O vínculo de origem ficou indisponível. Escolha outro vínculo.');
          this.returning = false;
        } else if (this.auth.resumeContextTransition()) this.reset();
        else this.sourceUnavailable();
      },
      error: (error: unknown) => this.optionFailure(error, source.selection),
    });
  }

  retryRevalidation(): void {
    if (this.auth.contextRestoration()?.kind === 'retry') {
      if (this.phase() !== 'revalidating') return;
      this.currentPhase.set('loading');
      this.auth.retryContextRestoration().pipe(takeUntil(this.auth.contextChanged)).subscribe((restored) => {
        if (restored) return this.reset();
        if (!this.auth.contextRestoration()) return this.auth.expire();
        if (!this.openSelector()) return this.sourceUnavailable();
        this.currentPhase.set('idle');
        this.loadOptions();
      });
    } else if (this.returning) this.cancel();
    else this.loadOptions();
  }

  logout(): Observable<boolean> {
    const operation = this.operation;
    if (!operation) return this.auth.logout();
    this.auth.closeLocalSession();
    const logoutSelection = this.auth.sessionSelection();
    return this.http.delete(this.operationUrl(operation.preparation) + '/session', {
      headers: this.proofHeader(operation.preparation),
      credentials: 'omit',
    }).pipe(
      map(() => true),
      catchError(() => {
        if (logoutSelection.version === this.auth.sessionSelection().version) {
          this.auth.message.set(remoteLogoutUnknown);
        }
        return of(false);
      }),
    );
  }

  private source(): SelectorSource | null {
    const restoration = this.auth.contextRestoration();
    if (!restoration) return this.auth.contextTransitionSource();
    const selection = this.auth.sessionSelection();
    const expiresAt = restoration.kind === 'selection' ? restoration.expiresAt : Infinity;
    if (!this.auth.isCurrent(selection) || expiresAt <= Date.now()) return null;
    return { context: null, expiresAt, selection };
  }

  private openSelector(): boolean {
    const source = this.source();
    if (!source) return false;
    this.originSelection = source.selection;
    this.visibleOrigin.set(source.context);
    clearTimeout(this.originTimer);
    if (Number.isFinite(source.expiresAt)) this.originTimer = this.schedule(source.expiresAt, () => {
      this.visibleOrigin.set(null);
      if (!this.operation && this.phase() !== 'another-tab') this.auth.expire();
    });
    return true;
  }

  private updateOptions(source: SelectorSource, options: ContextOptions): boolean {
    const originAvailable = options.originStatus !== 'ineligible' && !!source.context &&
      this.matches(options.data, source.context);
    if (options.originStatus === 'ineligible') this.auth.markOriginIneligible(source.selection);
    this.visibleOrigin.set(originAvailable ? source.context : null);
    this.visibleOptions.set(options.data);
    this.currentPhase.set('selecting');
    return originAvailable;
  }

  private selectionHeaders(source: SelectorSource): Record<string, string> {
    return source.selection.refreshSlot ? this.auth.slotHeaders(source.selection) :
      source.token ? { Authorization: `Bearer ${source.token}` } : {};
  }

  private operationUrl(preparation: Preparation): string {
    return this.operations + '/' + encodeURIComponent(preparation.operationId);
  }

  private proofHeader(preparation: Preparation) {
    return { 'X-Context-Transition-Proof': preparation.proof };
  }

  private matches(options: ContextOption[], destination: Destination): boolean {
    return options.some((option) =>
      option.organizationId === destination.organizationId && option.roles.includes(destination.role),
    );
  }

  private sameDestination(left: Destination, right: Destination): boolean {
    return left.organizationId === right.organizationId && left.role === right.role;
  }

  private belongsTo(receipt: Receipt, preparation: Preparation): boolean {
    return receipt.operationId === preparation.operationId &&
      this.sameDestination(receipt.destination, preparation.destination) &&
      Date.parse(receipt.expiresAt) > Date.now();
  }

  private applyCommit(result: Committed, operation: Operation): void {
    if (!this.usable(operation)) return;
    if (result.state !== 'committed' || !this.belongsTo(result, operation.preparation) ||
      !result.session || !this.sameDestination(result.session.context, operation.preparation.destination) ||
      !result.session.accessToken || result.session.expiresIn <= 0) {
      throw new Error('A confirmação não corresponde ao destino preparado.');
    }
    this.auth.adoptContextSession(operation.selection, {
      ...result.session, refreshSlot: result.refreshSlot,
    });
  }

  private usable(operation: Operation): boolean {
    if (this.operation !== operation) return false;
    if (this.proofExpiry(operation.preparation) > Date.now() &&
      this.auth.isCurrent(operation.selection)) return true;
    this.invalidateProof(operation.selection);
    return false;
  }

  private invalidateProof(selection: SessionSelection): void {
    this.clearOperation();
    this.visibleOrigin.set(null);
    this.visibleOptions.set([]);
    this.currentMessage.set(inconclusive);
    if (this.auth.canResumeFromAnotherTab(selection)) {
      this.currentPhase.set('another-tab');
    } else if (this.source()) {
      this.returning = false;
      this.currentPhase.set('revalidating');
    } else {
      this.auth.expire(inconclusive + ' Entre novamente.');
    }
  }

  private sourceUnavailable(): void {
    if (this.originSelection) this.invalidateProof(this.originSelection);
    else this.auth.expire();
  }

  private handleSubmissionError(error: unknown, selection: SessionSelection): void {
    if (!this.auth.isCurrent(selection)) return this.invalidateProof(selection);
    if (this.operation) {
      if (error instanceof HttpErrorResponse && error.status === 403) {
        const code = error.error?.error?.code;
        if (code === 'FORBIDDEN') {
          this.returnToSelection('O destino ficou indisponível. Confira os vínculos para escolher novamente.');
        } else {
          this.unknown('Consulte o resultado da confirmação ou saia.');
        }
      } else if (this.permanentProofFailure(error)) {
        this.invalidateProof(selection);
      } else {
        this.unknown('Resultado desconhecido. Consulte o recibo antes de continuar.');
      }
      return;
    }
    this.returnToSelection('A confirmação não foi enviada. Confira os vínculos antes de escolher novamente.');
  }

  private optionFailure(error: unknown, selection: SessionSelection): void {
    if (!this.auth.isCurrent(selection)) return this.invalidateProof(selection);
    if (error instanceof HttpErrorResponse && error.status === 401) {
      this.auth.expire();
      return;
    }
    this.currentPhase.set('revalidating');
    this.currentMessage.set('Não foi possível revalidar os vínculos. Tente novamente ou saia.');
  }

  private returnToSelection(message: string): void {
    this.clearOperation();
    this.currentPhase.set('selecting');
    this.currentMessage.set(message);
    this.loadOptions();
  }

  private permanentProofFailure(error: unknown): boolean {
    return error instanceof HttpErrorResponse && [400, 401, 403, 404, 409].includes(error.status);
  }

  private unknown(message: string): void {
    this.currentPhase.set('unknown');
    this.currentMessage.set(message);
  }

  private proofExpiry(preparation: Preparation): number {
    return Math.min(Date.parse(preparation.expiresAt), Date.parse(preparation.authExpiresAt));
  }

  private schedule(deadline: number, action: () => void): ReturnType<typeof setTimeout> {
    return this.zone.runOutsideAngular(() => setTimeout(
      () => this.zone.run(action), Math.max(0, deadline - Date.now()),
    ));
  }

  private clearOperation(): void {
    clearTimeout(this.expiryTimer);
    this.operation = undefined;
  }

  private reset(): void {
    this.clearOperation();
    clearTimeout(this.originTimer);
    this.originSelection = undefined;
    this.returning = false;
    this.currentPhase.set('idle');
    this.visibleOptions.set([]);
    this.visibleOrigin.set(null);
    this.currentMessage.set('');
  }
}
