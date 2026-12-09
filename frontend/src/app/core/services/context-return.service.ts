import { HttpBackend, HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PRIMARY_OUTLET, Router } from '@angular/router';
import { Observable, catchError, forkJoin, map, of, switchMap } from 'rxjs';
import { Role } from '../../domain/users/role.type';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { AuthService, ContextOptions, SessionResponse, SessionSelection } from './auth.service';

type Destination = SessionResponse['context'];
type Area = {
  resources: readonly string[];
  roles?: readonly Role[];
  managerResources?: readonly string[];
  teacherResources?: readonly string[];
};
type ReturnDecision =
  | { kind: 'open'; path: string; outsideScope?: boolean }
  | { kind: 'retry' }
  | { kind: 'sign-in' }
  | { kind: 'select'; selection: SessionSelection; options: ContextOptions };

const managers: readonly Role[] = ['master', 'administrator'];
const academicReaders: readonly Role[] = [...managers, 'teacher', 'student'];
const areas = new Map<string, Area>([
  ['/profile', { resources: ['people', 'memberships'] }],
  ['/users', { roles: managers, resources: ['people', 'memberships'] }],
  ['/eventos', { resources: ['events', 'memberships'] }],
  ['/lessons', {
    roles: academicReaders,
    resources: ['lessons', 'subjects'],
    managerResources: ['profiles/teacher', 'profiles/student', 'memberships'],
    teacherResources: ['profiles/teacher'],
  }],
  ['/schedules', {
    roles: academicReaders,
    resources: ['schedules', 'curricula', 'subjects', 'lessons'],
    managerResources: ['profiles/student', 'memberships'],
  }],
  ['/academic-structure', { roles: academicReaders, resources: ['subjects', 'curricula'] }],
  ['/academic-records', {
    roles: academicReaders,
    resources: ['lessons', 'evaluations', 'grades', 'attendance-occurrences'],
  }],
  ['/consulta-academica', { roles: academicReaders, resources: ['academic-view'] }],
]);
const aliases = new Map([['/perfil', '/profile'], ['/pessoas', '/users']]);

@Injectable({ providedIn: 'root' })
export class ContextReturnService {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly http = new HttpClient(inject(HttpBackend));
  private readonly api = inject(API_BASE_URL) + '/api/v1/';
  private readonly active = signal(false);
  readonly suspended = this.active.asReadonly();

  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed()).subscribe(() => {
      if (!this.auth.context()) this.release();
    });
  }

  originPath(url: unknown): string | null {
    if (typeof url !== 'string' || !url.startsWith('/')) return null;
    const primary = this.router.parseUrl(url).root.children[PRIMARY_OUTLET];
    if (primary?.segments.length !== 1 || Object.keys(primary.children).length) return null;
    const original = '/' + primary.segments[0].path;
    const path = aliases.get(original) ?? original;
    return areas.has(path) ? path : null;
  }

  fallback(role: Role): string {
    return managers.includes(role) ? '/users' : '/profile';
  }

  release(): void {
    this.active.set(false);
  }

  verify(path: string, context: Destination): Observable<ReturnDecision> {
    this.active.set(true);
    const ready: Observable<SessionResponse | null> = this.auth.isAuthenticated()
      ? of(null)
      : this.auth.refreshForContextReturn();
    return ready.pipe(
      switchMap((): Observable<ReturnDecision> => {
        const token = this.auth.getToken();
        const current = this.auth.context();
        if (!token || current?.organizationId !== context.organizationId ||
            current.role !== context.role) return of({ kind: 'sign-in' });
        return this.probe(path, context, token);
      }),
      catchError((error: unknown) => of<ReturnDecision>(
        error instanceof HttpErrorResponse ? this.failure(error) : { kind: 'sign-in' },
      )),
    );
  }

  private probe(path: string, context: Destination, token: string): Observable<ReturnDecision> {
    const selection = this.auth.sessionSelection();
    const request = { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' } as const;
    const area = areas.get(path);
    return this.auth.contextOptions(selection, token).pipe(
      switchMap((options): Observable<ReturnDecision> => {
        if (!this.auth.isCurrent(selection)) return of({ kind: 'sign-in' });
        if (options.originStatus === 'ineligible' && selection.refreshSlot) {
          return of({ kind: 'select', selection, options });
        }
        if (!options.data.some((option) =>
          option.organizationId === context.organizationId && option.roles.includes(context.role))) {
          return of({ kind: 'sign-in' });
        }
        if (!area || (area.roles && !area.roles.includes(context.role))) {
          return of({ kind: 'open', path: this.fallback(context.role), outsideScope: true });
        }
        const resources = [
          ...area.resources,
          ...(managers.includes(context.role) ? area.managerResources ?? [] : []),
          ...(context.role === 'teacher' ? area.teacherResources ?? [] : []),
        ];
        return forkJoin(resources.map((resource) => this.http.get(this.api + resource, {
          ...request,
          params: this.probeParams(resource),
        }))).pipe(
          map(() => ({ kind: 'open', path }) as const),
          catchError((error: unknown): Observable<ReturnDecision> => {
            if (error instanceof HttpErrorResponse) {
              if ([403, 404].includes(error.status)) {
                return of({ kind: 'open', path: this.fallback(context.role), outsideScope: true });
              }
              if (error.status === 401 && selection.refreshSlot) {
                return this.auth.contextOptions(selection).pipe(
                  map((options): ReturnDecision => options.originStatus === 'ineligible'
                    ? { kind: 'select', selection, options }
                    : { kind: 'retry' }),
                  catchError((optionError: unknown) => of(this.failure(optionError))),
                );
              }
            }
            return of(this.failure(error));
          }),
        );
      }),
      catchError((error: unknown) => of(this.failure(error))),
      map((decision) => this.auth.isCurrent(selection) ? decision : { kind: 'sign-in' }),
    );
  }

  private failure(error: unknown): ReturnDecision {
    return error instanceof HttpErrorResponse && error.status === 401
      ? { kind: 'sign-in' }
      : { kind: 'retry' };
  }

  private probeParams(resource: string): HttpParams {
    const params = new HttpParams().set('page[size]', '1');
    if (resource !== 'academic-view') return params;
    const today = new Date().toISOString().slice(0, 10);
    return params.set('dateFrom', today).set('dateTo', today);
  }
}
