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
  private refreshFlight?: Observable<SessionResponse>;
  private restoreAllowed = true;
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
    this.expiresAt = Date.now() + session.expiresIn * 1000;
    this.context.set(session.context);
  }
  getToken(): string | null {
    return this.token;
  }
  isAuthenticated(): boolean {
    return !!this.token && this.expiresAt > Date.now();
  }
  needsRefresh(): boolean {
    return !this.token || this.expiresAt <= Date.now() + 15_000;
  }
  private clearLocal(): void {
    this.generation++;
    this.refreshFlight = undefined;
    this.token = null;
    this.expiresAt = 0;
    this.context.set(null);
    this.contextChanged.next();
  }
  clearToken(): void {
    this.clearLocal();
  }
  expire(): void {
    this.clearLocal();
    this.restoreAllowed = false;
    this.message.set('Sua sessão terminou. Entre novamente.');
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  refresh(redirectOnFailure = true): Observable<SessionResponse> {
    if (!this.restoreAllowed) return throwError(() => new Error('Nova entrada necessária.'));
    if (this.refreshFlight) return this.refreshFlight;
    const generation = this.generation;
    const flight = this.http
      .post<SessionResponse>(
        this.base + '/api/v1/auth/sessions/refresh',
        {},
        { withCredentials: true },
      )
      .pipe(
        takeUntil(this.contextChanged),
        tap((session) => {
          if (generation !== this.generation) throw new Error('Contexto encerrado.');
          this.apply(session);
        }),
        catchError((error) => {
          // Obsolete requests must not update even their callers' UI state.
          if (generation !== this.generation) return EMPTY;
          if (generation === this.generation) {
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
    this.restoreAllowed = true;
    return this.refresh(false);
  }
  ensureSession(): Observable<boolean> {
    if (this.isAuthenticated()) return of(true);
    return this.refresh(false).pipe(
      map(() => true),
      catchError(() => of(false)),
    );
  }
  logout(): Observable<boolean> {
    const token = this.token;
    this.restoreAllowed = false;
    this.clearLocal();
    const generation = this.generation;
    this.message.set(null);
    if (!token) return of(true);
    return this.http
      .delete(this.base + '/api/v1/auth/sessions/current', {
        withCredentials: true,
        headers: { Authorization: `Bearer ${token}` },
      })
      .pipe(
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
