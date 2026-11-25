import { Injectable, inject } from '@angular/core';
import { HttpBackend, HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Observable, expand, reduce, EMPTY, catchError, switchMap, takeUntil, throwError } from 'rxjs';
import { ApiError } from '../../../core/interceptors/api-error.interceptor';
import { mapHttpError } from '../../../core/mappers/http-error.mapper';
import { AuthService } from '../../../core/services/auth.service';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import { Role } from '../../../domain/users/role.type';
import {
  Person,
  Membership,
  Profile,
  Page,
  Envelope,
  RegistrationInput,
  Registration,
  PersonPatch,
  ProfileInput,
  PersonInput,
  PersonRegistrationData,
} from './dto/people.dto';
export type {
  NameInput,
  Address,
  PersonInput,
  PersonPatch,
  PersonRegistrationData,
  Salary,
  ProfileInput,
  Person,
  DisplayReference,
  Profile,
  Membership,
  Registration,
  RegistrationInput,
  Envelope,
  Page,
} from './dto/people.dto';
@Injectable({ providedIn: 'root' })
export class PeopleApi {
  private readonly http = inject(HttpClient);
  private readonly passwordHttp = new HttpClient(inject(HttpBackend));
  private readonly passwordAuth = inject(AuthService);
  private readonly origin = inject(API_BASE_URL);
  private readonly base = this.origin + '/api/v1';
  private all<T>(path: string): Observable<T[]> {
    const page = (cursor?: string) =>
      this.http.get<Page<T>>(this.base + '/' + path, {
        params: new HttpParams().set('page[size]', 100).set('page[after]', cursor ?? ''),
      });
    // Omit the initial cursor; it is opaque and bound to the current authorized context.
    return this.http.get<Page<T>>(this.base + '/' + path, { params: { 'page[size]': 100 } }).pipe(
      expand((p) => (p.page.next ? page(p.page.next) : EMPTY)),
      reduce((all, p) => [...all, ...p.data], [] as T[]),
    );
  }
  people() {
    return this.all<Person>('people');
  }
  memberships() {
    return this.all<Membership>('memberships');
  }
  membershipRecord(id: string) {
    return this.http.get<Envelope<Membership>>(this.base + '/memberships/' + encodeURIComponent(id));
  }
  registrationData(membershipId: string) {
    return this.http.get<Envelope<PersonRegistrationData>>(
      this.base + '/memberships/' + encodeURIComponent(membershipId) + '/registration-data',
    );
  }
  profiles(role: Role) {
    return this.all<Profile>('profiles/' + role);
  }
  person(id: string) {
    return this.http.get<Envelope<Person>>(this.base + '/people/' + id);
  }
  profile(role: Role, id: string) {
    return this.http.get<Envelope<Profile>>(this.base + '/profiles/' + role + '/' + id);
  }
  register(input: RegistrationInput, key: string) {
    return this.http.post<Envelope<Registration>>(this.base + '/people/registrations', input, {
      headers: { 'Idempotency-Key': key },
    });
  }
  patchPerson(id: string, patch: PersonPatch, version: number) {
    return this.http.patch<Envelope<Person>>(
      this.base + '/people/' + id,
      patch,
      this.headers(version),
    );
  }
  patchProfile(role: Role, id: string, patch: ProfileInput, version: number) {
    return this.http.patch<Envelope<Profile>>(
      this.base + '/profiles/' + role + '/' + id,
      patch,
      this.headers(version),
    );
  }
  membership(id: string, state: 'pending' | 'inactive', reason: string, version: number) {
    return this.http.patch<Envelope<Membership>>(
      this.base + '/memberships/' + id,
      { state, reason },
      this.headers(version),
    );
  }
  completeMaster(input: PersonInput & { email: string; creationMode: 'full' }) {
    return this.http.post<{ id: string }>(this.origin + '/user-master', input);
  }
  changePassword(currentPassword: string, newPassword: string) {
    return this.passwordAuth.ensureSession().pipe(
      switchMap((active) => {
        if (!active) return throwError(() => new Error('Entre novamente para alterar a senha.'));
        // A 401 may be an incorrect current password. Do not refresh or retry this request.
        return this.passwordHttp.put<void>(this.base + '/auth/credentials/password', {
          currentPassword,
          newPassword,
        }, {
          headers: { Authorization: `Bearer ${this.passwordAuth.getToken()}` },
          withCredentials: true,
        });
      }),
      takeUntil(this.passwordAuth.contextChanged),
      catchError((error: unknown) => throwError(() =>
        error instanceof HttpErrorResponse ? new ApiError(mapHttpError(error)) : error)),
    );
  }
  private headers(version: number) {
    return {
      headers: { 'Content-Type': 'application/merge-patch+json', 'If-Match': '"' + version + '"' },
    };
  }
}
