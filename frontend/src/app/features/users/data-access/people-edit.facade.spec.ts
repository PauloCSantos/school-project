import { TestBed } from '@angular/core/testing';
import { of, throwError, Subject } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { PeopleEditFacade, personDiff, profileDiff } from './people-edit.facade';
import { PeopleApi, Person, Profile } from './people-api.service';
import { AuthService } from '../../../core/services/auth.service';
const person: Person = {
  id: 'person',
  name: { fullName: 'Ana Martins', shortName: 'Ana M' },
  email: 'ana@example.test',
  birthday: '1990-01-30',
  address: {
    street: 'Rua Escola',
    avenue: 'Centro',
    city: 'São Paulo',
    zip: '01001000',
    number: 12,
    state: 'SP',
  },
  state: 'active',
  version: 1,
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
const e = (data: Person | Profile) => ({ data, meta: { version: data.version } });
describe('FEAT-003 PeopleEditFacade', () => {
  let facade: PeopleEditFacade,
    api: {
      patchPerson: jasmine.Spy;
      patchProfile: jasmine.Spy;
      person: jasmine.Spy;
      profile: jasmine.Spy;
    },
    contextChanged: Subject<void>;
  beforeEach(() => {
    contextChanged = new Subject();
    api = {
      patchPerson: jasmine
        .createSpy()
        .and.returnValue(of(e({ ...person, birthday: '1991-01-30', version: 2 }))),
      patchProfile: jasmine
        .createSpy()
        .and.returnValue(of(e({ ...profile, academicTitle: 'Doutorado', version: 2 }))),
      person: jasmine.createSpy().and.returnValue(of(e(person))),
      profile: jasmine.createSpy().and.returnValue(of(e(profile))),
    };
    TestBed.configureTestingModule({
      providers: [
        PeopleEditFacade,
        { provide: PeopleApi, useValue: api },
        { provide: AuthService, useValue: { contextChanged } },
      ],
    });
    facade = TestBed.inject(PeopleEditFacade);
    facade.open(person, profile);
  });
  describe('PRD', () => {
    it('AC-FR-004-08: one resource diff never patches the other or sends forbidden fields', async () => {
      await facade.save({}, { academicTitle: 'Doutorado' });
      expect(api.patchPerson).not.toHaveBeenCalled();
      expect(api.patchProfile).toHaveBeenCalledOnceWith(
        'teacher',
        'profile',
        { academicTitle: 'Doutorado' },
        1,
      );
      expect(facade.state()).toBe('success');
    });
    it('AC-FR-004-08: confirmed person is preserved after profile rejection; reads before explicit retry, never repeats person', async () => {
      api.patchProfile.and.returnValues(
        throwError(() => new HttpErrorResponse({ status: 422 })),
        of(e({ ...profile, academicTitle: 'Doutorado', version: 2 })),
      );
      await facade.save({ birthday: '1991-01-30' }, { academicTitle: 'Doutorado' });
      expect(facade.state()).toBe('partial_success');
      expect(facade.personStatus()).toContain('confirmada');
      await facade.retry();
      expect(api.patchProfile).toHaveBeenCalledTimes(1);
      await facade.check();
      expect(facade.verified()).toBeTrue();
      await facade.retry();
      expect(facade.state()).toBe('success');
      expect(api.patchPerson).toHaveBeenCalledTimes(1);
      expect(api.patchProfile).toHaveBeenCalledTimes(2);
    });
    it('AC-FR-004-08: a GET showing the desired state ends recovery without confirming the lost response', async () => {
      api.patchProfile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
      api.profile.and.returnValue(of(e({ ...profile, academicTitle: 'Doutorado', version: 2 })));
      await facade.save({}, { academicTitle: 'Doutorado' });
      expect(facade.state()).toBe('unknown_result');
      await facade.retry();
      expect(api.patchProfile).toHaveBeenCalledTimes(1);
      await facade.check();
      expect(facade.state()).toBe('observed');
      expect(facade.profileStatus()).toContain('pedido anterior não foi confirmado');
      expect(api.patchProfile).toHaveBeenCalledTimes(1);
    });
    it('AC-FR-004-08: lost person response is read, then profile is read before allowing only its pending patch', async () => {
      api.patchPerson.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
      api.person.and.returnValue(of(e({ ...person, birthday: '1991-01-30', version: 2 })));
      await facade.save({ birthday: '1991-01-30' }, { academicTitle: 'Doutorado' });
      expect(api.patchProfile).not.toHaveBeenCalled();
      await facade.check();
      expect(facade.state()).toBe('partial_success');
      expect(facade.verified()).toBeTrue();
      await facade.retry();
      expect(facade.state()).toBe('success');
      expect(api.patchPerson).toHaveBeenCalledTimes(1);
    });
  });
  it('AC-FR-004-08: another edit after success sends the new diff using the confirmed version', async () => {
    await facade.save({}, { academicTitle: 'Doutorado' });
    api.patchProfile.and.returnValue(
      of(e({ ...profile, academicTitle: 'Pós-doutorado', version: 3 })),
    );
    await facade.save({}, { academicTitle: 'Pós-doutorado' });
    expect(api.patchProfile).toHaveBeenCalledTimes(2);
    expect(api.patchProfile.calls.mostRecent().args).toEqual([
      'teacher',
      'profile',
      { academicTitle: 'Pós-doutorado' },
      2,
    ]);
  });
  it('AC-FR-004-08: unreadable successful response requires a query and never repeats the confirmed write', async () => {
    api.patchProfile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 200 })));
    api.profile.and.returnValue(of(e({ ...profile, academicTitle: 'Doutorado', version: 2 })));
    await facade.save({}, { academicTitle: 'Doutorado' });
    expect(facade.state()).toBe('unknown_result');
    await facade.retry();
    await facade.check();
    expect(facade.state()).toBe('observed');
    expect(api.patchProfile).toHaveBeenCalledTimes(1);
  });
  describe('EDGE CASES', () => {
    it('AC-003: a profile read for another person removes the original recovery', async () => {
      facade.openProfile(profile);
      api.patchProfile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
      api.profile.and.returnValue(of(e({ ...profile, personId: 'another-person', version: 2 })));
      await facade.save({}, { academicTitle: 'Doutorado' });
      await expectAsync(facade.check()).toBeRejectedWithError('O cadastro selecionado não está mais disponível.');
      expect(facade.profile).toBeNull();
      expect(facade.currentBaseRead()).toBeFalse();
      expect(api.patchProfile).toHaveBeenCalledTimes(1);
    });

    it('AC-FR-004-08: failed verification remains unknown and forbids retry', async () => {
      api.patchProfile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
      api.profile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 500 })));
      await facade.save({}, { academicTitle: 'Doutorado' });
      await facade.check();
      expect(facade.state()).toBe('unknown_result');
      expect(facade.verified()).toBeFalse();
      await facade.retry();
      expect(api.patchProfile).toHaveBeenCalledTimes(1);
    });
    it('AC-FR-004-08: larger version with divergent fields requires review, not silent overwrite', async () => {
      api.patchProfile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
      api.profile.and.returnValue(of(e({ ...profile, academicTitle: 'Concorrente', version: 4 })));
      await facade.save({}, { academicTitle: 'Doutorado' });
      await facade.check();
      expect(facade.state()).toBe('conflict');
      expect(facade.profilePatch.academicTitle).toBe('Doutorado');
      expect(facade.profile?.version).toBe(4);
      await facade.retry();
      expect(api.patchProfile).toHaveBeenCalledTimes(1);
    });
    it('AC-FR-004-08: another failed retry keeps the confirmed step and draft', async () => {
      api.patchProfile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 422 })));
      await facade.save({ birthday: '1991-01-30' }, { academicTitle: 'Doutorado' });
      await facade.check();
      await facade.retry();
      expect(facade.state()).toBe('partial_success');
      expect(facade.person?.birthday).toBe('1991-01-30');
      expect(facade.profilePatch.academicTitle).toBe('Doutorado');
      expect(api.patchPerson).toHaveBeenCalledTimes(1);
    });
    it('AC-FR-004-08: no diff sends no mutation; name/address diffs contain complete valid objects', async () => {
      expect(personDiff(person, { address: { ...person.address, number: 42 } })).toEqual({
        address: { ...person.address, number: 42 },
      });
      expect(profileDiff(profile, { salary: { amount: 5000, currency: 'BRL' } })).toEqual({});
      await facade.save({ birthday: person.birthday }, {});
      expect(api.patchPerson).not.toHaveBeenCalled();
      expect(api.patchProfile).not.toHaveBeenCalled();
    });
  });
  describe('REGRESSION', () => {
    it('AC-FR-004-08/FEAT-002: context switch during verification clears all drafts and ignores the late response', async () => {
      const read = new Subject<ReturnType<typeof e>>();
      api.patchProfile.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
      api.profile.and.returnValue(read);
      await facade.save({}, { academicTitle: 'Doutorado' });
      const check = facade.check();
      contextChanged.next();
      read.next(e({ ...profile, academicTitle: 'Doutorado', version: 2 }));
      read.complete();
      await check;
      expect(facade.person).toBeNull();
      expect(facade.profilePatch).toEqual({});
      expect(facade.state()).toBe('ready');
    });
  });
});
