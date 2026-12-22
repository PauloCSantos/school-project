import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { AuthService } from '../../../core/services/auth.service';
import { clearBrowserSessionFixture, synchronousSessionLocks } from '../../../core/services/session-lock.testing';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import { authInterceptor } from '../../../core/interceptors/auth.interceptor';
import { apiErrorInterceptor } from '../../../core/interceptors/api-error.interceptor';
import { PeopleComponent } from '../pages/people/people.component';
import { Membership, PersonInput, PersonRegistrationData, ProfileByRole } from './dto/people.dto';

const base = 'http://localhost:3003';
const api = base + '/api/v1';
const email = 'candidate@example.test';
const person: PersonInput = {
  name: { firstName: 'Maria Clara', middleName: 'de Sá', lastName: 'Sousa e Melo' },
  birthday: '1990-05-03',
  address: {
    street: 'Rua Um', avenue: 'Centro', city: 'São Paulo', state: 'SP', zip: '01001000', number: 0,
  },
};
const member: Membership = {
  id: '11111111-1111-4111-8111-111111111111',
  personId: '22222222-2222-4222-8222-222222222222',
  person: { id: '22222222-2222-4222-8222-222222222222', displayName: 'Nome de exibição' },
  role: 'worker',
  state: 'active',
  email,
  version: 42,
  effectiveAt: '2026-01-01T00:00:00Z',
};
const sourcePath = api + '/memberships/' + member.id;
const sourceIdentity = {
  personId: member.personId, membershipId: member.id, role: member.role, email,
};
const complete: PersonRegistrationData = {
  ...sourceIdentity, baseState: 'complete', person, personVersion: 7,
};
const absent: PersonRegistrationData = {
  ...sourceIdentity, baseState: 'absent', person: null, personVersion: null,
};
const incomplete: PersonRegistrationData = {
  ...sourceIdentity, baseState: 'incomplete', personVersion: 7,
  person: { name: { firstName: person.name.firstName }, address: { state: 'SP' } },
};
const draftBase = {
  ...person.name, birthday: person.birthday,
  street: person.address.street, avenue: person.address.avenue, city: person.address.city,
  zip: person.address.zip, number: person.address.number, addressState: person.address.state,
};
const salary = { amount: 3200.5, currency: 'BRL' } as const;
const profiles: ProfileByRole = {
  administrator: { graduation: 'Gestão', salary },
  teacher: { graduation: 'Letras', academicTitle: 'Mestrado', salary },
  student: { paymentYear: 1000 },
  worker: { salary },
};
const bearer = 'x.' + btoa(JSON.stringify({ email })) + '.x';
const manager = { organizationId: 'school-a', role: 'administrator' } as const;
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('FEAT-010/F02 registration-base integration', () => {
  let http: HttpTestingController;
  let auth: AuthService;
  let routeData: { own: boolean };
  beforeEach(async () => {
    clearBrowserSessionFixture(base);
    routeData = { own: false };
    await TestBed.configureTestingModule({
      imports: [PeopleComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withXhr(), withInterceptors([apiErrorInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
        synchronousSessionLocks,
        { provide: ActivatedRoute, useValue: { snapshot: { data: routeData } } },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    auth.setSession({ accessToken: bearer, expiresIn: 900, context: manager });
  });
  afterEach(() => {
    http.verify();
    clearBrowserSessionFixture(base);
  });

  function flushList(path: string, data: object[]): void {
    http.expectOne((request) => request.method === 'GET' && request.url === api + '/' + path)
      .flush({ data, page: { next: null } });
  }
  function flushListing(members: Membership[] = []) {
    flushList('people', []);
    flushList('memberships', members);
  }
  async function load(records: Membership[] = []): Promise<ComponentFixture<PeopleComponent>> {
    const fixture = TestBed.createComponent(PeopleComponent);
    fixture.detectChanges();
    flushListing(records);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  function flushSource(record: Membership, snapshot: PersonRegistrationData): void {
    const path = api + '/memberships/' + record.id;
    const read = http.expectOne({ method: 'GET', url: path + '/registration-data' });
    expect(read.request.params.keys()).toEqual([]);
    expect(read.request.headers.get('Authorization')).toBe('Bearer ' + bearer);
    read.flush({ data: snapshot, meta: { version: record.version } });
    http.expectOne({ method: 'GET', url: path })
      .flush({ data: record, meta: { version: record.version } });
  }
  async function credentialStep(fixture: ComponentFixture<PeopleComponent>, mode: 'partial' | 'complete') {
    const c = fixture.componentInstance;
    c.create();
    c.patchDraft({ mode, credentialMode: 'existing', email });
    c.step.set(1);
    fixture.detectChanges();
    const form = fixture.nativeElement.querySelector('dialog form') as HTMLFormElement;
    return { c, advancing: c.nextStep(form) };
  }

  describe('PRD — four role profiles and both registration modes', () => {
    for (const role of Object.keys(profiles) as (keyof ProfileByRole)[]) {
      for (const mode of ['partial', 'complete'] as const) {
        for (const known of [false, true]) {
          it(`${role} / ${mode} / ${known ? 'local' : 'absent'}: restricts ordinary registration to authorized local memberships`, async () => {
            const sourceRole = role === 'worker' ? 'student' : 'worker';
            const selected = { ...member, role: sourceRole } as const;
            const source: PersonRegistrationData = { ...complete, role: sourceRole };
            const fixture = await load(known ? [selected] : []);
            const c = fixture.componentInstance;
            c.create();
            c.patchDraft({
              mode, role, email,
              graduation: 'Letras', academicTitle: 'Mestrado', salaryAmount: salary.amount,
              paymentYear: 1000,
            });
            if (role === 'administrator') c.patchDraft({ graduation: 'Gestão' });
            if (known) {
              c.step.set(1);
              fixture.detectChanges();
              const advancing = c.nextStep(fixture.nativeElement.querySelector('dialog form'));
              flushSource(selected, source);
              await advancing;
              expect(c.draft.firstName).toBe(person.name.firstName);
            } else c.patchDraft(draftBase);
            const saving = c.submit();
            if (!known) {
              await saving;
              expect(c.error()).toContain('Vínculo local indisponível');
              http.expectNone({ method: 'POST', url: api + '/people/registrations' });
              return;
            }
            flushSource(selected, source);
            await tick();
            const request = http.expectOne({ method: 'POST', url: api + '/people/registrations' });
            expect(request.request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
            expect(request.request.body).toEqual({
              mode, role,
              credential: { email },
              person,
              ...(mode === 'complete' ? { profile: profiles[role] } : {}),
            });
            request.flush({
              data: {
                membershipId: 'result-member', personId: member.personId, role,
                profileId: mode === 'complete' ? 'result-profile' : null,
                state: mode === 'complete' ? 'active' : 'pending',
              },
              meta: { version: 1 },
            });
            await tick();
            flushListing();
            await saving;
            expect(c.writeState()).toBe('success');
            expect(c.draft.initialPassword).toBe('');
          });
        }
      }
    }
  });

  describe('EDGE CASES — structured source and accountable maintenance', () => {
    for (const snapshot of [complete, incomplete, absent]) {
      it(`reads ${snapshot.baseState} only by local membership, retaining exact present fields`, async () => {
        const fixture = await load([member]);
        const { c, advancing } = await credentialStep(fixture, 'partial');
        flushSource(member, snapshot);
        await advancing;
        fixture.detectChanges();
        expect(c.origin()?.data).toEqual(snapshot);
        expect(c.draft.firstName).toBe(snapshot.person?.name?.firstName ?? '');
        expect(c.draft.lastName).toBe(snapshot.person?.name?.lastName ?? '');
        expect(c.draft.number).toBe(snapshot.person?.address?.number ?? null);
        const root = fixture.nativeElement as HTMLElement;
        expect(root.querySelector<HTMLInputElement>('input[name=firstName]')!.readOnly)
          .toBe(snapshot.baseState !== 'absent');
        expect(root.querySelector<HTMLInputElement>('input[name=lastName]')!.readOnly)
          .toBe(snapshot.baseState === 'complete');
        if (snapshot.baseState !== 'complete') {
          await c.submit();
          http.expectNone({ method: 'POST', url: api + '/people/registrations' });
        }
      });
    }

    it('legacy invalid fields block registration and only separate maintenance uses personVersion, not membership version', async () => {
      const invalid: PersonRegistrationData = {
        ...incomplete, person: { ...person, address: { ...person.address, zip: 'legacy' } },
      };
      const fixture = await load([member]);
      const { c, advancing } = await credentialStep(fixture, 'partial');
      flushSource(member, invalid);
      await advancing;
      fixture.detectChanges();
      expect(c.invalidStored()).toBeTrue();
      await c.submit();
      http.expectNone({ method: 'POST', url: api + '/people/registrations' });
      c.maintainBeforeRegistration();
      flushSource(member, invalid);
      await tick();
      expect(c.editingShared()).toBeTrue();
      c.patchDraft({ zip: person.address.zip });
      const saving = c.submit();
      flushSource(member, invalid);
      await tick();
      const patch = http.expectOne({ method: 'PATCH', url: api + '/people/' + member.personId });
      expect(patch.request.headers.get('If-Match')).toBe('"7"');
      expect(patch.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
      expect(patch.request.body).toEqual({ address: person.address });
      patch.flush({
        data: { id: member.personId, email, version: 8, state: 'active' },
        meta: { version: 8 },
      });
      await tick();
      flushListing([member]);
      await saving;
      expect(c.canReviewRegistration()).toBeTrue();
      const review = c.reviewAfterMaintenance();
      flushSource(member, { ...complete, personVersion: 8 });
      await review;
      expect(c.origin()?.data.personVersion).toBe(8);
      expect(c.steps()[c.step()]).toBe('Dados pessoais');
      http.expectNone({ method: 'POST', url: api + '/people/registrations' });
    });

    it('refuses a protected person even when the selected membership has a common role', async () => {
      const fixture = await load([member]);
      const c = fixture.componentInstance;
      const editing = c.editSharedPerson(member);
      http.expectOne({ method: 'GET', url: sourcePath }).flush({ data: member, meta: { version: 42 } });
      http.expectOne({ method: 'GET', url: sourcePath + '/registration-data' }).flush(
        { error: { code: 'FORBIDDEN', message: 'Cadastro master protegido.' } },
        { status: 403, statusText: 'Forbidden' },
      );
      await editing;
      expect(c.availableActions(member).map(({ kind }) => kind)).toEqual(['edit']);
      expect(c.open()).toBeFalse();
      http.expectNone((request) => request.method === 'PATCH');
    });
  });

  describe('assisted management for identities without a local membership', () => {
    const registrations = api + '/people/assisted-registrations';
    const id = '33333333-3333-4333-8333-333333333333';
    const state = { id, role: 'student', status: 'awaiting-first-access' } as const;
    const expiresAt = '2027-01-01T00:00:00Z';
    const attemptId = '44444444-4444-4444-8444-444444444444';
    let previousTheme: string | null;

    beforeEach(() => {
      previousTheme = document.documentElement.getAttribute('data-theme');
    });
    afterEach(() => {
      if (previousTheme === null) document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme', previousTheme);
    });

    for (const candidate of ['new@example.test', 'external-only@example.test']) {
      for (const theme of ['light', 'dark']) {
        it(`preserves lookup, issuance, handover and recovery for ${candidate} in ${theme}`, async () => {
          const fixture = await load([member]);
          const root = fixture.nativeElement as HTMLElement;
          document.documentElement.setAttribute('data-theme', theme);
          const c = fixture.componentInstance;
          const submitted = { role: state.role, email: candidate, person, profile: profiles.student };
          const profile = { data: { state, submitted }, meta: { version: 1 } };

          function button(scope: ParentNode, name: string): HTMLButtonElement {
            const result = [...scope.querySelectorAll('button')].find((element) =>
              element.textContent?.trim() === name,
            );
            if (!result) throw new Error('Missing action: ' + name);
            return result;
          }
          function flushAssistedList(version?: number): void {
            http.expectOne((request) => request.method === 'GET' && request.url === registrations)
              .flush({
                data: version ? [{ state, version, email: candidate, name: person.name }] : [],
                meta: { next: null },
              });
          }
          function managedRequest(method: string, path = '') {
            const request = http.expectOne({ method, url: registrations + path });
            expect(request.request.headers.get('Authorization')).toBe('Bearer ' + bearer);
            return request;
          }

          const search = root.querySelector<HTMLInputElement>('input[type=search]')!;
          search.value = candidate;
          search.dispatchEvent(new Event('input'));
          fixture.detectChanges();
          expect(root.textContent).toContain('Nenhum participante encontrado neste contexto.');

          button(root, 'Atendimento assistido').click();
          flushList('people/pre-registrations', []);
          flushAssistedList();
          await fixture.whenStable();
          fixture.detectChanges();
          const newAssisted = button(root, 'Novo atendimento');
          expect(newAssisted.getAttribute('matButton')).toBe('filled');
          newAssisted.click();
          c.patchDraft({ ...draftBase, role: state.role, email: candidate, paymentYear: 1000 });
          c.step.set(c.steps().length - 1);
          fixture.detectChanges();
          expect(root.querySelector('[aria-current=step]')?.textContent).toContain('Revisão');
          expect(root.querySelector('dialog[open] .wizard-review')?.textContent).toContain(candidate);
          expect(root.querySelector('input[type=password]')).toBeNull();
          button(root, 'Concluir cadastro').click();
          const issue = managedRequest('POST');
          expect(issue.request.body).toEqual(submitted);
          expect(issue.request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
          issue.flush({ data: { state, temporaryPassword: 'synthetic-temporary', expiresAt },
            meta: profile.meta }, { status: 201, statusText: 'Created' });
          await tick();
          flushList('people/pre-registrations', []);
          flushAssistedList(1);
          await tick();
          await fixture.whenStable();
          fixture.detectChanges();
          expect(root.querySelector('dialog[open] code')?.textContent).toBe('synthetic-temporary');

          const handover = button(root, 'Confirmar entrega');
          expect(handover.disabled).toBeTrue();
          const reference = root.querySelector<HTMLInputElement>('section[aria-label="Entrega presencial"] input')!;
          expect(document.activeElement).toBe(reference);
          reference.value = attemptId;
          reference.dispatchEvent(new Event('input'));
          fixture.detectChanges();
          expect(c.busy()).toBeFalse();
          expect(c.handoverReference.value).toBe(attemptId);
          expect(handover.disabled).toBeFalse();
          handover.click();
          const delivery = managedRequest('POST', '/' + id + '/handover');
          expect(delivery.request.headers.get('If-Match')).toBe('"1"');
          expect(delivery.request.body).toEqual({ confirmed: true, attemptId });
          delivery.flush(null, { status: 204, statusText: 'No Content' });
          await fixture.whenStable();
          fixture.detectChanges();
          expect(root.textContent).toContain('Entrega presencial confirmada.');
          expect(root.querySelector('dialog[open] code')).toBeNull();
          expect(document.activeElement).toBe(button(root, 'Preparar nova senha temporária'));
          c.closeConfirmed();
          fixture.detectChanges();

          button(root, 'Abrir cadastro').click();
          managedRequest('GET', '/' + id).flush(profile);
          await fixture.whenStable();
          fixture.detectChanges();
          const reissue = button(root, 'Preparar nova senha temporária');
          expect(reissue.getAttribute('matButton')).toBe('outlined');
          reissue.click();
          fixture.detectChanges();
          const confirm = root.querySelector('dialog[data-variant=confirmation][open]')!;
          button(confirm, 'Confirmar').click();
          const replacement = managedRequest('POST', '/' + id + '/temporary-password-reissues');
          expect(replacement.request.headers.get('If-Match')).toBe('"1"');
          expect(replacement.request.body).toEqual({ confirmed: true });
          const key = replacement.request.headers.get('Idempotency-Key');
          replacement.flush(null, { status: 503, statusText: 'Service Unavailable' });
          await fixture.whenStable();
          fixture.detectChanges();
          expect(root.textContent).toContain('Reemissão inconclusiva.');

          button(root, 'Conferir cadastro').click();
          const current = { ...profile, meta: { version: 2 } };
          managedRequest('GET', '/' + id).flush(current);
          await tick();
          const receipt = managedRequest('GET', '/receipt');
          expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
          receipt.flush({ data: { operation: 'reissue', originalStatus: 201,
            original: { data: state, meta: current.meta } } });
          await tick();
          managedRequest('GET', '/' + id).flush(current);
          await tick();
          flushList('people/pre-registrations', []);
          flushAssistedList(2);
          await fixture.whenStable();
          fixture.detectChanges();
          expect(c.assistedDetails()).toEqual(current);
          expect(root.textContent).toContain('O cadastro anterior foi confirmado.');
          expect(root.querySelector('input[type=password], dialog[open] code')).toBeNull();
        });
      }
    }
  });

  describe('REGRESSION — explicit credential action and draft lifetime', () => {
    for (const mode of ['legacy', 'slot']) {
      it(`nonmanager sends current/new passwords without refreshing a wrong password (${mode})`, async () => {
        routeData.own = true;
        const refreshSlot = mode === 'slot' ? 'b98b8f6d-45a9-43de-bf16-447eaa042580' : undefined;
        auth.setSession({
          accessToken: bearer, expiresIn: 900, context: { ...manager, role: 'worker' },
          refreshSlot, authExpiresAt: new Date(Date.now() + 900_000).toISOString(),
        });
        const fixture = await load([member]);
        const c = fixture.componentInstance;
        expect(c.availableActions(member)).toEqual([]);
        c.passwordFields.setValue({
          current: 'Synthetic-current1', password: 'Synthetic-new2', confirmation: 'Synthetic-new2',
        });
        const changing = c.changeOwnPassword(fixture.nativeElement.querySelector('#password-title + p + form'));
        const request = http.expectOne({ method: 'PUT', url: api + '/auth/credentials/password' });
        expect(request.request.withCredentials).toBeTrue();
        expect(request.request.headers.get('Authorization')).toBe('Bearer ' + bearer);
        expect(request.request.headers.get('X-Context-Refresh-Slot')).toBe(refreshSlot ?? null);
        expect(request.request.body).toEqual({
          currentPassword: 'Synthetic-current1', newPassword: 'Synthetic-new2',
        });
        request.flush({ error: { code: 'UNAUTHORIZED', message: 'Senha atual inválida.' } },
          { status: 401, statusText: 'Unauthorized' });
        await changing;
        expect(c.passwordError()).toContain('Senha atual inválida');
        expect(auth.isAuthenticated()).toBeTrue();
        expect(c.passwordFields.getRawValue()).toEqual({ current: '', password: '', confirmation: '' });
        http.expectNone(api + '/auth/sessions/refresh');
      });
    }

    it('cancelling native discard retains the entire partial draft and step; accepting restores opener focus', async () => {
      const fixture = await load();
      const root = fixture.nativeElement as HTMLElement;
      const add = root.querySelector<HTMLButtonElement>('.list-head button')!;
      add.focus();
      add.click();
      const c = fixture.componentInstance;
      c.patchDraft({ mode: 'partial', firstName: 'Pessoa preservada', city: 'Local preservado' });
      c.step.set(3);
      fixture.detectChanges();
      const dialog = root.querySelector<HTMLDialogElement>('dialog')!;
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      expect(c.open()).toBeTrue();
      expect(c.step()).toBe(3);
      expect(c.draft.firstName).toBe('Pessoa preservada');
      expect(c.draft.city).toBe('Local preservado');
      const discard = root.querySelector<HTMLDialogElement>('dialog[data-variant="confirmation"][open]')!;
      expect(document.activeElement?.textContent).toContain('Continuar editando');
      discard.dispatchEvent(new Event('cancel', { cancelable: true }));
      expect(discard.open).toBeFalse();
      expect(c.step()).toBe(3);
      c.close();
      discard.querySelector<HTMLButtonElement>('button.danger')!.click();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(c.open()).toBeFalse();
      expect(document.activeElement).toBe(add);
      http.expectNone({ method: 'POST', url: api + '/people/registrations' });
    });
  });
});
