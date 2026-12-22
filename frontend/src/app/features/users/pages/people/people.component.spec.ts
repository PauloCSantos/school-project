import '@angular/compiler';
import { DestroyRef, ElementRef, Injector, runInInjectionContext, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse, HttpResponse, provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { LoginComponent } from '../../../auth/login/login.component';
import { API_BASE_URL } from '../../../../core/tokens/api-base-url.token';
import { authInterceptor } from '../../../../core/interceptors/auth.interceptor';
import { ApiError, apiErrorInterceptor } from '../../../../core/interceptors/api-error.interceptor';
import { PeopleComponent } from './people.component';
import {
  PeopleApi,
  Membership,
  Person,
  PersonRegistrationData,
  Profile,
  Envelope,
  Registration,
} from '../../data-access/people-api.service';
import { PeopleEditFacade } from '../../data-access/people-edit.facade';
import { AssistedRegistrationApi } from '../../data-access/assisted-registration-api.service';
import type { AssistedRegistrationResult, RegistrationPreparation } from '../../data-access/dto/assisted-registration.dto';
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
  person: { id: 'person', displayName: 'Ana Martins' },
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
  person: { id: 'person', displayName: 'Ana Martins' },
  id: 'membership',
  email: person.email,
  personId: 'person',
  role: 'teacher',
  state: 'inactive',
  effectiveAt: '2026-10-01T00:00:00Z',
  endedAt: '2026-10-02T00:00:00Z',
  version: 2,
};
const personInput = {
  name: { firstName: 'Ana', lastName: 'Martins' },
  birthday: person.birthday,
  address: person.address,
};
const draftBase = {
  ...personInput.name,
  birthday: personInput.birthday,
  street: person.address.street,
  avenue: person.address.avenue,
  city: person.address.city,
  zip: person.address.zip,
  number: person.address.number,
  addressState: person.address.state,
};
const sourceReply = (record: Membership, absent = false): Envelope<PersonRegistrationData> => {
  const ids = { membershipId: record.id, personId: record.personId, role: record.role, email: record.email };
  return {
    data: absent
      ? { ...ids, baseState: 'absent', person: null, personVersion: null }
      : { ...ids, baseState: 'complete', person: personInput, personVersion: 1 },
    meta: { version: record.version },
  };
};
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
describe('REGRESSION — FEAT-003 conclusion/reactivation', () => {
  let component: PeopleComponent;
  let api: jasmine.SpyObj<PeopleApi>;
  let assistedApi: jasmine.SpyObj<AssistedRegistrationApi>;
  let changes: Subject<void>;
  const useMember = (record: Membership, absent = false) => {
    component.memberships.set([record]);
    api.memberships.and.returnValue(of([record]));
    api.membershipRecord.and.returnValue(of({ data: record, meta: { version: record.version } }));
    api.registrationData.and.returnValue(of(sourceReply(record, absent)));
    return record;
  };
  beforeEach(() => {
    spyOn(window, 'confirm').and.returnValue(true);
    changes = new Subject<void>();
    api = jasmine.createSpyObj('PeopleApi', [
      'people',
      'memberships',
      'membershipRecord',
      'registrationData',
      'profiles',
      'person',
      'profile',
      'register',
      'replayRegistration',
      'membership',
      'completeMaster',
      'changePassword',
      'patchPerson',
      'patchProfile',
    ]);
    assistedApi = jasmine.createSpyObj('AssistedRegistrationApi', [
      'getPreparation', 'createPreparation', 'updatePreparation', 'publish', 'getReceipt',
      'listPreparations', 'listProfiles', 'getProfile', 'updateProfile', 'reissue', 'confirmHandover',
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
        { provide: AssistedRegistrationApi, useValue: assistedApi },
        {
          provide: AuthService,
          useValue: {
            context: signal({ role: 'administrator', organizationId: 'A' }),
            contextChanged: changes,
            getToken: () => 'x.' + btoa(JSON.stringify({ email: person.email })) + '.x',
            logout: () => of(true),
            message: signal<string | null>(null),
            expire(message: string) {
              this.message.set(message);
              changes.next();
            },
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
    api.replayRegistration.and.returnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
    api.completeMaster.and.returnValue(of({ id: 'master-profile' }));
    api.changePassword.and.returnValue(of(undefined));
    component.people.set([person]);
    useMember(member);
  });
  it('AC-002: saves an incomplete preparation without publishing the profile', async () => {
    component.createAssisted();
    component.patchDraft({ firstName: 'Ana' });
    assistedApi.createPreparation.and.callFake((draft) => of({
      id: 'draft', version: 1, expiresAt: '2027-01-02T00:00:00Z', state: 'draft', draft,
    }));
    await component.savePreparation();
    expect(assistedApi.createPreparation.calls.mostRecent().args[0].person?.name).toEqual({ firstName: 'Ana' });
    expect(component.preparation()?.id).toBe('draft');
    expect(component.editorDraftChanged()).toBeFalse();
    await component.submit();
    expect(assistedApi.publish).not.toHaveBeenCalled();
  });
  it('AC-002: refreshes the list after an inconclusive preparation and does not create it again', async () => {
    const saved: RegistrationPreparation = {
      id: 'draft', version: 1, expiresAt: '2027-01-02T00:00:00Z', state: 'draft',
      draft: { role: 'student', mode: 'complete', email: 'novo@example.test' },
    };
    component.createAssisted();
    component.patchDraft({ email: saved.draft.email });
    assistedApi.createPreparation.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    assistedApi.listPreparations.and.returnValue(of({ data: [saved], page: { next: null } }));

    await component.savePreparation();
    expect(assistedApi.listPreparations).toHaveBeenCalledTimes(1);
    expect(component.preparations()).toEqual([saved]);
    expect(component.preparation()).toBeNull();
    expect(component.writeState()).toBe('unknown');
    await component.savePreparation();
    expect(assistedApi.createPreparation).toHaveBeenCalledTimes(1);

    component.closeConfirmed();
    assistedApi.getPreparation.and.returnValue(of(saved));
    await component.resumePreparation(saved.id);
    expect(component.preparation()).toEqual(saved);
    expect(assistedApi.createPreparation).toHaveBeenCalledTimes(1);
  });
  it('AC-002: clears the preparation editor when the recovery list denies authority', async () => {
    component.createAssisted();
    component.patchDraft({ email: 'holder@example.test' });
    assistedApi.createPreparation.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    assistedApi.listPreparations.and.returnValue(throwError(() => new HttpErrorResponse({ status: 403 })));

    await component.savePreparation();

    expect(assistedApi.listPreparations).toHaveBeenCalledTimes(1);
    expect(component.preparations()).toEqual([]);
    expect(component.open()).toBeFalse();
    expect(component.draft.email).toBe('');
    expect(component.busy()).toBeFalse();
  });
  it('AC-002: reads the same preparation after an inconclusive update and preserves later edits', async () => {
    const before: RegistrationPreparation = {
      id: 'draft', version: 1, expiresAt: '2027-01-02T00:00:00Z', state: 'draft',
      draft: { role: 'student', mode: 'complete', email: 'holder@example.test' },
    };
    const observed: RegistrationPreparation = {
      ...before, version: 2, draft: { ...before.draft, person: { name: { firstName: 'Enviado' } } },
    };
    assistedApi.getPreparation.and.returnValues(of(before), of(observed));
    assistedApi.updatePreparation.and.returnValue(throwError(() => new HttpErrorResponse({ status: 503 })));
    await component.resumePreparation(before.id);
    component.patchDraft({ firstName: 'Enviado' });
    await component.savePreparation();
    component.patchDraft({ firstName: 'Posterior' });

    await component.savePreparation();
    expect(assistedApi.updatePreparation).toHaveBeenCalledTimes(1);
    await component.recoverEditorWrite();
    expect(assistedApi.getPreparation.calls.allArgs()).toEqual([[before.id], [before.id]]);
    expect(component.preparation()).toEqual(observed);
    expect(component.draft.firstName).toBe('Posterior');
    expect(component.editorDraftChanged()).toBeTrue();
    expect(component.writeMessage()).toContain('salvamento anterior permanece inconclusivo');
    component.patchDraft({ firstName: 'Enviado' });
    expect(component.editorDraftChanged()).toBeFalse();
  });
  for (const action of ['edit', 'inactivate', 'reactivate'] as const) {
    it(`AC-003: reads the current assisted profile after an inconclusive ${action}`, async () => {
      const state = {
        id: 'assisted', role: 'student',
        status: action === 'reactivate' ? 'inactive' : 'awaiting-first-access',
      } as const;
      const submitted = {
        role: 'student', email: 'novo@example.test', person: personInput, profile: { paymentYear: 400 },
      } as const;
      const observed = {
        ...state,
        status: action === 'inactivate' ? 'inactive' : 'awaiting-first-access',
      } as const;
      assistedApi.getProfile.and.returnValues(
        of({ data: { state, submitted }, meta: { version: 3 } }),
        of({ data: { state: observed, submitted }, meta: { version: 4 } }),
      );
      await component.openAssistedProfile(state.id);
      assistedApi.updateProfile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 503 })));

      if (action === 'edit') {
        component.patchDraft({ firstName: 'Edição local' });
        await component.submit();
      } else {
        component.chooseAssistedAction(action);
        component.assistedReason.setValue('Motivo autorizado.');
        await component.confirmAssistedAction();
      }
      expect(component.writeState()).toBe('unknown');
      component.chooseAssistedAction('reissue');
      await component.confirmAssistedAction();
      await component.submit();
      expect(assistedApi.updateProfile).toHaveBeenCalledTimes(1);
      expect(assistedApi.reissue).not.toHaveBeenCalled();

      await component.reloadAssistedProfile();
      expect(assistedApi.getProfile.calls.allArgs()).toEqual([[state.id], [state.id]]);
      expect(component.assistedDetails()?.meta.version).toBe(4);
      expect(component.assistedDetails()?.data.state).toEqual(observed);
      expect(component.writeMessage()).toContain('envio anterior permanece inconclusivo');
      expect(assistedApi.updateProfile).toHaveBeenCalledTimes(1);
      if (action === 'edit') expect(component.draft.firstName).toBe('Edição local');
    });
  }
  it('AC-002: publishes the current complete data under the resumed version and clears the password on close', async () => {
    const preparation: RegistrationPreparation = {
      id: 'draft', version: 3, expiresAt: '2027-01-01T00:00:00Z', state: 'draft',
      draft: { role: 'student', mode: 'complete', email: 'novo@example.test', person: personInput,
        profile: { paymentYear: 400 } },
    };
    assistedApi.getPreparation.and.returnValue(of(preparation));
    await component.resumePreparation(preparation.id);
    component.patchDraft({ firstName: 'Maria' });
    const state = { id: 'assisted', role: 'student', status: 'awaiting-first-access' } as const;
    assistedApi.publish.and.returnValue(of(new HttpResponse<AssistedRegistrationResult>({
      status: 201, body: { data: { state, temporaryPassword: 'synthetic', expiresAt: preparation.expiresAt },
        meta: { version: 1 } },
    })));
    await component.submit();
    const input = assistedApi.publish.calls.mostRecent().args[0];
    expect(input.preparation).toEqual({ id: 'draft', version: 3 });
    expect(input.person.name.firstName).toBe('Maria');
    expect(component.issuance()?.temporaryPassword).toBe('synthetic');
    expect(component.notice()).not.toContain('synthetic');
    component.closeConfirmed();
    expect(component.issuance()).toBeNull();
  });
  it('AC-003: reissues only after explicit confirmation and hands over the same issuance version', async () => {
    const state = { id: 'assisted', role: 'student', status: 'awaiting-first-access' } as const;
    assistedApi.getProfile.and.returnValue(of({ data: {
      state, submitted: { role: 'student', email: 'novo@example.test', person: personInput, profile: { paymentYear: 400 } },
    }, meta: { version: 3 } }));
    await component.openAssistedProfile(state.id);
    component.chooseAssistedAction('reissue');
    expect(assistedApi.reissue).not.toHaveBeenCalled();
    assistedApi.reissue.and.returnValue(of(new HttpResponse<AssistedRegistrationResult>({
      status: 201, body: { data: { state, temporaryPassword: 'synthetic', expiresAt: '2027-01-01T00:00:00Z' },
        meta: { version: 4 } },
    })));
    await component.confirmAssistedAction();
    expect(assistedApi.reissue).toHaveBeenCalledOnceWith(state.id, 3, jasmine.any(String));
    expect(component.issuance()?.version).toBe(4);
    assistedApi.getProfile.and.returnValue(of({ data: {
      state, submitted: { role: 'student', email: 'novo@example.test', person: personInput, profile: { paymentYear: 400 } },
    }, meta: { version: 4 } }));
    assistedApi.confirmHandover.and.returnValues(
      throwError(() => new HttpErrorResponse({ status: 404 })),
      of(new HttpResponse<void>({ status: 204 })),
    );
    component.handoverReference.setValue('referencia-incorreta');
    await component.confirmHandover();
    expect(component.error()).toContain('Referência indisponível');
    expect(component.issuance()?.version).toBe(4);
    component.handoverReference.setValue('referencia-correta');
    await component.confirmHandover();
    expect(assistedApi.confirmHandover.calls.allArgs()).toEqual([
      [state.id, 4, 'referencia-incorreta'],
      [state.id, 4, 'referencia-correta'],
    ]);
    expect(component.issuance()).toBeNull();
    expect(component.handoverReference.value).toBe('');
  });
  it('AC-003: requires a reason and offers a new issuance after reactivation', async () => {
    const state = { id: 'assisted', role: 'student', status: 'inactive' } as const;
    assistedApi.getProfile.and.returnValue(of({ data: {
      state, submitted: { role: 'student', email: 'novo@example.test', person: personInput, profile: { paymentYear: 400 } },
    }, meta: { version: 3 } }));
    await component.openAssistedProfile(state.id);
    component.chooseAssistedAction('reactivate');
    await component.confirmAssistedAction();
    expect(assistedApi.updateProfile).not.toHaveBeenCalled();
    component.assistedReason.setValue('Motivo autorizado.');
    assistedApi.updateProfile.and.returnValue(of({
      data: { ...state, status: 'awaiting-first-access' }, meta: { version: 4 },
    }));
    await component.confirmAssistedAction();
    expect(assistedApi.updateProfile).toHaveBeenCalledOnceWith(state.id, 3, {
      action: 'reactivate', reason: 'Motivo autorizado.',
    });
    expect(component.writeMessage()).toContain('nova senha temporária');
    expect(component.issuance()).toBeNull();
  });
  it('AC-003: withdrawal of access to the reissued profile removes its pending lookup', async () => {
    const state = { id: 'assisted', role: 'student', status: 'awaiting-first-access' } as const;
    assistedApi.getProfile.and.returnValue(of({ data: {
      state, submitted: { role: 'student', email: 'novo@example.test', person: personInput, profile: { paymentYear: 400 } },
    }, meta: { version: 3 } }));
    await component.openAssistedProfile(state.id);
    component.chooseAssistedAction('reissue');
    assistedApi.reissue.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await component.confirmAssistedAction();
    expect(component.assistedOperations().length).toBe(1);
    assistedApi.getProfile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
    await component.recoverAssisted();
    expect(assistedApi.getReceipt).not.toHaveBeenCalled();
    expect(component.assistedOperations()).toEqual([]);
    expect(component.assistedDetails()).toBeNull();
    expect(component.open()).toBeFalse();
  });
  it('AC-003: restores the current authorized base from a separate read after an inconclusive publication', async () => {
    const state = { id: 'assisted', role: 'student', status: 'awaiting-first-access' } as const;
    const submitted = { role: 'student', email: 'novo@example.test', person: personInput, profile: { paymentYear: 400 } } as const;
    component.createAssisted();
    component.patchDraft({ ...draftBase, role: 'student', email: submitted.email, middleName: 'Intermediário anterior', paymentYear: 400 });
    assistedApi.publish.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await component.submit();
    expect(assistedApi.publish.calls.mostRecent().args[0]).not.toEqual(jasmine.objectContaining({ preparation: jasmine.anything() }));
    const key = assistedApi.publish.calls.mostRecent().args[1];
    component.patchDraft({ firstName: 'Rascunho posterior', email: 'editado@example.test' });
    assistedApi.getReceipt.and.returnValue(of({
      data: { operation: 'create', originalStatus: 201, original: { data: state, meta: { version: 1 } } },
    }));
    assistedApi.getProfile.and.returnValues(
      throwError(() => new HttpErrorResponse({ status: 503 })),
      of({ data: { state, submitted: { ...submitted, person: { ...personInput,
        name: { ...personInput.name, firstName: 'Nome atual' },
      } } }, meta: { version: 2 } }),
    );
    await component.recoverAssisted();
    expect(component.writeMessage()).toContain('atualização dos dados segue pendente');
    expect(component.editorDraftChanged()).toBeTrue();
    expect(component.assistedOperations().length).toBe(1);
    await component.recoverAssisted();
    expect(assistedApi.getReceipt.calls.allArgs()).toEqual([[key], [key]]);
    expect(component.assistedDetails()?.meta.version).toBe(2);
    expect(component.draft.firstName).toBe('Rascunho posterior');
    expect(component.draft.middleName).toBe('');
    expect(component.draft.email).toBe('editado@example.test');
    component.patchDraft({ firstName: 'Nome atual', email: submitted.email });
    expect(component.editorDraftChanged()).toBeFalse();
    expect(component.issuance()).toBeNull();
    expect(assistedApi.publish).toHaveBeenCalledTimes(1);
  });
  it('AC-FR-014-02: reactivation first moves inactive to pending, reviews and confirms completion without password', async () => {
    await component.completeMember(member);
    expect(api.membership).not.toHaveBeenCalled();
    component.reason = 'Retomada autorizada';
    await component.performAction();
    expect(component.open()).toBeFalse();
    await component.completeMember(useMember({ ...member, state: 'pending', version: 3 }));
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
    await component.completeMember(useMember({ ...member, state: 'pending' }));
    expect(component.draft.firstName).toBe('Ana');
    expect(component.draft.academicTitle).toBe('Mestrado');
    expect(component.steps()).not.toContain('Papel e modalidade');
    await component.submit();
    expect(api.register.calls.mostRecent().args[0].credential).toEqual({ email: person.email });
  });
  it('AC-FR-014-01: pending with no person/profile collects complete data with the existing credential', async () => {
    component.people.set([]);
    api.profiles.and.returnValue(of([]));
    await component.completeMember(useMember({
      ...member,
      email: person.email,
      state: 'pending',
    }, true));
    expect(component.origin()?.data.baseState).toBe('absent');
    expect(component.draft.email).toBe('ana@example.test');
    component.patchDraft({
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
    await component.completeMember(useMember({ ...member, state: 'pending' }));
    await component.submit();
    expect(component.open()).toBeTrue();
    expect(component.draft.email).toBe(person.email);
    expect(component.notice()).toBe('');
    expect(component.busy()).toBeFalse();
    expect(component.error()).not.toBe('');
  });
  it('AC-FR-004-08/AC-FR-014-02: ordinary profile editing does not submit activation', async () => {
    await component.editMember(useMember({ ...member, state: 'active' }));
    await component.submit();
    expect(component.editing()).toBeTrue();
    expect(api.register).not.toHaveBeenCalled();
  });
  it('AC-FR-014-02: context switch discards completion and ignores a late response', async () => {
    const response = new Subject<
      ReturnType<PeopleApi['register']> extends import('rxjs').Observable<infer T> ? T : never
    >();
    api.register.and.returnValue(response);
    await component.completeMember(useMember({ ...member, state: 'pending' }));
    const pending = component.submit();
    await settle();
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
    component.searchControl.setValue('previous person');
    component.roleFilterControl.setValue('teacher');
    component.next.set('previous cursor');
    component.notice.set('previous success');
    component.error.set('previous error');
    component.step.set(3);
    component.editing.set(true);
    component.newRole = 'teacher';
    component.patchDraft({ initialPassword: 'old-secret' });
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
    const pending = useMember({ ...member, state: 'pending' });
    component.people.set([]);
    component.requestAction(pending, 'change');
    component.reason = 'Adicionar novo papel';
    component.newRole = 'worker';
    await component.performAction();
    expect(component.draft.email).toBe(member.email);
    component.patchDraft({ mode: 'partial' });
    component.patchDraft({ email: 'third@example.test' });
    component.patchDraft({ credentialMode: 'new' });
    component.patchDraft({ initialPassword: 'Injected123!' });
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
    expect(component.action()).toBeNull();
  });
  it('AC-R12-001: membership action tracks only unsaved changes and closes after confirmation', () => {
    const active = useMember({ ...member, state: 'active' });
    component.requestAction(active, 'inactive');
    expect(component.actionDraftChanged()).toBeFalse();
    component.reason = 'Motivo local';
    expect(component.actionDraftChanged()).toBeTrue();
    component.closeActionConfirmed();
    expect(component.action()).toBeNull();
    expect(component.reason).toBe('');
    expect(api.membership).not.toHaveBeenCalled();
  });

  it('F02-READ: refuses a target link that appeared after choosing a new role', async () => {
    component.requestAction(useMember({ ...member, state: 'active' }), 'change');
    component.newRole = 'worker';
    await component.performAction();
    expect(component.open()).toBeTrue();
    component.patchDraft({ mode: 'partial' });
    api.memberships.and.returnValue(of([
      member, { ...member, id: 'new-worker-link', role: 'worker', state: 'pending' },
    ]));
    await component.submit();
    expect(api.register).not.toHaveBeenCalled();
    expect(component.error()).toContain('destino mudou');
    expect(component.open()).toBeTrue();
  });

  it('keeps an unavailable original receipt inconclusive despite a changed target', async () => {
    component.requestAction(useMember({ ...member, state: 'active' }), 'change');
    component.newRole = 'worker';
    await component.performAction();
    component.patchDraft({ mode: 'partial' });
    api.register.and.returnValue(throwError(() => ({ status: 0 })));
    await component.submit();
    component.close();
    api.memberships.and.returnValue(of([
      member, { ...member, id: 'new-worker-link', role: 'worker', state: 'inactive' },
    ]));
    await component.checkWrite();
    expect(component.pendingRecovery()).toBeTrue();
    expect(component.writeMessage()).toContain('inconclusivo');
    expect(api.replayRegistration).toHaveBeenCalledOnceWith(...api.register.calls.mostRecent().args);
    expect(api.register).toHaveBeenCalledTimes(1);
  });

  it('AC-R12-002: clears the reason after an authoritative refusal of a link change', async () => {
    component.requestAction(useMember({ ...member, state: 'active' }), 'inactive');
    component.reason = 'Motivo sintético';
    api.membership.and.returnValue(throwError(() => ({ status: 403 })));
    await component.performAction();
    expect(component.action()).toBeNull();
    expect(component.reason).toBe('');
    expect(component.pendingRecovery()).toBeFalse();
  });

  it('F02-READ: an inactivated link stops retry after an earlier shared edit check', async () => {
    await component.editSharedPerson(useMember({ ...member, state: 'active' }));
    component.patchDraft({ birthday: '1991-01-30' });
    api.patchPerson.and.returnValue(throwError(() => ({ status: 0 })));
    await component.submit();
    await component.check();
    expect(component.edit.verified()).toBeFalse();
    useMember({ ...member, state: 'inactive', version: member.version + 1 });
    await component.retry();
    expect(component.open()).toBeFalse();
    expect(component.draft.birthday).toBe('');
    expect(api.patchPerson).toHaveBeenCalledTimes(1);
  });

  it('F02-READ: recovers closed shared maintenance after the server version advances', async () => {
    await component.editSharedPerson(useMember({ ...member, state: 'active' }));
    component.patchDraft({ birthday: '1991-01-30' });
    api.patchPerson.and.returnValue(throwError(() => ({ status: 0 })));
    await component.submit();
    component.close();
    expect(component.open()).toBeFalse();
    const current = sourceReply(member);
    api.registrationData.and.returnValue(of({
      ...current,
      data: { ...current.data, baseState: 'complete', person: {
        ...personInput, birthday: '1991-01-30',
      }, personVersion: 2 },
    }));
    await component.recover();
    expect(component.open()).toBeTrue();
    expect(component.edit.state()).toBe('unknown_result');
    expect(component.draft.birthday).toBe('1991-01-30');
    expect(api.patchPerson).toHaveBeenCalledTimes(1);
  });

  for (const phase of ['save', 'check'] as const) {
    it(`AC-R12-002: clears the shared draft when authority is lost during ${phase}`, async () => {
      await component.editSharedPerson(useMember({ ...member, state: 'active' }));
      component.patchDraft({ birthday: '1991-01-30' });
      api.patchPerson.and.returnValue(throwError(() => ({ status: phase === 'save' ? 403 : 0 })));
      await component.submit();
      if (phase === 'check') {
        api.registrationData.and.returnValue(throwError(() => ({ status: 404 })));
        await component.check();
      }
      expect(component.open()).toBeFalse();
      expect(component.draft.birthday).toBe('');
      expect(component.edit.personSource).toBeNull();
      expect(component.pendingRecovery()).toBeFalse();
    });
  }

  it('F02-READ: conflict revision preserves a concurrent edit to a different field', async () => {
    await component.editSharedPerson(useMember({ ...member, state: 'active' }));
    component.patchDraft({ birthday: '1991-01-30', street: 'Minha rua' });
    api.patchPerson.and.returnValue(throwError(() => ({ status: 409 })));
    await component.submit();
    const current = sourceReply(member);
    api.registrationData.and.returnValue(of({
      ...current,
      data: { ...current.data, baseState: 'complete', person: {
        ...personInput, address: { ...personInput.address, city: 'Outra cidade' },
      }, personVersion: 2 },
    }));
    await component.check();
    component.reviewConflict();
    expect(component.draft.city).toBe('Outra cidade');
    expect(component.draft.street).toBe('Minha rua');
    expect(component.draft.birthday).toBe('1991-01-30');
    await component.submit();
    expect(api.patchPerson.calls.mostRecent().args).toEqual([
      member.personId,
      { birthday: '1991-01-30', address: {
        ...personInput.address, city: 'Outra cidade', street: 'Minha rua',
      } },
      2,
    ]);
  });

  for (const status of [0, 409, 422] as const) {
    it(`AC-003: a late edit result (${status}) leaves the next editor untouched`, async () => {
      const active = useMember({ ...member, state: 'active' });
      await component.editSharedPerson(active);
      const response = new Subject<Envelope<Person>>();
      api.patchPerson.and.returnValue(response);
      component.patchDraft({ birthday: '1991-01-30' });
      const pending = component.submit();
      await settle();
      const previous = component.edit;
      expect(previous.state()).toBe('saving');
      component.close();
      component.create();
      component.patchDraft({ ...draftBase, birthday: '1991-01-30' });
      component.step.set(3);
      const current = component.draft;
      const feedback = component.writeMessage();
      const dirty = component.editorDraftChanged();
      response.error(new HttpErrorResponse({ status }));
      await pending;
      expect(component.edit).not.toBe(previous);
      expect(component.draft).toEqual(current);
      expect(component.writeMessage()).toBe(feedback);
      expect(component.editorDraftChanged()).toBe(dirty);
      expect(component.step()).toBe(3);
      expect(component.detachedEdits().map(({ edit }) => edit)).toContain(previous);
      expect(api.patchPerson).toHaveBeenCalledTimes(1);
    });
  }
  it('AC-002: partial registration uses an authorized local member and sends neither a password nor role fields', async () => {
    useMember({ ...member, state: 'active' });
    component.create();
    component.patchDraft({ ...draftBase, mode: 'partial', email: person.email, salaryAmount: 500 });
    api.register.and.returnValue(of({
      data: { personId: person.id, membershipId: 'target', role: 'student', state: 'pending' },
      meta: { version: 1 },
    }));
    await component.submit();
    expect(api.register.calls.mostRecent().args[0]).toEqual({
      mode: 'partial', role: 'student', credential: { email: person.email }, person: personInput,
    });
    expect(component.open()).toBeTrue();
    expect(component.writeMessage()).toContain('pendente, sem acesso');
    await component.submit();
    expect(api.register).toHaveBeenCalledTimes(1);
  });
  for (const status of [0, 201, 500]) {
    it(`AC-003: unknown creation (${status}) queries only the original retained operation`, async () => {
      useMember({ ...member, state: 'active' });
      component.create();
      component.patchDraft({ ...draftBase, mode: 'partial', email: person.email });
      api.register.and.returnValue(throwError(() => new HttpErrorResponse({ status })));
      await component.submit();
      expect(component.writeState()).toBe('unknown');
      const original = api.register.calls.mostRecent().args;
      component.patchDraft({ street: 'Alteração posterior' });
      component.close();
      expect(component.open()).toBeFalse();
      await component.checkWrite();
      expect(api.replayRegistration).toHaveBeenCalledOnceWith(...original);
      expect(component.writeMessage()).toContain('inconclusivo');
      expect(api.register).toHaveBeenCalledTimes(1);
    });
  }
  it('AC-003: a valid receipt followed by unavailable membership removes recovery and draft', async () => {
    useMember({ ...member, state: 'active' });
    component.create();
    component.patchDraft({ ...draftBase, mode: 'partial', email: person.email });
    api.register.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await component.submit();
    api.replayRegistration.and.returnValue(of({
      data: { personId: person.id, membershipId: 'registered-target', role: 'student', state: 'pending' },
      meta: { version: 1 },
    }));
    api.membershipRecord.and.callFake((id: string) => id === 'registered-target'
      ? throwError(() => new HttpErrorResponse({ status: 404 }))
      : of({ data: { ...member, state: 'active' }, meta: { version: member.version } }));
    await component.checkWrite();
    expect(component.open()).toBeFalse();
    expect(component.pendingRecovery()).toBeFalse();
    expect(component.busy()).toBeFalse();
    expect(component.draft.email).toBe('');
    expect(component.error()).toContain('deixou de estar disponível');
    component.create();
    expect(component.open()).toBeTrue();
    expect(api.register).toHaveBeenCalledTimes(1);
  });
  it('AC-003: detached registration drops recovery when the source link is no longer readable', async () => {
    useMember({ ...member, state: 'active' });
    component.create();
    component.patchDraft({ ...draftBase, mode: 'partial', email: person.email });
    api.register.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await component.submit();
    component.close();
    component.create();
    component.close();
    const [previous] = component.detachedWrites();
    expect(previous?.state).toBe('unknown');
    api.registrationData.and.returnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
    await component.recoverDetached(previous);
    expect(api.replayRegistration).not.toHaveBeenCalled();
    expect(api.register).toHaveBeenCalledTimes(1);
    expect(component.pendingRecovery()).toBeFalse();
    expect(component.detachedWrites()).toEqual([]);
    expect(component.draft.email).toBe('');
  });
  it('AC-002: a confirmed save remembers the submitted field independently of later edits', async () => {
    const active = useMember({ ...member, state: 'active' });
    await component.editSharedPerson(active);
    const response = new Subject<Envelope<Person>>();
    api.patchPerson.and.returnValue(response);
    component.patchDraft({ birthday: '1991-01-30' });
    const saving = component.submit();
    await settle();
    component.patchDraft({ birthday: '1993-01-30' });
    response.next({ data: { ...person, birthday: '1991-01-30', version: 2 }, meta: { version: 2 } });
    response.complete();
    await saving;
    expect(component.edit.state()).toBe('success');
    expect(component.draft.birthday).toBe('1993-01-30');
    expect(component.editorDraftChanged()).toBeTrue();
    component.patchDraft({ birthday: '1991-01-30' });
    expect(component.editorDraftChanged()).toBeFalse();
  });
  it('AC-003: unavailable current data protects later edits until an authorized read establishes the baseline', async () => {
    const active = useMember({ ...member, state: 'active' });
    await component.editMember(active);
    const initialTitle = component.draft.academicTitle;
    api.patchProfile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    component.patchDraft({ academicTitle: 'Doutorado' });
    await component.submit();
    component.patchDraft({ academicTitle: initialTitle });

    api.profile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 503 })));
    await component.check();
    expect(component.edit.state()).toBe('unknown_result');
    expect(component.editorDraftChanged()).toBeTrue();

    api.profile.and.returnValue(of({ data: { ...profile, version: 2 }, meta: { version: 2 } }));
    await component.check();
    expect(component.draft.academicTitle).toBe(initialTitle);
    expect(component.editorDraftChanged()).toBeFalse();
    expect(component.edit.state()).toBe('unknown_result');
    expect(api.patchProfile).toHaveBeenCalledTimes(1);
  });
  it('AC-002: an email without a local member does not issue the ordinary command', async () => {
    component.create();
    component.patchDraft({ ...draftBase, mode: 'partial', email: 'new@example.test' });
    await component.submit();
    expect(component.error()).toContain('Vínculo local indisponível');
    expect(api.register).not.toHaveBeenCalled();
  });
  it('AC-002: an earlier email refusal leaves the corrected email ready for a new confirmation', async () => {
    const active = useMember({ ...member, state: 'active' });
    await component.editSharedPerson(active);
    const response = new Subject<Envelope<Person>>();
    const corrected = 'novo@example.test';
    api.patchPerson.and.returnValues(response,
      of({ data: { ...person, email: corrected, version: 2 }, meta: { version: 2 } }));
    component.patchDraft({ email: 'indisponivel@example.test' });
    const saving = component.submit();
    await settle();
    component.patchDraft({ email: corrected });
    response.error(new ApiError({
      statusCode: 409, body: { code: 'EMAIL_CONFLICT', message: 'Endereço indisponível.' },
    }));
    await saving;
    expect(component.edit.state()).toBe('ready');
    expect(component.edit.message()).toContain('O envio anterior foi recusado.');
    expect(component.draft.email).toBe(corrected);
    await component.submit();
    expect(api.patchPerson.calls.allArgs()).toEqual([
      [person.id, { email: 'indisponivel@example.test' }, 1],
      [person.id, { email: corrected }, 1],
    ]);
  });
  it('AC-003: a confirmed transition conflict rereads the version before allowing a new confirmation', async () => {
    api.membership.and.returnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
    await component.completeMember(member);
    component.reason = 'Retomada autorizada';
    await component.performAction();
    expect(component.writeState()).toBe('conflict');
    useMember({ ...member, version: 3 });
    await component.checkWrite();
    expect(component.writeState()).toBe('ready');
    expect(component.reason).toBe('Retomada autorizada');
    expect(api.membership).toHaveBeenCalledTimes(1);
    await component.performAction();
    expect(api.membership.calls.mostRecent().args).toEqual([member.id, 'pending', 'Retomada autorizada', 3]);
  });
  it('AC-003: a read showing a pending membership never authorizes repeating an uncertain transition', async () => {
    api.membership.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await component.completeMember(member);
    component.reason = 'Retomada autorizada';
    await component.performAction();
    useMember({ ...member, state: 'pending', version: 3 });
    await component.checkWrite();
    expect(component.writeState()).toBe('unknown');
    expect(component.writeMessage()).toContain('inconclusivo');
    await component.performAction();
    expect(api.membership).toHaveBeenCalledTimes(1);
    expect(api.register).not.toHaveBeenCalled();
  });
  it('AC-FR-014-01/005-05: pending identity is fixed even if a draft email is tampered with', async () => {
    component.people.set([]);
    await component.completeMember(useMember({ ...member, state: 'pending' }));
    expect(component.draft.email).toBe(person.email);
    component.patchDraft({ email: 'another@example.test' });
    await component.submit();
    expect(api.register.calls.mostRecent().args[0].credential).toEqual({ email: person.email });
  });
  it('D-023/AC-FR-005-04: own master without person uses the authenticated bridge, keeping identity and omitting CNPJ/password/role', async () => {
    Object.defineProperty(component, 'own', { value: true });
    component.auth.context.set({ organizationId: 'A', role: 'master' });
    const ownMaster: Membership = { ...member, role: 'master', state: 'active' };
    component.people.set([]);
    useMember(ownMaster, true);
    api.profiles.and.returnValue(of([]));
    expect(component.items()).toEqual([ownMaster]);
    await component.editMember(ownMaster);
    expect(component.masterCompletion()).toBeTrue();
    component.patchDraft({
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
    component.passwordFields.controls.current.setValue('Current123!');
    await component.editMember({
      ...member,
      email: 'peer@example.test',
      role: 'student',
      state: 'active',
    });
    expect(api.profiles).not.toHaveBeenCalled();
    component.auth.context.set({ role: 'administrator', organizationId: 'A' });
    await component.editSharedPerson({
      ...member, email: 'peer@example.test', role: 'administrator', state: 'active',
    });
    expect(api.registrationData).not.toHaveBeenCalled();
  });
  it('AC-FR-004-07: own password mismatch sends no request; confirmed password change clears secrets', async () => {
    Object.defineProperty(component, 'own', { value: true });
    component.passwordFields.controls.current.setValue('Current123!');
    component.password = 'Secret123!';
    component.passwordConfirmation = 'Different123!';
    const form = document.createElement('form');
    await component.changeOwnPassword(form);
    expect(api.changePassword).not.toHaveBeenCalled();
    component.passwordConfirmation = component.password;
    await component.changeOwnPassword(form);
    expect(api.changePassword).toHaveBeenCalledWith('Current123!', 'Secret123!');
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
    expect(component.passwordError()).toContain('Não foi possível confirmar');
    expect(api.changePassword).toHaveBeenCalledTimes(1);
  });
  it('AC-FR-004-03/D-046: confirmed refusal preserves draft; malformed success is unknown', async () => {
    useMember({ ...member, state: 'active' });
    component.create();
    component.patchDraft({ ...draftBase, mode: 'partial', credentialMode: 'existing', email: person.email });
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
    api = jasmine.createSpyObj('PeopleApi', [
      'people', 'memberships', 'membershipRecord', 'registrationData', 'profiles',
    ]);
    api.people.and.returnValue(of([person]));
    api.memberships.and.returnValue(of([{ ...member, state: 'pending' }]));
    api.profiles.and.returnValue(of([profile]));
    await TestBed.configureTestingModule({
      imports: [PeopleComponent],
      providers: [
        { provide: PeopleApi, useValue: api },
        { provide: AssistedRegistrationApi, useValue: {} },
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
  it('D-046: shared native modal opens explicitly, focuses a field and returns focus after cancellation', async () => {
    const fixture = TestBed.createComponent(PeopleComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const opener = fixture.nativeElement.querySelector('.list-head button') as HTMLButtonElement;
    opener.focus();
    opener.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const dialog = fixture.nativeElement.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.open).toBeTrue();
    expect(dialog.getAttribute('aria-labelledby')).toBe('people-editor-title');
    expect(document.activeElement).toBe(dialog.querySelector('select[name=role]'));
    // The browser owns containment and Escape for showModal; cancel is its public event.
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('dialog[open]')).toBeNull();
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
      c.patchDraft({ role: role });
      c.step.set(4);
      fixture.detectChanges();
      const names = [
        ...fixture.nativeElement.querySelectorAll('fieldset input, fieldset select'),
      ].map((e: unknown) => (e as HTMLInputElement).name);
      expect(names.sort()).toEqual([...fields].sort());
    }
    c.patchDraft({ credentialMode: 'existing' });
    c.step.set(1);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input[type=password]')).toBeNull();
    c.patchDraft({ initialPassword: 'Secret123!' });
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
    const master: Membership = { ...member, role: 'master', state: 'active' };
    api.memberships.and.returnValue(of([master]));
    api.membershipRecord.and.returnValue(of({ data: master, meta: { version: master.version } }));
    api.registrationData.and.returnValue(of(sourceReply(master, true)));
    fixture.detectChanges();
    await fixture.whenStable();
    await c.editMember(master);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog[open]')).toBeNull();
    expect(fixture.nativeElement.querySelector('.own-editor')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('input[name=newPassword]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('input[name=initialPassword]')).toBeNull();
  });
});

describe('REGRESSION — FEAT-003 FR-015 and listing actions HTTP integration', () => {
  const origin = 'http://people-api.test';
  const personId = '11111111-1111-4111-8111-111111111111';
  const membershipId = '22222222-2222-4222-8222-222222222222';
  const participant = {
    ...member,
    id: membershipId,
    personId,
    person: { id: personId, displayName: 'Ana Martins' as string | null },
    state: 'active',
  };
  const completePerson = { ...person, id: personId };
  let http: HttpTestingController;
  let auth: AuthService;
  function memberOrigin(record: Membership, absent = false) {
    const path = origin + '/api/v1/memberships/' + record.id;
    http.expectOne({ method: 'GET', url: path })
      .flush({ data: record, meta: { version: record.version } });
    http.expectOne({ method: 'GET', url: path + '/registration-data' })
      .flush(sourceReply(record, absent));
  }
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PeopleComponent],
      providers: [
        provideRouter([{ path: 'login', component: LoginComponent }]),
        provideHttpClient(withXhr(), withInterceptors([apiErrorInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: origin },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    auth.setSession({
      accessToken: 'x.' + btoa(JSON.stringify({ email: participant.email })) + '.x',
      expiresIn: 900,
      context: { role: 'administrator', organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    });
  });
  afterEach(() => http.verify());
  async function load(members = [participant], people: Person[] = [completePerson]) {
    const fixture = TestBed.createComponent(PeopleComponent);
    fixture.detectChanges();
    for (const [path, data] of [
      ['people', people],
      ['memberships', members],
    ] as const) {
      const request = http.expectOne((r) => r.url === origin + '/api/v1/' + path);
      expect(request.request.method).toBe('GET');
      expect(request.request.headers.get('Authorization')).toBe('Bearer ' + auth.getToken());
      expect(request.request.params.get('page[size]')).toBe('100');
      expect(request.request.params.has('page[after]')).toBeFalse();
      request.flush({ data, page: { next: null } });
    }
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  it('AC-FR-015-03/04: reads the resource projection even without a full person and renders long HTML names as text with a secondary ID', async () => {
    const name = '<img src=x onerror=alert(1)> ' + 'Nome completo longo '.repeat(12);
    const fixture = await load(
      [{ ...participant, person: { id: personId, displayName: name }, state: 'inactive' }],
      [],
    );
    const row: HTMLElement = fixture.nativeElement.querySelector('.item');
    expect(row.querySelector('strong')?.textContent).toBe(name);
    expect(row.textContent).toContain(personId);
    expect(row.querySelector('img')).toBeNull();
    fixture.componentInstance.searchControl.setValue('nome completo longo');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.item').length).toBe(1);
    http.expectNone((r) => r.url.includes('/profiles/'));
  });
  it('AC-FR-015-03/04: distinguishes pending and unavailable names without substituting directory data', async () => {
    const fixture = await load([
      { ...participant, person: { id: personId, displayName: null }, state: 'pending' },
      {
        ...participant,
        id: '33333333-3333-4333-8333-333333333333',
        person: { id: personId, displayName: null },
      },
    ]);
    const names = [...fixture.nativeElement.querySelectorAll('.item strong')].map(
      (e: unknown) => (e as HTMLElement).textContent,
    );
    expect(names).toEqual(['Cadastro pendente', 'Nome indisponível']);
    expect(fixture.nativeElement.querySelector('.item p').textContent).toContain('Pendente');
    expect(fixture.nativeElement.textContent).toContain(participant.email);
  });
  it('AC-001: shows the pending state alongside a known name and omits absent support email', async () => {
    const fixture = await load([{ ...participant, email: '', state: 'pending' }], []);
    const row: HTMLElement = fixture.nativeElement.querySelector('.item');
    expect(row.querySelector('strong')?.textContent).toBe(participant.person.displayName ?? undefined);
    expect(row.textContent).toContain('Pendente');
    expect(row.textContent).not.toContain(participant.email);
  });
  it('listing-actions: hides unauthorized master actions and uses one neutral direct action or one disclosure for several', async () => {
    const inactive = { ...participant, personId: 'different-person', id: 'inactive', state: 'inactive' };
    const fixture = await load([
      participant,
      { ...participant, id: '33333333-3333-4333-8333-333333333333', role: 'master' },
      inactive,
    ]);
    let rows: HTMLElement[] = [...fixture.nativeElement.querySelectorAll('.item')];
    expect(rows[0].querySelectorAll('.action-trigger').length).toBe(0);
    expect(rows[0].querySelectorAll('app-record-actions > button').length).toBe(1);
    expect(rows[0].querySelector('button')?.textContent).toContain('Editar perfil');
    expect(rows[1].querySelectorAll('button').length).toBe(0);
    expect(rows[2].querySelectorAll('button').length).toBe(1);
    expect(rows[2].querySelector('button')?.textContent).toContain('Reativar como pendente');
    auth.context.set({ role: 'master', organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    fixture.detectChanges();
    rows = [...fixture.nativeElement.querySelectorAll('.item')];
    expect(rows[1].querySelectorAll('app-record-actions > button').length).toBe(1);
    expect(rows[1].querySelector('.action-trigger')).not.toBeNull();
    expect(rows[1].querySelector('.primary')).toBeNull();
  });
  it('listing-actions/D-046: disclosure supports keyboard, Escape, explicit confirmation and return to its trigger', async () => {
    const fixture = await load();
    const trigger = fixture.nativeElement.querySelector('.action-trigger') as HTMLButtonElement;
    expect(trigger.getAttribute('aria-label')).toContain('Ana Martins');
    expect(trigger.getAttribute('aria-label')).toContain(personId);
    trigger.focus();
    trigger.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const menu = fixture.nativeElement.querySelector('[popover]') as HTMLElement;
    expect(menu.matches(':popover-open')).toBeTrue();
    const options = [...menu.querySelectorAll<HTMLButtonElement>('button')];
    options[0].focus();
    options[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(options[1]);
    menu.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    expect(menu.matches(':popover-open')).toBeFalse();
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    options.find((b) => b.textContent?.includes('Inativar vínculo'))!.click();
    fixture.detectChanges();
    expect(menu.matches(':popover-open')).toBeFalse();
    const dialog = fixture.nativeElement.querySelector('dialog') as HTMLElement;
    expect(dialog.textContent).toContain('Ana Martins');
    expect(dialog.textContent).toContain(personId);
    expect(document.activeElement?.textContent).toContain('Cancelar');
    (dialog.querySelector('textarea') as HTMLTextAreaElement).value = 'Encerramento local';
    dialog.querySelector('textarea')!.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    [...dialog.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Confirmar inativação'))!
      .click();
    memberOrigin(participant);
    await settle();
    const patch = http.expectOne({ method: 'PATCH', url: origin + '/api/v1/memberships/' + membershipId });
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.headers.get('If-Match')).toBe('"2"');
    expect(patch.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(patch.request.body).toEqual({ state: 'inactive', reason: 'Encerramento local' });
    patch.flush({ data: { ...participant, state: 'inactive', version: 3 }, meta: { version: 3 } });
    await fixture.whenStable();
    http
      .expectOne((r) => r.url === origin + '/api/v1/people')
      .flush({ data: [completePerson], page: { next: null } });
    http
      .expectOne((r) => r.url === origin + '/api/v1/memberships')
      .flush({ data: [{ ...participant, state: 'inactive', version: 3 }], page: { next: null } });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog[open]')).toBeNull();
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('h2'));
  });
  it('AC-FR-015-05: follows opaque cursors, keeps homonyms distinct and refreshes current names', async () => {
    const fixture = TestBed.createComponent(PeopleComponent);
    fixture.detectChanges();
    http
      .expectOne((r) => r.url === origin + '/api/v1/people')
      .flush({ data: [], page: { next: null } });
    http
      .expectOne((r) => r.url === origin + '/api/v1/memberships')
      .flush({ data: [participant], page: { next: 'opaque-A-next' } });
    const next = http.expectOne((r) => r.url === origin + '/api/v1/memberships');
    expect(next.request.params.get('page[after]')).toBe('opaque-A-next');
    expect(next.request.params.get('page[size]')).toBe('100');
    const otherId = '44444444-4444-4444-8444-444444444444';
    const other = {
      ...participant,
      id: '55555555-5555-4555-8555-555555555555',
      personId: otherId,
      person: { id: otherId, displayName: 'Ana Martins' },
      email: 'homonima@example.test',
    };
    next.flush({ data: [other], page: { next: null } });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.item').length).toBe(2);
    expect(fixture.nativeElement.textContent).toContain(personId);
    expect(fixture.nativeElement.textContent).toContain(otherId);
    const refresh = fixture.componentInstance.load();
    http
      .expectOne((r) => r.url === origin + '/api/v1/people')
      .flush({ data: [], page: { next: null } });
    http
      .expectOne((r) => r.url === origin + '/api/v1/memberships')
      .flush({
        data: [{ ...participant, person: { id: personId, displayName: 'Ana Renomeada' } }, other],
        page: { next: null },
      });
    await refresh;
    fixture.detectChanges();
    const rows: HTMLElement[] = [...fixture.nativeElement.querySelectorAll('.item')];
    expect(rows[0].querySelector('strong')?.textContent).toBe('Ana Renomeada');
    expect(rows[1].querySelector('strong')?.textContent).toBe('Ana Martins');
  });
  it('AC-FR-004-08/AC-FR-015-06: edits the fixed role using versioned write DTOs without sending enriched person labels', async () => {
    const fixture = await load();
    const c = fixture.componentInstance;
    const enrichedProfile: Profile = {
      ...profile,
      id: '66666666-6666-4666-8666-666666666666',
      personId,
      person: participant.person,
    };
    const editing = c.editMember(participant);
    http
      .expectOne((r) => r.url === origin + '/api/v1/profiles/teacher')
      .flush({ data: [enrichedProfile], page: { next: null } });
    await settle();
    http.expectOne(origin + '/api/v1/memberships/' + participant.id)
      .flush({ data: participant, meta: { version: participant.version } });
    await settle();
    http
      .expectOne(origin + '/api/v1/profiles/teacher/' + enrichedProfile.id)
      .flush({ data: enrichedProfile, meta: { version: 1 } });
    await editing;
    c.patchDraft({ academicTitle: 'Doutorado' });
    const saving = c.submit();
    http.expectOne(origin + '/api/v1/memberships/' + participant.id)
      .flush({ data: participant, meta: { version: participant.version } });
    await settle();
    const patch = http.expectOne(origin + '/api/v1/profiles/teacher/' + enrichedProfile.id);
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(patch.request.headers.get('If-Match')).toBe('"1"');
    expect(patch.request.body).toEqual({ academicTitle: 'Doutorado' });
    patch.flush({
      data: { ...enrichedProfile, academicTitle: 'Doutorado', version: 2 },
      meta: { version: 2 },
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    http
      .expectOne((r) => r.url === origin + '/api/v1/people')
      .flush({ data: [completePerson], page: { next: null } });
    http
      .expectOne((r) => r.url === origin + '/api/v1/memberships')
      .flush({ data: [participant], page: { next: null } });
    await saving;
    expect(c.edit.state()).toBe('success');
    expect(c.open()).toBeTrue();
    http.expectNone((r) => r.method === 'PATCH' && r.url.includes('/people/'));
  });
  it('AC-FR-004-07/AC-FR-014-02: reactivation becomes pending before review and registration reuses the credential without labels or password', async () => {
    const inactive = { ...participant, state: 'inactive' };
    const fixture = await load([inactive]);
    const c = fixture.componentInstance;
    await c.completeMember(inactive);
    http.expectNone({ method: 'PATCH', url: origin + '/api/v1/memberships/' + membershipId });
    c.reason = 'Retomada autorizada';
    const reactivating = c.performAction();
    memberOrigin(inactive);
    await settle();
    const transition = http.expectOne({ method: 'PATCH', url: origin + '/api/v1/memberships/' + membershipId });
    expect(transition.request.body.state).toBe('pending');
    expect(Object.keys(transition.request.body).sort()).toEqual(['reason', 'state']);
    const pending = { ...inactive, state: 'pending', version: 3 };
    transition.flush({ data: pending, meta: { version: 3 } });
    await settle();
    http.expectOne((r) => r.url === origin + '/api/v1/people')
      .flush({ data: [completePerson], page: { next: null } });
    http.expectOne((r) => r.url === origin + '/api/v1/memberships')
      .flush({ data: [pending], page: { next: null } });
    await reactivating;
    expect(c.completing()).toBeNull();
    expect(c.writeMessage()).toContain('sem acesso');
    const completing = c.completeMember(pending);
    memberOrigin(pending);
    const enrichedProfile = {
      ...profile,
      id: '66666666-6666-4666-8666-666666666666',
      personId,
      person: participant.person,
    };
    http
      .expectOne((r) => r.url === origin + '/api/v1/profiles/teacher')
      .flush({ data: [enrichedProfile], page: { next: null } });
    await completing;
    expect(c.completing()?.state).toBe('pending');
    expect(c.writeMessage()).toContain('sem acesso');
    const saving = c.submit();
    memberOrigin(pending);
    await settle();
    const request = http.expectOne(origin + '/api/v1/people/registrations');
    expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(request.request.body.credential).toEqual({ email: participant.email });
    expect(request.request.body.profile).toEqual({
      graduation: 'Matemática',
      academicTitle: 'Mestrado',
      salary: { amount: 5000, currency: 'BRL' },
    });
    expect(Object.keys(request.request.body.person).sort()).toEqual([
      'address',
      'birthday',
      'name',
    ]);
    request.flush({
      data: {
        personId,
        membershipId,
        profileId: enrichedProfile.id,
        role: 'teacher',
        state: 'active',
      },
      meta: { version: 4 },
    });
    await Promise.resolve();
    http
      .expectOne((r) => r.url === origin + '/api/v1/people')
      .flush({ data: [completePerson], page: { next: null } });
    http
      .expectOne((r) => r.url === origin + '/api/v1/memberships')
      .flush({ data: [{ ...participant, version: 4 }], page: { next: null } });
    await saving;
    expect(c.writeState()).toBe('success');
    expect(c.open()).toBeTrue();
  });
  for (const mode of ['partial', 'complete'] as const) {
    it(`AC-STD-004/AC-FR-004-05: typed ${mode} registration composes shared modal, local fields and real HTTP without closing on success`, async () => {
      const source = { ...participant, role: 'worker' } as const;
      const fixture = await load([source]);
      const c = fixture.componentInstance;
      (fixture.nativeElement.querySelector('.list-head button') as HTMLButtonElement).click();
      fixture.detectChanges();
      await fixture.whenStable();
      const dialog = fixture.nativeElement.querySelector('dialog') as HTMLDialogElement;
      const set = (selector: string, value: string) => {
        const control = dialog.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
        control.value = value;
        control.dispatchEvent(
          new Event(control instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
        );
        fixture.detectChanges();
      };
      const next = () => {
        [...dialog.querySelectorAll<HTMLButtonElement>('button')]
          .find((button) => button.textContent?.includes('Próxima etapa'))!
          .click();
        fixture.detectChanges();
      };
      set('select[name=role]', 'teacher');
      set('select[name=mode]', mode);
      next();
      expect(c.step()).toBe(1);
      set('input[name=email]', source.email);
      expect(dialog.querySelector('input[name=initialPassword]')).toBeNull();
      next();
      memberOrigin(source, true);
      await fixture.whenStable();
      fixture.detectChanges();
      expect(c.step()).toBe(2);
      next();
      expect(c.step()).toBe(2); // Required local name and date fields prevent progression.
      set('input[name=firstName]', 'Beatriz');
      set('input[name=lastName]', 'Silva');
      set('input[name=birthday]', '1995-04-30');
      expect(c.form.controls.name.controls.middleName.value).toBe('');
      next();
      for (const [name, value] of Object.entries({
          street: 'Rua A',
          avenue: 'Centro',
          city: 'São Paulo',
          zip: '01001000',
          number: '5',
          addressState: 'SP',
      })) set(`input[name=${name}]`, value);
      next();
      if (mode === 'complete') {
        set('input[name=graduation]', 'Letras');
        set('input[name=academicTitle]', 'Mestrado');
        set('input[name=salaryAmount]', '4000.50');
        next();
      }
      expect(c.step()).toBe(c.steps().length - 1);
      expect(c.form.valid).toBeTrue();
      expect(dialog.textContent).not.toContain('Secret123!');
      const form = dialog.querySelector('form')!;
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      fixture.detectChanges();
      memberOrigin(source, true);
      await settle();
      const request = http.expectOne(origin + '/api/v1/people/registrations');
      expect(request.request.method).toBe('POST');
      expect(request.request.headers.get('Authorization')).toBe('Bearer ' + auth.getToken());
      expect(request.request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
      expect(request.request.body).toEqual({
        mode,
        role: 'teacher',
        credential: { email: source.email },
        person: {
                name: { firstName: 'Beatriz', lastName: 'Silva' },
                birthday: '1995-04-30',
                address: {
                  street: 'Rua A',
                  avenue: 'Centro',
                  city: 'São Paulo',
                  zip: '01001000',
                  number: 5,
                  state: 'SP',
                },
        },
        ...(mode === 'complete'
          ? {
              profile: {
                graduation: 'Letras',
                academicTitle: 'Mestrado',
                salary: { amount: 4000.5, currency: 'BRL' },
              },
            }
          : {}),
      });
      if (mode === 'partial') {
        fixture.detectChanges();
        const back = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
          .find((button) => button.textContent?.trim() === 'Voltar')!;
        expect(back.disabled).toBeFalse();
        back.click();
        fixture.detectChanges();
        set('input[name=street]', 'Rua editada enquanto o envio estava pendente');
        expect(c.draft.street).toContain('Rua editada');
      }
      request.flush(
        {
          data: {
            personId,
            membershipId,
            role: 'teacher',
            state: mode === 'partial' ? 'pending' : 'active',
            profileId: mode === 'partial' ? null : '66666666-6666-4666-8666-666666666666',
          },
          meta: { version: 1 },
        },
        { status: 201, statusText: 'Created' },
      );
      await Promise.resolve();
      http
        .expectOne((r) => r.url === origin + '/api/v1/people')
        .flush({ data: [completePerson], page: { next: null } });
      http
        .expectOne((r) => r.url === origin + '/api/v1/memberships')
        .flush({ data: [participant], page: { next: null } });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(c.writeState()).toBe('success');
      expect(dialog.open).toBeTrue();
      expect(c.draft.initialPassword).toBe('');
      if (mode === 'partial') {
        expect(c.editorDraftChanged()).toBeTrue();
        expect(c.draft.street).toContain('Rua editada');
        set('input[name=street]', 'Rua A');
        expect(c.editorDraftChanged()).toBeFalse();
      }
      http.expectNone((r) => r.method === 'POST');
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      fixture.detectChanges();
      await fixture.whenStable();
      expect(c.open()).toBeFalse();
    });
  }
  it('AC-FR-015-06: context expiration clears names, closes menus and ignores responses from the prior context', async () => {
    const fixture = await load();
    (fixture.nativeElement.querySelector('.action-trigger') as HTMLButtonElement).click();
    const reload = fixture.componentInstance.load();
    const peopleRequest = http.expectOne((r) => r.url === origin + '/api/v1/people');
    const membersRequest = http.expectOne((r) => r.url === origin + '/api/v1/memberships');
    auth.expire();
    await reload;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.item')).toBeNull();
    expect(fixture.nativeElement.querySelector(':popover-open')).toBeNull();
    expect(peopleRequest.cancelled).toBeTrue();
    expect(membersRequest.cancelled).toBeTrue();
    expect(fixture.nativeElement.textContent).not.toContain('Ana Martins');
  });
});
