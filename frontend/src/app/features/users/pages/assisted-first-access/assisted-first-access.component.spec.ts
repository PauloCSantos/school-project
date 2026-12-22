import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { authInterceptor } from '../../../../core/interceptors/auth.interceptor';
import { AuthService } from '../../../../core/services/auth.service';
import { clearBrowserSessionFixture, synchronousSessionLocks } from '../../../../core/services/session-lock.testing';
import { API_BASE_URL } from '../../../../core/tokens/api-base-url.token';
import { AssistedFirstAccessComponent } from './assisted-first-access.component';

describe('Assisted first access', () => {
  const base = window.location.origin;
  const attempts = base + '/api/v1/auth/assisted-first-access/attempts';
  const reference = '12345678-1234-4321-8123-123456789012';
  const membershipId = 'bb000000-0000-4000-8000-000000000001';
  const confirmation = attempts + '/' + reference + '/confirmation';
  const proof = 'private-attempt-proof';
  const temporaryPassword = 'temporary-password';
  const submitted = {
    role: 'student', email: 'holder@example.test', profile: { paymentYear: 400 },
    person: {
      name: { firstName: 'Ana', lastName: 'Silva' }, birthday: '2010-02-03',
      address: { street: 'Rua Escola', avenue: 'Centro', city: 'São Paulo', zip: '01001000', number: 12, state: 'SP' },
    },
  };
  const context = { organizationId: 'synthetic-school', role: 'teacher' } as const;
  let fixture: ComponentFixture<AssistedFirstAccessComponent>;
  let component: AssistedFirstAccessComponent;
  let http: HttpTestingController;
  let auth: AuthService;

  beforeEach(() => {
    clearBrowserSessionFixture(base);
    TestBed.configureTestingModule({ providers: [
      provideRouter([]), provideHttpClient(withXhr(), withInterceptors([authInterceptor])), provideHttpClientTesting(),
      { provide: API_BASE_URL, useValue: base }, synchronousSessionLocks,
    ] });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    auth.setSession({ accessToken: 'context-token', expiresIn: 900, context });
    fixture = TestBed.createComponent(AssistedFirstAccessComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    http.verify();
    clearBrowserSessionFixture(base);
  });

  async function openAttempt() {
    const start = component.start();
    const request = http.expectOne({ method: 'POST', url: attempts });
    expect(request.request.headers.has('Authorization')).toBeFalse();
    expect(request.request.credentials).toBe('omit');
    expect(request.request.redirect).toBe('error');
    expect(request.request.body).toBeNull();
    request.flush({ data: {
      attemptId: reference, attemptProof: proof, expiresAt: new Date(Date.now() + 60_000).toISOString(),
    } }, { status: 201, statusText: 'Created' });
    await start;
    fixture.detectChanges();
  }

  async function openReviewed(accountAction: 'define-password' | 'reuse-account') {
    await openAttempt();
    component.temporaryPassword.setValue(temporaryPassword);
    if (accountAction === 'reuse-account') {
      const authentication = component.review();
      http.expectOne(attempts + '/' + reference + '/review').flush({
        data: { action: 'authenticate-account' },
      });
      await authentication;
      component.accountPassword.setValue('existing-account-password');
    }
    const reviewing = component.review();
    http.expectOne(attempts + '/' + reference + '/review').flush({
      data: { submitted, accountAction, reviewProof: 'review-proof' },
    });
    await reviewing;
    fixture.detectChanges();
  }

  it('renders the public reference and exposes reviewed data only after the required account authentication', async () => {
    await openAttempt();
    expect(fixture.nativeElement.textContent).toContain(reference);
    expect(fixture.nativeElement.textContent).not.toContain(proof);
    expect(fixture.nativeElement.textContent).not.toContain(submitted.email);
    component.temporaryPassword.setValue(temporaryPassword);
    const first = component.review();
    const review = http.expectOne({ method: 'POST', url: attempts + '/' + reference + '/review' });
    expect(review.request.headers.get('X-Assisted-First-Access-Proof')).toBe(proof);
    expect(review.request.headers.has('Authorization')).toBeFalse();
    expect(review.request.credentials).toBe('omit');
    expect(review.request.body).toEqual({ temporaryPassword });
    review.flush({ data: { action: 'authenticate-account' } });
    await first;
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Senha da própria conta');
    expect(fixture.nativeElement.textContent).not.toContain(submitted.email);

    component.accountPassword.setValue('current-account-password');
    const next = component.review();
    const second = http.expectOne(attempts + '/' + reference + '/review');
    expect(second.request.body).toEqual({ temporaryPassword, accountPassword: 'current-account-password' });
    second.flush({ data: { submitted, accountAction: 'reuse-account', reviewProof: 'review-proof' } });
    await next;
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(submitted.email);
    expect(fixture.nativeElement.textContent).not.toContain('review-proof');
    expect(component.accountPassword.value).toBe('');
    expect(component.temporaryPassword.value).toBe('');
    expect(auth.context()).toEqual(context);
    expect(auth.getToken()).toBe('context-token');
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
  });

  it('keeps a refused attempt free of projections and discards its proof on context loss', async () => {
    await openAttempt();
    component.temporaryPassword.setValue(temporaryPassword);
    const rejected = component.review();
    http.expectOne(attempts + '/' + reference + '/review').flush(
      { error: { code: 'NOT_FOUND', message: 'Indisponível.' } },
      { status: 404, statusText: 'Not Found' },
    );
    await rejected;
    expect(component.reviewed()).toBeNull();

    const outstanding = component.review();
    const pending = http.expectOne(attempts + '/' + reference + '/review');
    auth.clearToken();
    await outstanding;
    expect(pending.cancelled).toBeTrue();
    expect(component.phase()).toBe('entry');
    expect(component.reference()).toBeNull();
    expect(component.temporaryPassword.value).toBe('');
  });
  it('ends the attempt on an explicit refusal of authority during review', async () => {
    await openAttempt();
    component.temporaryPassword.setValue(temporaryPassword);
    const rejected = component.review();
    http.expectOne(attempts + '/' + reference + '/review').flush(
      { error: { code: 'FORBIDDEN', message: 'Indisponível.' } }, { status: 403, statusText: 'Forbidden' },
    );
    await rejected;
    expect(component.phase()).toBe('entry');
    expect(component.reference()).toBeNull();
    expect(component.reviewed()).toBeNull();
    expect(component.temporaryPassword.value).toBe('');
    await component.review();
    await component.recover();
    http.expectNone(attempts + '/' + reference + '/review');
    http.expectNone(confirmation);
  });

  for (const accountAction of ['define-password', 'reuse-account'] as const) {
    it(`recovers the exact original confirmation without changing session (${accountAction})`, async () => {
      await openReviewed(accountAction);
      const isNew = accountAction === 'define-password';
      expect(fixture.nativeElement.textContent.includes('Senha para sua conta')).toBe(isNew);
      if (isNew) component.newPassword.setValue('original-choice');
      const expected = {
        confirmed: true, reviewProof: 'review-proof', ...(isNew ? { newAccountPassword: 'original-choice' } : {}),
      };
      const sent = component.confirm();
      const request = http.expectOne({ method: 'POST', url: confirmation });
      const key = request.request.headers.get('Idempotency-Key');
      expect(key).toBeTruthy();
      expect(request.request.headers.get('X-Assisted-First-Access-Proof')).toBe(proof);
      expect(request.request.headers.has('Idempotency-Mode')).toBeFalse();
      expect(request.request.headers.has('Authorization')).toBeFalse();
      expect(request.request.credentials).toBe('omit');
      expect(request.request.body).toEqual(expected);
      request.error(new ProgressEvent('error'));
      await sent;
      expect(component.phase()).toBe('recovery');
      expect(component.newPassword.value).toBe('');

      component.newPassword.setValue('irrelevant-new-value');
      const firstLookup = component.recover();
      const missing = http.expectOne({ method: 'POST', url: confirmation });
      expect(missing.request.headers.get('Idempotency-Mode')).toBe('replay-only');
      expect(missing.request.headers.get('Idempotency-Key')).toBe(key);
      expect(missing.request.headers.get('X-Assisted-First-Access-Proof')).toBe(proof);
      expect(missing.request.body).toEqual(expected);
      missing.flush({ error: { code: 'NOT_FOUND', message: 'Indisponível.' } }, { status: 404, statusText: 'Not Found' });
      await firstLookup;
      expect(component.phase()).toBe('recovery');

      const lookup = component.recover();
      const receipt = http.expectOne({ method: 'POST', url: confirmation });
      expect(receipt.request.headers.get('Idempotency-Mode')).toBe('replay-only');
      expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
      expect(receipt.request.headers.get('X-Assisted-First-Access-Proof')).toBe(proof);
      expect(receipt.request.body).toEqual(expected);
      receipt.flush({ data: { eligible: true, membershipId } });
      await lookup;
      fixture.detectChanges();
      expect(component.phase()).toBe('success');
      expect(component.reference()).toBeNull();
      expect(component.reviewed()).toBeNull();
      expect(component.newPassword.value).toBe('');
      expect(auth.context()).toEqual(context);
      expect(auth.getToken()).toBe('context-token');
      http.expectNone(base + '/api/v1/auth/sessions/refresh');
    });
  }

  it('cancels an in-flight confirmation when a distinct session becomes active', async () => {
    await openReviewed('define-password');
    component.newPassword.setValue('holder-password');
    const confirming = component.confirm();
    const pending = http.expectOne({ method: 'POST', url: confirmation });
    const destination = { organizationId: 'another-school', role: 'student' } as const;

    auth.setSession({ accessToken: 'destination-token', expiresIn: 900, context: destination });
    await confirming;
    fixture.detectChanges();

    expect(pending.cancelled).toBeTrue();
    expect(auth.context()).toEqual(destination);
    expect(auth.getToken()).toBe('destination-token');
    expect(component.phase()).toBe('entry');
    expect(component.reference()).toBeNull();
    expect(component.reviewed()).toBeNull();
    expect(component.newPassword.value).toBe('');
    expect(fixture.nativeElement.textContent).not.toContain(submitted.email);
    await component.recover();
    http.expectNone(confirmation);
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
  });

  it('returns to authorized review after a confirmed refusal and removes a superseded request on logout', async () => {
    await openReviewed('reuse-account');
    const rejected = component.confirm();
    http.expectOne(confirmation).flush({ error: { code: 'NOT_FOUND', message: 'Indisponível.' } },
      { status: 404, statusText: 'Not Found' });
    await rejected;
    expect(component.phase()).toBe('attempt');
    expect(component.reviewed()).toBeNull();
    await component.recover();
    http.expectNone(confirmation);
    component.endAttempt();

    await openReviewed('define-password');
    component.newPassword.setValue('holder-password');
    const confirming = component.confirm();
    http.expectOne(confirmation).error(new ProgressEvent('error'));
    await confirming;
    const reading = component.recover();
    const pending = http.expectOne(confirmation);
    auth.clearToken();
    await reading;
    expect(pending.cancelled).toBeTrue();
    expect(component.phase()).toBe('entry');
    expect(component.newPassword.value).toBe('');
    expect(component.reference()).toBeNull();
    await component.recover();
    http.expectNone(confirmation);
  });
});
