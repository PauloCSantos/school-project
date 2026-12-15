import { HttpContextToken, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Observable, catchError, of, switchMap, takeUntil, throwError } from 'rxjs';
import { AuthService } from '../services/auth.service';
import { API_BASE_URL } from '../tokens/api-base-url.token';
export const SKIP_AUTH = new HttpContextToken<boolean>(() => false);

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService),
    base = inject(API_BASE_URL);
  const api = new URL(base, location.origin),
    target = new URL(req.url, location.origin);
  const allowed =
    target.origin === api.origin &&
    (target.pathname === api.pathname.replace(/\/$/, '') ||
      target.pathname.startsWith(api.pathname.replace(/\/$/, '') + '/'));
  if (!allowed) return next(req);
  const skip = req.context.get(SKIP_AUTH);
  const relativePath = target.pathname.slice(api.pathname.replace(/\/$/, '').length);
  const publicIdentity = req.method === 'POST' && [
    '/registerTenant', '/api/v1/auth/context-options', '/api/v1/auth/sessions',
  ].includes(relativePath);
  if (publicIdentity && relativePath === '/api/v1/auth/sessions')
    return auth.coordinateLogin(() => next(req));
  const proofOperation = /^\/api\/v1\/auth\/context-transitions\/[^/]+(?:\/confirm|\/session)?$/.test(relativePath) ||
    relativePath.startsWith('/api/v1/auth/assisted-first-access/');
  if (proofOperation || (skip && (!auth.transitioning() || publicIdentity))) return next(req);
  if (auth.transitioning())
    return throwError(() => new HttpErrorResponse({ status: 403, statusText: 'Troca de contexto em curso' }));
  const generation = auth.generation;
  const entry: Observable<unknown> = auth.needsRefresh() ? auth.refresh() : of(null);
  const expire = (error: unknown) => {
    if (generation === auth.generation) auth.expire();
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
