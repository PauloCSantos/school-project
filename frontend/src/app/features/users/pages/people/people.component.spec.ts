import '@angular/compiler';
import { DestroyRef, ElementRef, Injector, runInInjectionContext, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { PeopleComponent } from './people.component';
import {
  PeopleApi,
  Membership,
  Person,
  Profile,
  Envelope,
  Registration,
} from '../../data-access/people-api.service';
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
  email: person.email,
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
      'membership',
      'completeMaster',
      'changePassword',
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
            getToken: () => 'x.' + btoa(JSON.stringify({ email: person.email })) + '.x',
            logout: () => of(true),
            message: signal(null),
          },
        },
        { provide: DestroyRef, useValue: { onDestroy: () => () => {} } },
        { provide: ElementRef, useValue: new ElementRef({}) },
        { provide: Router, useValue: { navigate: jasmine.createSpy().and.resolveTo(true) } },
        { provide: ActivatedRoute, useValue: { snapshot: { data: { own: false } } } },
      ],
    });
    component = runInInjectionContext(injector, () => new PeopleComponent());
    api.membership.and.returnValue(
      of({ data: { ...member, state: 'pending', version: 3 }, meta: { version: 3 } }),
    );
    api.completeMaster.and.returnValue(of({ id: 'master-profile' }));
    api.changePassword.and.returnValue(of({}));
    component.people.set([person]);
    component.memberships.set([member]);
  });
  it('AC-FR-014-02: reactivation first moves inactive to pending, reviews and confirms completion without password', async () => {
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
    expect(component.open()).toBeTrue();
    expect(api.membership).toHaveBeenCalledWith(
      member.id,
      'pending',
      jasmine.any(String),
      member.version,
    );
  });
  it('AC-FR-014-02: pending with an existing person/profile uses completion, preserves data and skips credential creation', async () => {
    await component.completeMember({ ...member, state: 'pending' });
    expect(component.draft.firstName).toBe('Ana');
    expect(component.draft.academicTitle).toBe('Mestrado');
    expect(component.steps()).not.toContain('Papel e modalidade');
    await component.submit();
    expect(api.register.calls.mostRecent().args[0].credential).toEqual({ email: person.email });
  });
  it('AC-FR-014-01: pending with no person/profile collects complete data with the existing credential', async () => {
    component.people.set([]);
    api.profiles.and.returnValue(of([]));
    await component.completeMember({
      ...member,
      email: person.email,
      state: 'pending',
    } as Membership);
    expect(component.sharedPersonFixed()).toBeFalse();
    expect(component.draft.email).toBe('ana@example.test');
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
  it('AC-FR-014-02: rejected completion keeps draft open and does not claim activation', async () => {
    api.register.and.returnValue(throwError(() => new HttpErrorResponse({ status: 422 })));
    await component.completeMember(member);
    await component.submit();
    expect(component.open()).toBeTrue();
    expect(component.draft.email).toBe(person.email);
    expect(component.notice()).toBe('');
    expect(component.busy()).toBeFalse();
    expect(component.error()).not.toBe('');
  });
  it('AC-FR-004-08/AC-FR-014-02: ordinary profile editing does not submit activation', async () => {
    await component.editMember({ ...member, state: 'active' });
    await component.submit();
    expect(component.editing()).toBeTrue();
    expect(api.register).not.toHaveBeenCalled();
  });
  it('AC-FR-014-02: context switch discards completion and ignores a late response', async () => {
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
  it('F1-REV-001 / AC-FR-005-03/05: role change without Person fixes membership identity and reuses credential despite draft tampering', async () => {
    const pending = { ...member, state: 'pending' };
    component.people.set([]);
    component.requestAction(pending, 'change');
    component.reason = 'Adicionar novo papel';
    component.newRole = 'worker';
    await component.performAction();
    expect(component.draft.email).toBe(member.email);
    component.draft.mode = 'partial';
    component.draft.email = 'third@example.test';
    component.draft.credentialMode = 'new';
    component.draft.initialPassword = 'Injected123!';
    api.register.and.returnValue(
      of({
        data: {
          personId: member.personId,
          membershipId: 'new-role',
          profileId: null,
          role: 'worker',
          state: 'pending',
        },
        meta: { version: 1 },
      }),
    );
    await component.submit();
    expect(api.register.calls.mostRecent().args[0].credential).toEqual({ email: member.email });
    expect(api.membership).not.toHaveBeenCalled();
    component.close();
    expect(component.action()?.id).toBe(member.id);
    expect(component.actionKind()).toBe('inactive');
  });
  for (const phase of ['saving', 'checking'] as const) {
    it(`F1-REV-002 / D-046: close during edit ${phase} preserves draft and operation against create/edit/complete resets`, async () => {
      await component.editMember({ ...member, state: 'active' });
      const response = new Subject<Envelope<Person>>();
      component.draft.birthday = '1991-01-30';
      let pending: Promise<void>;
      if (phase === 'saving') {
        api.patchPerson.and.returnValue(response);
        pending = component.submit();
      } else {
        api.patchPerson.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
        await component.submit();
        api.person.and.returnValue(response);
        pending = component.check();
      }
      expect(component.edit.state()).toBe(phase);
      component.close();
      component.create();
      await component.editMember({ ...member, state: 'active' });
      await component.completeMember({ ...member, state: 'pending' });
      expect(component.open()).toBeFalse();
      expect(component.edit.state()).toBe(phase);
      expect(component.edit.personPatch.birthday).toBe('1991-01-30');
      component.recover();
      expect(component.open()).toBeTrue();
      expect(component.draft.birthday).toBe('1991-01-30');
      response.error(new HttpErrorResponse({ status: 0 }));
      await pending;
      expect(component.edit.state()).toBe('unknown_result');
      expect(api.patchPerson).toHaveBeenCalledTimes(1);
      expect(api.register).not.toHaveBeenCalled();
      expect(component.edit.personPatch.birthday).toBe('1991-01-30');
    });
  }
  it('AC-FR-004-06/07: partial registration sends only role/credential and success stays open without duplicate submission', async () => {
    component.create();
    Object.assign(component.draft, {
      mode: 'partial',
      email: 'new@example.test',
      initialPassword: 'Secret123!',
      firstName: 'Ignored',
      salaryAmount: 500,
    });
    api.register.and.returnValue(
      of({
        data: {
          personId: 'new',
          membershipId: 'new-m',
          profileId: null,
          role: 'student',
          state: 'pending',
        },
        meta: { version: 1 },
      }),
    );
    await component.submit();
    expect(api.register.calls.mostRecent().args[0]).toEqual({
      mode: 'partial',
      role: 'student',
      credential: { email: 'new@example.test', initialPassword: 'Secret123!' },
    });
    expect(component.open()).toBeTrue();
    expect(component.writeMessage()).toContain('pendente, sem acesso');
    expect(component.draft.initialPassword).toBe('');
    await component.submit();
    expect(api.register).toHaveBeenCalledTimes(1);
  });
  for (const status of [0, 201, 500]) {
    it(`AC-FR-005-02/06/D-046: unknown creation (${status}) blocks repeat across close, queries and confirms without a new write`, async () => {
      component.create();
      Object.assign(component.draft, {
        mode: 'partial',
        credentialMode: 'existing',
        email: person.email,
        role: 'teacher',
      });
      api.register.and.returnValue(throwError(() => new HttpErrorResponse({ status })));
      await component.submit();
      expect(component.writeState()).toBe('unknown');
      component.close();
      expect(component.open()).toBeFalse();
      expect(component.pendingRecovery()).toBeTrue();
      component.create();
      expect(component.open()).toBeFalse();
      await component.submit();
      expect(api.register).toHaveBeenCalledTimes(1);
      component.recover();
      api.memberships.and.returnValue(of([{ ...member, state: 'pending' }]));
      await component.checkWrite();
      expect(component.writeState()).toBe('success');
      expect(api.register).toHaveBeenCalledTimes(1);
    });
  }
  it('AC-FR-005-02/06: query proving missing registration allows only explicit retry with the same key and payload', async () => {
    component.create();
    Object.assign(component.draft, {
      mode: 'partial',
      email: 'new@example.test',
      initialPassword: 'Secret123!',
    });
    api.register.and.returnValues(
      throwError(() => new HttpErrorResponse({ status: 0 })),
      of({
        data: {
          personId: 'new',
          membershipId: 'new-m',
          profileId: null,
          role: 'student',
          state: 'pending',
        },
        meta: { version: 1 },
      }),
    );
    await component.submit();
    await component.retryWrite();
    expect(api.register).toHaveBeenCalledTimes(1);
    api.memberships.and.returnValue(of([]));
    api.profiles.and.returnValue(of([]));
    await component.checkWrite();
    expect(component.writeState()).toBe('verified');
    await component.retryWrite();
    expect(api.register).toHaveBeenCalledTimes(2);
    expect(api.register.calls.argsFor(1)).toEqual(api.register.calls.argsFor(0));
  });
  it('AC-FR-014-02: lost reactivation response never registers directly; pending query releases review', async () => {
    api.membership.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await component.completeMember(member);
    expect(component.writeState()).toBe('unknown');
    await component.submit();
    expect(api.register).not.toHaveBeenCalled();
    api.memberships.and.returnValue(of([{ ...member, state: 'pending', version: 3 }]));
    await component.checkWrite();
    expect(component.completing()?.state).toBe('pending');
    expect(component.writeState()).toBe('ready');
    expect(api.register).not.toHaveBeenCalled();
    await component.submit();
    expect(api.register).toHaveBeenCalledTimes(1);
  });
  it('AC-FR-014-01/005-05: pending identity is fixed even if a draft email is tampered with', async () => {
    component.people.set([]);
    api.profiles.and.returnValue(of([]));
    await component.completeMember({ ...member, state: 'pending' });
    expect(component.draft.email).toBe(person.email);
    component.draft.email = 'another@example.test';
    await component.submit();
    expect(api.register.calls.mostRecent().args[0].credential).toEqual({ email: person.email });
  });
  it('D-023/AC-FR-005-04: own master without person uses the authenticated bridge, keeping identity and omitting CNPJ/password/role', async () => {
    Object.defineProperty(component, 'own', { value: true });
    component.auth.context.set({ organizationId: 'A', role: 'master' });
    const ownMaster: Membership = { ...member, role: 'master', state: 'active' };
    component.people.set([]);
    component.memberships.set([ownMaster]);
    api.profiles.and.returnValue(of([]));
    expect(component.items()).toEqual([ownMaster]);
    await component.editMember(ownMaster);
    expect(component.masterCompletion()).toBeTrue();
    Object.assign(component.draft, {
      firstName: 'Ana',
      lastName: 'Martins',
      birthday: person.birthday,
      street: person.address.street,
      avenue: person.address.avenue,
      city: person.address.city,
      zip: person.address.zip,
      number: person.address.number,
      addressState: person.address.state,
    });
    await component.submit();
    expect(api.completeMaster).toHaveBeenCalledOnceWith({
      ...component.personInput(),
      email: person.email,
      creationMode: 'full',
    });
    expect(api.register).not.toHaveBeenCalled();
    expect(component.open()).toBeTrue();
    expect(component.writeState()).toBe('success');
  });
  it('AC-FR-004-01/02: nonmanager cannot edit a peer or create; own view fixes the acting identity', async () => {
    component.auth.context.set({ role: 'student', organizationId: 'A' });
    await component.editMember({ ...member, state: 'active' });
    component.create();
    expect(api.profiles).not.toHaveBeenCalled();
    expect(component.open()).toBeFalse();
    Object.defineProperty(component, 'own', { value: true });
    await component.editMember({
      ...member,
      email: 'peer@example.test',
      role: 'student',
      state: 'active',
    });
    expect(api.profiles).not.toHaveBeenCalled();
  });
  it('AC-FR-004-07: own password mismatch sends no request; success clears secrets and ends the session', async () => {
    Object.defineProperty(component, 'own', { value: true });
    component.password = 'Secret123!';
    component.passwordConfirmation = 'Different123!';
    const form = document.createElement('form');
    await component.changeOwnPassword(form);
    expect(api.changePassword).not.toHaveBeenCalled();
    component.passwordConfirmation = component.password;
    await component.changeOwnPassword(form);
    expect(api.changePassword).toHaveBeenCalledWith(person.email, 'Secret123!');
    expect(component.password).toBe('');
    expect(component.passwordConfirmation).toBe('');
  });
  it('AC-FR-004-07: unknown password outcome clears secrets and requires reauthentication before another change', async () => {
    Object.defineProperty(component, 'own', { value: true });
    api.changePassword.and.returnValue(throwError(() => new HttpErrorResponse({ status: 201 })));
    component.password = component.passwordConfirmation = 'Secret123!';
    await component.changeOwnPassword(document.createElement('form'));
    expect(component.password).toBe('');
    expect(component.passwordConfirmation).toBe('');
    expect(component.auth.message()).toContain('desconhecido');
    expect(api.changePassword).toHaveBeenCalledTimes(1);
  });
  it('AC-FR-004-03/D-046: confirmed refusal preserves draft; malformed success is unknown', async () => {
    component.create();
    component.draft.email = person.email;
    api.register.and.returnValue(of({} as Envelope<Registration>));
    await component.submit();
    expect(component.writeState()).toBe('unknown');
    expect(component.open()).toBeTrue();
    expect(component.draft.email).toBe(person.email);
  });
});

describe('FEAT-003 approved record-modal DOM', () => {
  let api: jasmine.SpyObj<PeopleApi>;
  beforeEach(async () => {
    api = jasmine.createSpyObj('PeopleApi', ['people', 'memberships', 'profiles']);
    api.people.and.returnValue(of([person]));
    api.memberships.and.returnValue(of([{ ...member, state: 'pending' }]));
    api.profiles.and.returnValue(of([profile]));
    await TestBed.configureTestingModule({
      imports: [PeopleComponent],
      providers: [
        { provide: PeopleApi, useValue: api },
        {
          provide: AuthService,
          useValue: {
            context: signal({ role: 'administrator', organizationId: 'A' }),
            contextChanged: new Subject(),
            getToken: () => 'x.' + btoa(JSON.stringify({ email: person.email })) + '.x',
          },
        },
        { provide: ActivatedRoute, useValue: { snapshot: { data: { own: false } } } },
        { provide: Router, useValue: {} },
      ],
    }).compileComponents();
  });
  it('D-046: explicit open, trap Tab/ShiftTab, Escape close and focus return to opener', async () => {
    const fixture = TestBed.createComponent(PeopleComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const opener = fixture.nativeElement.querySelector('.list-head button') as HTMLButtonElement;
    opener.focus();
    opener.click();
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    const buttons = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled),input:not(:disabled),select:not(:disabled)',
      ),
    ].filter((e) => e.offsetParent !== null);
    expect(document.activeElement).toBe(dialog.querySelector('select[name=role]'));
    buttons[0].focus();
    buttons[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    buttons[buttons.length - 1].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(buttons[0]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
  it('AC-FR-004-05/07: role-specific fields and fixed existing credential never expose password in review', async () => {
    const fixture = TestBed.createComponent(PeopleComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const c = fixture.componentInstance;
    c.create();
    for (const [role, fields] of [
      ['student', ['paymentYear']],
      ['teacher', ['graduation', 'academicTitle', 'salaryAmount', 'currency']],
      ['worker', ['salaryAmount', 'currency']],
      ['administrator', ['graduation', 'salaryAmount', 'currency']],
    ] as const) {
      c.draft.role = role;
      c.step.set(4);
      fixture.detectChanges();
      const names = [
        ...fixture.nativeElement.querySelectorAll('fieldset input, fieldset select'),
      ].map((e: unknown) => (e as HTMLInputElement).name);
      expect(names.sort()).toEqual([...fields].sort());
    }
    c.draft.credentialMode = 'existing';
    c.step.set(1);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input[type=password]')).toBeNull();
    c.draft.initialPassword = 'Secret123!';
    c.step.set(5);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Secret123!');
  });
  it('D-046/D-023: own master completion remains in the page, outside dialog', async () => {
    const fixture = TestBed.createComponent(PeopleComponent);
    const c = fixture.componentInstance;
    Object.defineProperty(c, 'own', { value: true });
    c.auth.context.set({ role: 'master', organizationId: 'A' });
    api.people.and.returnValue(of([]));
    api.profiles.and.returnValue(of([]));
    const master = { ...member, role: 'master' as const, state: 'active' };
    api.memberships.and.returnValue(of([master]));
    fixture.detectChanges();
    await fixture.whenStable();
    await c.editMember(master);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('.own-editor')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('input[name=newPassword]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('input[name=initialPassword]')).toBeNull();
  });
});
