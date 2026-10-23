import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable, expand, reduce, EMPTY } from 'rxjs';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import { Role } from '../../../domain/users/role.type';
export type NameInput = { firstName: string; middleName?: string; lastName: string };
export type Address = {
  street: string;
  avenue: string;
  city: string;
  zip: string;
  number: number;
  state: string;
};
export type PersonInput = { name: NameInput; address: Address; birthday: string };
export type PersonPatch = Partial<PersonInput> & { email?: string };
export type Salary = { amount: number; currency: 'BRL' | 'EUR' | 'USD' };
export type ProfileInput = {
  graduation?: string;
  academicTitle?: string;
  salary?: Salary;
  paymentYear?: number;
  cnpj?: string;
};
export type Person = {
  id: string;
  name: { fullName: string; shortName: string };
  address: Address;
  email: string;
  birthday: string;
  state: string;
  version: number;
};
export type DisplayReference = { id: string; displayName: string | null };
export type Profile = ProfileInput & {
  person: DisplayReference;
  id: string;
  personId: string;
  role: Role;
  state: string;
  version: number;
};
export type Membership = {
  person: DisplayReference;
  email: string;
  id: string;
  personId: string;
  role: Role;
  state: string;
  effectiveAt: string;
  endedAt: string | null;
  version: number;
};
export type Registration = {
  personId: string;
  membershipId: string;
  profileId: string | null;
  role: Exclude<Role, 'master'>;
  state: string;
};
export type RegistrationInput = {
  mode: 'partial' | 'complete';
  role: Exclude<Role, 'master'>;
  credential: { email: string; initialPassword?: string };
  person?: PersonInput;
  profile?: ProfileInput;
};
export type Envelope<T> = { data: T; meta: { version: number } };
export type Page<T> = { data: T[]; page: { next: string | null } };
@Injectable({ providedIn: 'root' })
export class PeopleApi {
  private readonly http = inject(HttpClient);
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
  changePassword(email: string, password: string) {
    return this.http.patch<unknown>(this.origin + '/authUser', {
      email,
      authUserDataToUpdate: { password },
    });
  }
  private headers(version: number) {
    return {
      headers: { 'Content-Type': 'application/merge-patch+json', 'If-Match': '"' + version + '"' },
    };
  }
}
