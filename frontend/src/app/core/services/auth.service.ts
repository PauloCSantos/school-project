import { DestroyRef, Injectable, InjectionToken, inject, signal } from '@angular/core';
import { HttpBackend, HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  Observable,
  EMPTY,
  Subject,
  Subscription,
  catchError,
  defer,
  finalize,
  map,
  of,
  shareReplay,
  switchMap,
  tap,
  takeUntil,
  throwError,
} from 'rxjs';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { Router } from '@angular/router';
import { ApiError } from '../interceptors/api-error.interceptor';
import { mapHttpError } from '../mappers/http-error.mapper';
import { Role } from '../../domain/users/role.type';

export type SessionResponse = {
  accessToken: string;
  expiresIn: number;
  context: { organizationId: string; role: Role };
  refreshSlot?: string;
  authExpiresAt?: string;
};

type SelectionSession = { originStatus: 'ineligible'; authExpiresAt: string; refreshSlot: string };
export type ContextOptions = { data: { organizationId: string; roles: Role[] }[]; originStatus?: 'eligible' | 'ineligible' };
type Restoration = { kind: 'retry' } | { kind: 'selection'; expiresAt: number; options?: ContextOptions };

type BrowserSession = { revision: number; family: string | null; refreshSlot?: string };
export type SessionSelection = { version: number; browser: BrowserSession | null; refreshSlot?: string };
export const CONTEXT_REFRESH_SLOT = 'X-Context-Refresh-Slot';
export type SessionLocks = {
  run(name: string, signal: AbortSignal, operation: () => Promise<void>): Promise<void>;
};
export const SESSION_LOCKS = new InjectionToken<SessionLocks | undefined>('Cross-tab auth session locks', {
  providedIn: 'root',
  factory: () => {
    const locks = navigator.locks;
    return locks && {
      run: async (name, abortSignal, operation) => {
        await locks.request(name, { signal: abortSignal }, operation);
      },
    };
  },
});
const coordinationMessage = 'Não foi possível coordenar a sessão entre abas. Entre novamente.';
const slotPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class SuspendedSessionError extends Error {}

class SessionSelectionError extends Error {
  constructor() {
    super(coordinationMessage);
  }
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  // Session calls bypass interceptors to avoid recursive refresh and DI cycles.
  private readonly http = new HttpClient(inject(HttpBackend));
  private readonly base = inject(API_BASE_URL);
  private readonly router = inject(Router);
  private readonly locks = inject(SESSION_LOCKS);
  private readonly storageKey = `schoolproject.session:${new URL(this.base, location.origin).href}`;
  private readonly suspendedKey = `${this.storageKey}:suspended`;
  private browserSession: BrowserSession | null = null;
  private loginSelection?: SessionSelection;
  private refreshSlot?: string;
  private token: string | null = null;
  private expiresAt = 0;
  private authDeadline = Infinity;
  private sessionContext: SessionResponse['context'] | null = null;
  private sessionVersion = 0;
  private refreshFlight?: Observable<SessionResponse>;
  private restoreAllowed = true;
  private readonly sessionInvalidated = new Subject<void>();
  private readonly restoration = signal<Restoration | null>(null);
  readonly contextRestoration = this.restoration.asReadonly();
  private readonly transitionActive = signal(false);
  readonly transitioning = this.transitionActive.asReadonly();
  readonly context = signal<SessionResponse['context'] | null>(null);
  readonly message = signal<string | null>(null);
  readonly contextChanged = new Subject<void>();
  readonly browserSelectionChanged = new Subject<void>();
  generation = 0;

  constructor() {
    try {
      localStorage.removeItem('auth.token');
      this.browserSession = this.readBrowserSession();
      if (sessionStorage.getItem(this.suspendedKey) === '1') {
        this.restoreAllowed = false;
        this.message.set('A troca ficou inconclusiva. Entre novamente.');
      }
    } catch {
      // Protected operations verify coordination before sending credentials.
    }
    const changed = (event: StorageEvent) => {
      if (event.key !== this.storageKey && event.key !== null) return;
      this.browserSelectionChanged.next();
      if (!this.transitioning() && this.token && !this.isCurrent(this.sessionSelection()))
        this.expire(coordinationMessage);
    };
    window.addEventListener('storage', changed);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', changed));
  }

  setSession(session: SessionResponse): void {
    const login = this.loginSelection;
    if (login) {
      this.publishSelection(login, crypto.randomUUID(), session.refreshSlot);
      this.loginSelection = undefined;
    }
    this.clearLocal();
    this.rememberSuspension(false);
    this.restoreAllowed = true;
    this.apply(session);
    this.message.set(null);
  }

  private apply(session: SessionResponse): void {
    this.token = session.accessToken;
    this.authDeadline = session.authExpiresAt ? Date.parse(session.authExpiresAt) : Infinity;
    this.refreshSlot = session.refreshSlot;
    this.expiresAt = Math.min(Date.now() + session.expiresIn * 1000, this.authDeadline);
    this.sessionContext = session.context;
    if (!this.transitioning()) this.context.set(session.context);
  }

  getToken(): string | null {
    return this.transitioning() || !this.isCurrent(this.sessionSelection()) ? null : this.token;
  }

  isAuthenticated(): boolean {
    return !!this.getToken() && this.expiresAt > Date.now();
  }

  needsRefresh(): boolean {
    return !this.getToken() || this.expiresAt <= Date.now() + 15_000;
  }

  private clearLocal(): void {
    this.sessionVersion++;
    this.refreshFlight = undefined;
    this.token = null;
    this.refreshSlot = undefined;
    this.expiresAt = 0;
    this.authDeadline = Infinity;
    this.sessionContext = null;
    this.transitionActive.set(false);
    this.restoration.set(null);
    this.sessionInvalidated.next();
    this.clearContext();
  }

  private clearContext(): void {
    this.generation++;
    this.context.set(null);
    this.contextChanged.next();
  }

  beginContextTransition(): Observable<boolean> {
    if (!this.transitionSource()) {
      const selection = this.sessionSelection();
      if (selection.refreshSlot || !this.token || !this.sessionContext || !this.isCurrent(selection))
        return of(false);
      return this.suspendContextTransition(this.refresh(false));
    }
    return this.suspendContextTransition();
  }

  private suspendContextTransition(flight = this.refreshFlight): Observable<boolean> {
    this.transitionActive.set(true);
    this.rememberSuspension(true);
    this.clearContext();
    return flight
      ? flight.pipe(map(() => this.contextTransitionSource() !== null), catchError(() => of(false)))
      : of(true);
  }

  contextTransitionSource() {
    return this.transitioning() ? this.transitionSource() : null;
  }

  private transitionSource() {
    const selection = this.sessionSelection();
    const expiresAt = selection.refreshSlot ? this.authDeadline : this.expiresAt;
    if (!this.token || !this.sessionContext ||
      expiresAt <= Date.now() || !this.isCurrent(selection)) return null;
    return { token: this.token, context: this.sessionContext, expiresAt, selection };
  }

  resumeContextTransition(): boolean {
    const source = this.contextTransitionSource();
    if (!source) return false;
    this.transitionActive.set(false);
    this.rememberSuspension(false);
    this.context.set(source.context);
    return true;
  }

  retainProofSuspension(): void {
    this.rememberSuspension(true);
  }

  clearToken(): void {
    this.clearLocal();
  }

  expire(message = 'Sua sessão terminou. Entre novamente.'): void {
    this.closeLocalSession(message);
    void this.router.navigate(['/login'], { replaceUrl: true });
  }

  closeLocalSession(message: string | null = null): void {
    this.clearLocal();
    this.restoreAllowed = false;
    this.message.set(message);
  }

  private rememberSuspension(suspend: boolean): void {
    try {
      if (suspend) sessionStorage.setItem(this.suspendedKey, '1');
      else sessionStorage.removeItem(this.suspendedKey);
    } catch {
      // A reloaded selector also refuses to renew without its in-memory source.
    }
  }

  sessionSelection(): SessionSelection {
    return {
      version: this.sessionVersion,
      browser: this.browserSession,
      refreshSlot: this.refreshSlot ?? this.browserSession?.refreshSlot,
    };
  }

  private readBrowserSession(): BrowserSession | null {
    const encoded = localStorage.getItem(this.storageKey);
    if (encoded === null) return null;
    const value = JSON.parse(encoded) as BrowserSession | null;
    if (
      !value || !Number.isSafeInteger(value.revision) || value.revision < 1 ||
      (value.family !== null && (typeof value.family !== 'string' || !slotPattern.test(value.family))) ||
      (value.refreshSlot !== undefined &&
        (typeof value.refreshSlot !== 'string' || !slotPattern.test(value.refreshSlot))) ||
      (value.family === null && value.refreshSlot !== undefined)
    ) throw new SessionSelectionError();
    return value;
  }

  isCurrent(selection: SessionSelection): boolean {
    if (selection.version !== this.sessionVersion) return false;
    try {
      const current = this.readBrowserSession();
      return current?.revision === selection.browser?.revision &&
        current?.family === selection.browser?.family &&
        current?.refreshSlot === selection.browser?.refreshSlot;
    } catch {
      return false;
    }
  }

  private requireCurrent(selection: SessionSelection): void {
    if (!this.isCurrent(selection)) throw new SessionSelectionError();
  }

  private publishSelection(selection: SessionSelection, family: string | null, refreshSlot?: string): void {
    this.requireCurrent(selection);
    if (refreshSlot !== undefined && !slotPattern.test(refreshSlot)) throw new SessionSelectionError();
    const current = { revision: (selection.browser?.revision ?? 0) + 1, family, refreshSlot };
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(current));
    } catch {
      throw new SessionSelectionError();
    }
    this.browserSession = current;
  }

  private requireEntry(): void {
    this.clearLocal();
    this.restoreAllowed = false;
    this.message.set(coordinationMessage);
  }

  coordinateSession<T>(selection: SessionSelection, operation: () => Observable<T>): Observable<T> {
    return this.withSessionLock(() => {
      this.requireCurrent(selection);
      return operation();
    });
  }

  private withSessionLock<T>(operation: () => Observable<T>): Observable<T> {
    return new Observable<T>((observer) => {
      if (!this.locks) {
        observer.error(new SessionSelectionError());
        return;
      }
      const waiting = new AbortController();
      let request: Subscription | undefined;
      let unlock: (() => void) | undefined;
      void this.locks.run(this.storageKey, waiting.signal, () => new Promise<void>((done) => {
        if (observer.closed) {
          done();
          return;
        }
        unlock = done;
        request = defer(operation).pipe(finalize(done)).subscribe(observer);
      })).catch(() => {
        if (!observer.closed) observer.error(new SessionSelectionError());
      });
      return () => {
        if (!unlock) waiting.abort();
        else {
          request?.unsubscribe();
          unlock();
        }
      };
    });
  }

  coordinateLogin<T>(operation: () => Observable<T>): Observable<T> {
    return defer(() => {
      const version = this.sessionVersion;
      return this.withSessionLock(() => {
        // A deliberate login can replace the browser's latest selection once the previous writer finishes.
        if (version !== this.sessionVersion) throw new SessionSelectionError();
        this.loginSelection = { version, browser: this.readBrowserSession() };
        return operation().pipe(finalize(() => { this.loginSelection = undefined; }));
      });
    });
  }

  adoptContextSession(selection: SessionSelection, session: SessionResponse): void {
    if (!session.refreshSlot ||
      session.refreshSlot === selection.refreshSlot || !(Date.parse(session.authExpiresAt ?? '') > Date.now()))
      throw new SessionSelectionError();
    this.publishSelection(selection, selection.browser?.family ?? crypto.randomUUID(), session.refreshSlot);
    this.setSession(session);
  }

  canResumeFromAnotherTab(origin: SessionSelection): boolean {
    try {
      const current = this.readBrowserSession();
      return origin.version === this.sessionVersion && !!origin.browser?.family &&
        current?.family === origin.browser.family && current.revision > origin.browser.revision;
    } catch {
      return false;
    }
  }

  resumeFromAnotherTab(origin: SessionSelection): Observable<SessionResponse> {
    return this.withSessionLock(() => {
      if (!this.canResumeFromAnotherTab(origin)) throw new SessionSelectionError();
      const browser = this.readBrowserSession();
      const selection = { version: origin.version, browser, refreshSlot: browser?.refreshSlot };
      return this.http.post<SessionResponse>(this.base + '/api/v1/auth/sessions/refresh', {}, {
        withCredentials: true,
        headers: this.slotHeaders(selection),
      }).pipe(tap((session) => {
        if (selection.refreshSlot && (!session.refreshSlot || selection.refreshSlot === session.refreshSlot))
          throw new SessionSelectionError();
        this.publishSelection(selection, browser!.family, session.refreshSlot);
        this.setSession(session);
      }));
    });
  }

  slotHeaders(selection: SessionSelection): Record<string, string> {
    return selection.refreshSlot ? { [CONTEXT_REFRESH_SLOT]: selection.refreshSlot } : {};
  }

  contextOptions(selection: SessionSelection, token?: string): Observable<ContextOptions> {
    return defer(() => {
      this.requireCurrent(selection);
      if (!selection.refreshSlot && !token) throw new SessionSelectionError();
      return this.http.get<ContextOptions>(this.base + '/api/v1/auth/context-options', {
        withCredentials: !!selection.refreshSlot,
        headers: selection.refreshSlot ? this.slotHeaders(selection) : { Authorization: `Bearer ${token}` },
      }).pipe(tap(() => this.requireCurrent(selection)));
    });
  }

  markOriginIneligible(selection: SessionSelection, options?: ContextOptions): void {
    this.requireCurrent(selection);
    if (!selection.refreshSlot) return;
    this.suspendRestoration({
      kind: 'selection',
      expiresAt: this.authDeadline,
      ...(options ? { options } : {}),
    });
  }

  private suspendRestoration(restoration: Restoration): void {
    const alreadySuspended = this.transitioning();
    this.transitionActive.set(true);
    this.token = null;
    this.sessionContext = null;
    this.expiresAt = 0;
    this.restoration.set(restoration);
    if (!alreadySuspended) this.clearContext();
  }

  retryContextRestoration(): Observable<boolean> {
    return this.renew(false, true).pipe(map(() => true), catchError(() => of(false)));
  }

  refresh(redirectOnFailure = true): Observable<SessionResponse> {
    return this.renew(redirectOnFailure, false);
  }

  refreshForContextReturn(): Observable<SessionResponse> {
    return this.renew(true, false, true);
  }

  private renew(
    redirectOnFailure: boolean,
    retry: boolean,
    keepContextOnUnavailable = false,
  ): Observable<SessionResponse> {
    if (!this.restoreAllowed || (this.transitioning() && (!retry || this.restoration()?.kind !== 'retry')))
      return throwError(() => new Error('A sessão não pode ser renovada agora.'));
    if (this.refreshFlight) return this.refreshFlight;
    const selection = this.sessionSelection();
    if (selection.browser?.family === null) return throwError(() => new SessionSelectionError());
    const flight = this.coordinateSession(selection, () => this.http
      .post<SessionResponse | SelectionSession>(
        this.base + '/api/v1/auth/sessions/refresh',
        selection.refreshSlot ? {} : { sessionMode: 'slot' },
        { withCredentials: true, headers: this.slotHeaders(selection) },
      ).pipe(
        catchError((error: unknown) => {
          if (!(error instanceof HttpErrorResponse) || error.status !== 401 || !selection.refreshSlot)
            return throwError(() => error);
          return this.contextOptions(selection).pipe(switchMap((options) => {
            this.suspendRestoration(options.originStatus === 'ineligible'
              ? { kind: 'selection', expiresAt: this.authDeadline, options }
              : { kind: 'retry' });
            return throwError(() => new SuspendedSessionError());
          }));
        }),
        map((session) => {
          const family = selection.browser?.family ?? crypto.randomUUID();
          if ('originStatus' in session) {
            const expiresAt = Date.parse(session.authExpiresAt);
            if (selection.refreshSlot || session.originStatus !== 'ineligible' ||
                !slotPattern.test(session.refreshSlot) || !(expiresAt > Date.now()))
              throw new SessionSelectionError();
            this.publishSelection(selection, family, session.refreshSlot);
            this.refreshSlot = session.refreshSlot;
            this.authDeadline = expiresAt;
            this.suspendRestoration({ kind: 'selection', expiresAt });
            throw new SuspendedSessionError();
          }
          if (selection.refreshSlot && (!session.refreshSlot || session.refreshSlot === selection.refreshSlot))
            throw new SessionSelectionError();
          this.publishSelection(selection, family, session.refreshSlot);
          if (retry) {
            this.transitionActive.set(false);
            this.restoration.set(null);
            this.rememberSuspension(false);
          }
          this.apply(session);
          return session;
        }),
      ))
      .pipe(
        takeUntil(this.sessionInvalidated),
        catchError((error: unknown) => {
          if (selection.version !== this.sessionVersion) return EMPTY;
          if (keepContextOnUnavailable && error instanceof HttpErrorResponse &&
              (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500) &&
              this.isCurrent(selection)) return throwError(() => error);
          if (error instanceof SuspendedSessionError ||
              (error instanceof HttpErrorResponse && error.status === 503 && this.isCurrent(selection))) {
            if (!(error instanceof SuspendedSessionError)) this.suspendRestoration({ kind: 'retry' });
            if (redirectOnFailure) void this.router.navigate(['/context-switch'], { replaceUrl: true });
            return throwError(() => new SuspendedSessionError());
          }
          if (error instanceof SessionSelectionError) {
            if (redirectOnFailure || retry) this.expire(coordinationMessage);
            else this.requireEntry();
          } else if (redirectOnFailure || retry) this.expire();
          else {
            this.clearLocal();
            this.restoreAllowed = false;
          }
          return throwError(() =>
            error instanceof HttpErrorResponse ? new ApiError(mapHttpError(error)) : error,
          );
        }),
        finalize(() => {
          if (this.refreshFlight === flight) this.refreshFlight = undefined;
        }),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    this.refreshFlight = flight;
    return flight;
  }

  ensureSession(): Observable<boolean> {
    if (this.transitioning()) return of(false);
    if (this.isAuthenticated()) return of(true);
    return this.refresh(false).pipe(
      map(() => true),
      catchError(() => of(false)),
    );
  }

  changeOwnPassword(currentPassword: string, newPassword: string): Observable<void> {
    return this.ensureSession().pipe(
      switchMap((active) => {
        const bearer = this.getToken();
        if (!active || !bearer) return throwError(() => new Error('Entre novamente para alterar a senha.'));
        const selection = this.sessionSelection();
        return this.coordinateSession(selection, () => this.http.put<void>(
          this.base + '/api/v1/auth/credentials/password', { currentPassword, newPassword }, {
            withCredentials: true,
            observe: 'response',
            headers: { Authorization: `Bearer ${bearer}`, ...this.slotHeaders(selection) },
          },
        ).pipe(
          tap((response) => {
            if (response.status !== 204)
              throw new HttpErrorResponse({ status: response.status, error: 'Confirmação de senha inválida.' });
            this.publishSelection(selection, null);
            this.expire('Senha alterada. Entre novamente com a nova senha.');
          }),
          map(() => undefined),
          catchError((error: unknown) => {
            if (this.isCurrent(selection) && error instanceof HttpErrorResponse &&
              (error.status === 0 || error.status === 408 || error.status >= 500 ||
                (error.status >= 200 && error.status < 300))) {
              this.expire('Não foi possível confirmar a alteração de senha. Entre novamente.');
            }
            return throwError(() => error);
          }),
        ));
      }),
      catchError((error: unknown) => throwError(() =>
        error instanceof HttpErrorResponse ? new ApiError(mapHttpError(error)) : error)),
    );
  }

  logout(): Observable<boolean> {
    const token = this.token;
    const wasRestoring = this.restoration() !== null;
    const previousSlot = this.sessionSelection().refreshSlot;
    this.closeLocalSession();
    const selection = { ...this.sessionSelection(), refreshSlot: previousSlot };
    this.message.set(null);
    if (!token && !previousSlot) {
      if (wasRestoring) this.message.set(
        'O acesso local foi encerrado. Não foi possível confirmar o encerramento no servidor.',
      );
      return of(!wasRestoring);
    }
    const headers = previousSlot ? this.slotHeaders(selection) : { Authorization: `Bearer ${token}` };
    return this.coordinateSession(selection, () => this.http.delete(this.base + '/api/v1/auth/sessions/current', {
      withCredentials: true,
      headers,
    }).pipe(
      tap(() => this.publishSelection(selection, null)),
    )).pipe(
      takeUntil(this.contextChanged),
      map(() => true),
      catchError(() => {
        if (selection.version === this.sessionVersion)
          this.message.set(
            'O acesso local foi encerrado. Não foi possível confirmar o encerramento no servidor.',
          );
        return of(false);
      }),
    );
  }
}
