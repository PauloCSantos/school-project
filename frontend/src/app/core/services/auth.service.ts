import { Injectable, inject, signal } from '@angular/core';
import { HttpBackend, HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  Observable,
  EMPTY,
  Subject,
  catchError,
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
};

@Injectable({ providedIn: 'root' })
export class AuthService {
  // Session calls bypass interceptors to avoid recursive refresh and DI cycles.
  private readonly http = new HttpClient(inject(HttpBackend));
  private readonly base = inject(API_BASE_URL);
  private readonly router = inject(Router);
  private token: string | null = null;
  private expiresAt = 0;
  private sessionContext: SessionResponse['context'] | null = null;
  private sessionVersion = 0;
  private refreshFlight?: Observable<SessionResponse>;
  private restoreAllowed = true;
  private readonly sessionInvalidated = new Subject<void>();
  private readonly transitionActive = signal(false);
  readonly transitioning = this.transitionActive.asReadonly();
  readonly context = signal<SessionResponse['context'] | null>(null);
  readonly message = signal<string | null>(null);
  readonly contextChanged = new Subject<void>();
  generation = 0;
  constructor() {
    localStorage.removeItem('auth.token');
  }

  setSession(session: SessionResponse): void {
    this.clearLocal();
    this.restoreAllowed = true;
    this.apply(session);
    this.message.set(null);
  }
  private apply(session: SessionResponse): void {
    this.token = session.accessToken;
    const absoluteDeadline = 'authExpiresAt' in session
      ? Date.parse(String(session.authExpiresAt))
      : Infinity;
    this.expiresAt = Math.min(Date.now() + session.expiresIn * 1000, absoluteDeadline);
    this.sessionContext = session.context;
    if (!this.transitioning()) this.context.set(session.context);
  }
  getToken(): string | null {
    return this.transitioning() ? null : this.token;
  }
  isAuthenticated(): boolean {
    return !!this.getToken() && this.expiresAt > Date.now();
  }
  needsRefresh(): boolean {
    return !this.token || this.expiresAt <= Date.now() + 15_000;
  }
  private clearLocal(): void {
    this.sessionVersion++;
    this.refreshFlight = undefined;
    this.token = null;
    this.expiresAt = 0;
    this.sessionContext = null;
    this.transitionActive.set(false);
    this.sessionInvalidated.next();
    this.clearContext();
  }
  private clearContext(): void {
    this.generation++;
    this.context.set(null);
    this.contextChanged.next();
  }
  beginContextTransition(): Observable<boolean> {
    if (!this.isAuthenticated()) return of(false);
    const flight = this.refreshFlight;
    this.transitionActive.set(true);
    this.clearContext();
    return flight
      ? flight.pipe(map(() => this.contextTransitionSource() !== null), catchError(() => of(false)))
      : of(true);
  }
  contextTransitionSource() {
    if (!this.transitioning() || !this.token || !this.sessionContext || this.expiresAt <= Date.now())
      return null;
    return { token: this.token, context: this.sessionContext, expiresAt: this.expiresAt };
  }
  resumeContextTransition(): boolean {
    const source = this.contextTransitionSource();
    if (!source) return false;
    this.transitionActive.set(false);
    this.context.set(source.context);
    return true;
  }
  clearToken(): void {
    this.clearLocal();
  }
  expire(message = 'Sua sessão terminou. Entre novamente.'): void {
    this.clearLocal();
    this.restoreAllowed = false;
    this.message.set(message);
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  refresh(redirectOnFailure = true): Observable<SessionResponse> {
    if (!this.restoreAllowed || this.transitioning())
      return throwError(() => new Error('A sessão não pode ser renovada agora.'));
    if (this.refreshFlight) return this.refreshFlight;
    const version = this.sessionVersion;
    const flight = this.http
      .post<SessionResponse>(
        this.base + '/api/v1/auth/sessions/refresh',
        {},
        { withCredentials: true },
      )
      .pipe(
        takeUntil(this.sessionInvalidated),
        tap((session) => {
          if (version !== this.sessionVersion) throw new Error('Contexto encerrado.');
          this.apply(session);
        }),
        catchError((error) => {
          // Obsolete requests must not update even their callers' UI state.
          if (version !== this.sessionVersion) return EMPTY;
          if (version === this.sessionVersion) {
            if (redirectOnFailure) this.expire();
            else {
              // Route guards decide navigation when an anonymous visit has no session.
              this.clearLocal();
              this.restoreAllowed = false;
            }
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
  // Explicit recovery after an unconfirmed session creation is a user action.
  checkSession(): Observable<SessionResponse> {
    if (this.transitioning()) return throwError(() => new Error('Troca de contexto em curso.'));
    this.restoreAllowed = true;
    return this.refresh(false);
  }
  ensureSession(): Observable<boolean> {
    if (this.transitioning()) return of(false);
    if (this.isAuthenticated()) return of(true);
    return this.refresh(false).pipe(
      map(() => true),
      catchError(() => of(false)),
    );
  }
  logout(resolveCommittedBearer?: () => Observable<string | null>): Observable<boolean> {
    const token = this.token;
    this.restoreAllowed = false;
    this.clearLocal();
    const generation = this.generation;
    this.message.set(null);
    const revoke = (bearer: string) =>
      this.http.delete(this.base + '/api/v1/auth/sessions/current', {
        withCredentials: true,
        headers: { Authorization: `Bearer ${bearer}` },
      });
    if (!token) return of(true);
    return revoke(token).pipe(
        catchError((error) => {
          if (!resolveCommittedBearer || !(error instanceof HttpErrorResponse) || error.status !== 401)
            return throwError(() => error);
          return resolveCommittedBearer().pipe(
            switchMap((bearer) => bearer ? revoke(bearer) : throwError(() => error)),
          );
        }),
        takeUntil(this.contextChanged),
        map(() => true),
        catchError(() => {
          if (generation === this.generation)
            this.message.set(
              'O acesso local foi encerrado. Não foi possível confirmar o encerramento no servidor.',
            );
          return of(false);
        }),
      );
  }
}
