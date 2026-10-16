import '@angular/compiler';
import { DestroyRef, ElementRef, Injector, runInInjectionContext, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { PeopleComponent } from './people.component';
import { PeopleApi, Membership, Person, Profile } from '../../data-access/people-api.service';
import { PeopleEditFacade } from '../../data-access/people-edit.facade';
import { AuthService } from '../../../../core/services/auth.service';

const person: Person = {
  id: 'person',
  email: 'ana@example.test',
  name: { fullName: 'Ana Martins', shortName: 'Ana M' },
  birthday: '1990-01-30',
  state: 'active',
  version: 1,
  address: {
    street: 'Rua Escola',
    avenue: 'Centro',
    city: 'São Paulo',
    zip: '01001000',
    number: 12,
    state: 'SP',
  },
};
const profile: Profile = {
  id: 'profile',
  personId: 'person',
  role: 'teacher',
  state: 'active',
  version: 1,
  graduation: 'Matemática',
  academicTitle: 'Mestrado',
  salary: { amount: 5000, currency: 'BRL' },
};
const member: Membership = {
  id: 'membership',
  personId: 'person',
  role: 'teacher',
  state: 'inactive',
  effectiveAt: '2026-10-01T00:00:00Z',
  endedAt: '2026-10-02T00:00:00Z',
  version: 2,
};
describe('REGRESSION — FEAT-003 conclusion/reactivation', () => {
  let component: PeopleComponent;
  let api: jasmine.SpyObj<PeopleApi>;
  let changes: Subject<void>;
  beforeEach(() => {
    changes = new Subject<void>();
    api = jasmine.createSpyObj('PeopleApi', [
      'people',
      'memberships',
      'profiles',
      'person',
      'profile',
      'register',
      'patchPerson',
      'patchProfile',
    ]);
    api.people.and.returnValue(of([person]));
    api.memberships.and.returnValue(of([member]));
    api.profiles.and.returnValue(of([profile]));
    api.person.and.returnValue(of({ data: person, meta: { version: 1 } }));
    api.profile.and.returnValue(of({ data: profile, meta: { version: 1 } }));
    api.register.and.returnValue(
      of({
        data: {
          personId: person.id,
          profileId: profile.id,
          membershipId: member.id,
          role: 'teacher',
          state: 'active',
        },
        meta: { version: 3 },
      }),
    );
    const injector = Injector.create({
      providers: [
        PeopleEditFacade,
        { provide: PeopleApi, useValue: api },
        {
          provide: AuthService,
          useValue: {
            context: signal({ role: 'administrator', organizationId: 'A' }),
            contextChanged: changes,
          },
        },
        { provide: DestroyRef, useValue: { onDestroy: () => () => {} } },
        { provide: ElementRef, useValue: new ElementRef({}) },
        { provide: Router, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { data: { own: false } } } },
      ],
    });
    component = runInInjectionContext(injector, () => new PeopleComponent());
    component.people.set([person]);
    component.memberships.set([member]);
  });
  it('AC-FR-023-02: explicit reactivation submits validated complete with existing credential, no PATCH or password', async () => {
    await component.completeMember(member);
    expect(component.editing()).toBeFalse();
    expect(component.draft.email).toBe(person.email);
    expect(component.draft.role).toBe(member.role);
    expect(component.draft.mode).toBe('complete');
    expect(component.draft.credentialMode).toBe('existing');
    await component.submit();
    expect(api.register).toHaveBeenCalledTimes(1);
    const input = api.register.calls.mostRecent().args[0];
    expect(input.mode).toBe('complete');
    expect(input.credential).toEqual({ email: person.email });
    expect(input.profile).toEqual({
      graduation: 'Matemática',
      academicTitle: 'Mestrado',
      salary: { amount: 5000, currency: 'BRL' },
    });
    expect(api.patchPerson).not.toHaveBeenCalled();
    expect(api.patchProfile).not.toHaveBeenCalled();
    expect(component.open()).toBeFalse();
  });
  it('AC-FR-023-02: pending with an existing person/profile uses completion, preserves data and skips credential creation', async () => {
    await component.completeMember({ ...member, state: 'pending' });
    expect(component.draft.firstName).toBe('Ana');
    expect(component.draft.academicTitle).toBe('Mestrado');
    expect(component.steps()).not.toContain('Papel e modalidade');
    await component.submit();
    expect(api.register.calls.mostRecent().args[0].credential).toEqual({ email: person.email });
  });
  it('AC-FR-023-02: pending with no person/profile collects complete data with the existing credential', async () => {
    component.people.set([]);
    api.profiles.and.returnValue(of([]));
    await component.completeMember({ ...member, state: 'pending' });
    expect(component.sharedPersonFixed()).toBeFalse();
    Object.assign(component.draft, {
      email: person.email,
      firstName: 'Ana',
      lastName: 'Martins',
      birthday: person.birthday,
      street: person.address.street,
      avenue: person.address.avenue,
      city: person.address.city,
      zip: person.address.zip,
      number: person.address.number,
      addressState: person.address.state,
      graduation: profile.graduation,
      academicTitle: profile.academicTitle,
      salaryAmount: profile.salary!.amount,
      currency: profile.salary!.currency,
    });
    await component.submit();
    expect(api.register.calls.mostRecent().args[0].credential).toEqual({ email: person.email });
    expect(api.register.calls.mostRecent().args[0].mode).toBe('complete');
  });
  it('AC-FR-023-02: rejected completion keeps draft open and does not claim activation', async () => {
    api.register.and.returnValue(throwError(() => new HttpErrorResponse({ status: 422 })));
    await component.completeMember(member);
    await component.submit();
    expect(component.open()).toBeTrue();
    expect(component.draft.email).toBe(person.email);
    expect(component.notice()).toBe('');
    expect(component.busy()).toBeFalse();
    expect(component.error()).not.toBe('');
  });
  it('AC-FR-022-02/AC-FR-023-02: ordinary profile editing does not submit activation', async () => {
    await component.editMember({ ...member, state: 'active' });
    await component.submit();
    expect(component.editing()).toBeTrue();
    expect(api.register).not.toHaveBeenCalled();
  });
  it('AC-FR-023-02: context switch discards completion and ignores a late response', async () => {
    const response = new Subject<
      ReturnType<PeopleApi['register']> extends import('rxjs').Observable<infer T> ? T : never
    >();
    api.register.and.returnValue(response);
    await component.completeMember(member);
    const pending = component.submit();
    changes.next();
    response.next({
      data: {
        personId: person.id,
        profileId: profile.id,
        membershipId: member.id,
        role: 'teacher',
        state: 'active',
      },
      meta: { version: 3 },
    });
    response.complete();
    await pending;
    expect(component.open()).toBeFalse();
    expect(component.draft.email).toBe('');
    expect(component.notice()).toBe('');
  });
  it('AC-FR-003-01/03: context invalidation removes prior filters, notices and wizard selections', () => {
    component.search.set('previous person');
    component.roleFilter.set('teacher');
    component.next.set('previous cursor');
    component.notice.set('previous success');
    component.error.set('previous error');
    component.step.set(3);
    component.editing.set(true);
    component.newRole = 'teacher';
    component.draft.initialPassword = 'old-secret';
    changes.next();
    expect(component.search()).toBe('');
    expect(component.roleFilter()).toBe('');
    expect(component.next()).toBe('');
    expect(component.notice()).toBe('');
    expect(component.error()).toBe('');
    expect(component.step()).toBe(0);
    expect(component.editing()).toBeFalse();
    expect(component.newRole).toBe('student');
    expect(component.draft.initialPassword).toBe('');
    expect(component.people()).toEqual([]);
    expect(component.memberships()).toEqual([]);
  });
});
