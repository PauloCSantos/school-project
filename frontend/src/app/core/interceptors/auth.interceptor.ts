import { HttpContextToken, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, catchError, of, switchMap, takeUntil, throwError } from 'rxjs';
import { AuthService } from '../services/auth.service';
import { API_BASE_URL } from '../tokens/api-base-url.token';
export const SKIP_AUTH = new HttpContextToken<boolean>(() => false);

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService),
    router = inject(Router),
    base = inject(API_BASE_URL);
  const api = new URL(base, location.origin),
    target = new URL(req.url, location.origin);
  const allowed =
    target.origin === api.origin &&
    (target.pathname === api.pathname.replace(/\/$/, '') ||
      target.pathname.startsWith(api.pathname.replace(/\/$/, '') + '/'));
  if (!allowed || req.context.get(SKIP_AUTH)) return next(req);
  const generation = auth.generation;
  const entry: Observable<unknown> = auth.needsRefresh() ? auth.refresh() : of(null);
  const expire = (error: unknown) => {
    if (generation === auth.generation) auth.expire();
    router.navigate(['/login'], { replaceUrl: true });
    return throwError(() => error);
  };
  return entry.pipe(
    switchMap(() => {
      if (generation !== auth.generation) return throwError(() => new Error('Contexto encerrado.'));
      const token = auth.getToken();
      return next(
        token ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req,
      ).pipe(
        catchError((error) => {
          if (!(error instanceof HttpErrorResponse) || error.status !== 401)
            return throwError(() => error);
          return auth.refresh().pipe(
            switchMap(() => {
              // Only read requests can be replayed. Mutations require explicit retry by the user.
              if (!['GET', 'HEAD'].includes(req.method)) return throwError(() => error);
              return next(
                req.clone({ setHeaders: { Authorization: `Bearer ${auth.getToken()}` } }),
              );
            }),
            catchError((second) => {
              if (second instanceof HttpErrorResponse && second.status !== 401)
                return throwError(() => second);
              if (auth.isAuthenticated() && !['GET', 'HEAD'].includes(req.method))
                return throwError(() => error);
              return expire(second);
            }),
          );
        }),
      );
    }),
    catchError((error) => {
      if (!auth.isAuthenticated() && generation === auth.generation) return expire(error);
      return throwError(() => error);
    }),
    takeUntil(auth.contextChanged),
  );
};
