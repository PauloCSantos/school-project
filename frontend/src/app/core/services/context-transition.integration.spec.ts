import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Component, EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { AuthService, SessionResponse } from './auth.service';
import { ContextTransitionService } from './context-transition.service';
import { clearBrowserSessionFixture, synchronousSessionLocks } from './session-lock.testing';

const base = 'http://localhost:3003';
const api = base + '/api/v1/auth';
const transitions = api + '/context-transitions';
const operation = transitions + '/synthetic-operation';
const source: SessionResponse['context'] = { organizationId: 'school-a', role: 'master' };
const destination: SessionResponse['context'] = { organizationId: 'school-b', role: 'teacher' };
const session: SessionResponse = { accessToken: 'source', expiresIn: 900, context: source };
const options = { data: [
  { organizationId: source.organizationId, roles: [source.role, 'worker'] },
  { organizationId: destination.organizationId, roles: [destination.role] },
] };
const proof = 'synthetic-proof';
const slot = '17cfc17e-30ac-4abe-b665-ccb7a48c0f76';
const storageKey = 'schoolproject.session:' + new URL(base).href;
const expiry = () => new Date(Date.now() + 90_000).toISOString();
const preparation = () => ({
  operationId: 'synthetic-operation',
  state: 'prepared',
  destination,
  expiresAt: expiry(),
  authExpiresAt: expiry(),
  proof,
});
const committedReceipt = () => ({
  operationId: 'synthetic-operation',
  state: 'committed',
  destination,
  expiresAt: expiry(),
  committedAt: new Date().toISOString(),
});
const committed = () => ({
  ...committedReceipt(),
  refreshSlot: slot,
  session: { accessToken: 'destination', expiresIn: 80, context: destination, authExpiresAt: expiry() },
});
const header = 'X-Context-Transition-Proof';
@Component({ template: '' })
class LoginDestination {}

describe('FEAT-018/F02 contextual session HTTP integration', () => {
  let http: HttpTestingController;
  let auth: AuthService;
  let transition: ContextTransitionService;
  beforeEach(() => {
    clearBrowserSessionFixture(base);
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(withInterceptors([authInterceptor])),
      provideHttpClientTesting(),
      provideRouter([{ path: 'login', component: LoginDestination }]),
      { provide: API_BASE_URL, useValue: base },
      synchronousSessionLocks,
    ] });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    transition = TestBed.inject(ContextTransitionService);
    auth.setSession(session);
  });
  afterEach(() => { http.verify(); clearBrowserSessionFixture(base); });

  async function openSelector(token = 'source') {
    expect(await firstValueFrom(transition.enter())).toBeTrue();
    transition.loadOptions();
    const request = http.expectOne({ method: 'GET', url: api + '/context-options' });
    expect(request.request.headers.get('Authorization')).toBe('Bearer ' + token);
    expect(request.request.headers.has(header)).toBeFalse();
    expect(request.request.withCredentials).toBeFalse();
    request.flush(options);
  }
  function confirm(token = 'source') {
    transition.select(destination);
    const prepare = http.expectOne({ method: 'POST', url: transitions });
    expect(prepare.request.headers.get('Authorization')).toBe('Bearer ' + token);
    expect(prepare.request.headers.get('Idempotency-Key')).toBeTruthy();
    expect(prepare.request.headers.has(header)).toBeFalse();
    expect(prepare.request.withCredentials).toBeFalse();
    expect(prepare.request.body).toEqual(destination);
    prepare.flush(preparation(), { status: 201, statusText: 'Created' });
    const request = http.expectOne({ method: 'POST', url: operation + '/confirm' });
    expect(request.request.headers.get('Authorization')).toBe('Bearer ' + token);
    expect(request.request.headers.get(header)).toBe(proof);
    expect(request.request.withCredentials).toBeTrue();
    expect(request.request.body).toBeNull();
    return request;
  }
  function receipt() {
    const request = http.expectOne({ method: 'GET', url: operation });
    expect(request.request.headers.has('Authorization')).toBeFalse();
    expect(request.request.headers.get(header)).toBe(proof);
    expect(request.request.withCredentials).toBeFalse();
    expect(request.request.credentials).toBe('omit');
    expect(request.request.headers.has('X-Context-Refresh-Slot')).toBeFalse();
    return request;
  }

  it('AC-R12-003-01/02: orders an already-sent refresh before confirmation and renews only the destination', async () => {
    const renewal = firstValueFrom(auth.refresh());
    const refresh = http.expectOne({ method: 'POST', url: api + '/sessions/refresh' });
    expect(refresh.request.withCredentials).toBeTrue();
    expect(refresh.request.body).toEqual({});
    expect(refresh.request.headers.has('Authorization')).toBeFalse();
    expect(refresh.request.headers.has(header)).toBeFalse();
    const opening = openSelector('fresh-source');
    expect(auth.getToken()).toBeNull();
    expect(auth.context()).toBeNull();
    await expectAsync(firstValueFrom(auth.refresh())).toBeRejected();
    http.expectNone(transitions);
    refresh.flush({ ...session, accessToken: 'fresh-source' });
    await renewal;
    await opening;
    confirm('fresh-source').flush(committed());
    expect(auth.context()).toEqual(destination);
    expect(auth.getToken()).toBe('destination');
  });

  it('AC-R12-003-03: network loss keeps the same proof, blocks data and requires each explicit receipt query', async () => {
    await openSelector();
    confirm().error(new ProgressEvent('error'));
    expect(transition.phase()).toBe('unknown');
    const academicUrl = base + '/api/v1/academic/catalog';
    await expectAsync(firstValueFrom(TestBed.inject(HttpClient).get(academicUrl))).toBeRejected();
    http.expectNone(academicUrl);
    http.expectNone(api + '/sessions/refresh');
    http.expectNone(operation);
    transition.recover();
    const pending = preparation();
    receipt().flush({
      operationId: pending.operationId, destination, expiresAt: pending.expiresAt, state: 'prepared',
    });
    expect(transition.phase()).toBe('unknown');
    expect(auth.context()).toBeNull();
    http.expectNone(operation + '/confirm');
    transition.recover();
    receipt().flush(committedReceipt());
    expect(transition.phase()).toBe('committed');
    expect(auth.getToken()).toBeNull();
    http.expectNone(operation + '/session');
    transition.resume();
    const resume = http.expectOne({ method: 'POST', url: operation + '/session' });
    expect(resume.request.withCredentials).toBeTrue();
    expect(resume.request.headers.get(header)).toBe(proof);
    expect(resume.request.headers.has('Authorization')).toBeFalse();
    resume.flush(committed());
    expect(auth.getToken()).toBe('destination');
    const data = firstValueFrom(TestBed.inject(HttpClient).get(academicUrl));
    const academic = http.expectOne(academicUrl);
    expect(academic.request.headers.get('Authorization')).toBe('Bearer destination');
    expect(academic.request.headers.has(header)).toBeFalse();
    academic.flush({ data: [] });
    await data;
  });

  it('AC-003: logout revokes only the destination recorded for this proof', async () => {
    await openSelector();
    confirm().error(new ProgressEvent('error'));
    const logout = firstValueFrom(transition.logout());
    expect(auth.context()).toBeNull();
    expect(transition.phase()).toBe('idle');
    const revoke = http.expectOne({ method: 'DELETE', url: operation + '/session' });
    expect(revoke.request.headers.has('Authorization')).toBeFalse();
    expect(revoke.request.headers.get(header)).toBe(proof);
    expect(revoke.request.credentials).toBe('omit');
    http.expectNone(operation);
    http.expectNone(api + '/sessions/current');
    revoke.flush(null, { status: 204, statusText: 'No Content' });
    expect(await logout).toBeTrue();
    expect(auth.getToken()).toBeNull();
    expect(await firstValueFrom(auth.ensureSession())).toBeFalse();
    http.expectNone(api + '/sessions/refresh');
  });

  it('AC-003: proof refusal stays inconclusive and requires revalidation', async () => {
    await openSelector();
    confirm().error(new ProgressEvent('error'));
    transition.recover();
    receipt().flush({ error: { code: 'UNAUTHORIZED' } }, { status: 401, statusText: 'Unauthorized' });
    expect(transition.phase()).toBe('revalidating');
    expect(auth.transitioning()).toBeTrue();
    expect(transition.origin()).toBeNull();
    expect(await firstValueFrom(auth.ensureSession())).toBeFalse();
    http.expectNone(api + '/sessions/refresh');
  });

  it('AC-003: losing preparation revalidates options without sending confirmation', async () => {
    await openSelector();
    transition.select(destination);
    http.expectOne({ method: 'POST', url: transitions }).error(new ProgressEvent('error'));
    http.expectNone(operation + '/confirm');
    expect(transition.phase()).toBe('loading');
    http.expectOne({ method: 'GET', url: api + '/context-options' }).flush(options);
    expect(transition.phase()).toBe('selecting');
    expect(transition.message()).toContain('não foi enviada');
  });

  it('AC-003: a late receipt cannot adopt or renew another browser identity', async () => {
    await openSelector();
    confirm().error(new ProgressEvent('error'));
    transition.recover();
    const reading = receipt();
    const other = { revision: 4, family: crypto.randomUUID(), refreshSlot: slot };
    localStorage.setItem(storageKey, JSON.stringify(other));
    reading.flush(committedReceipt());
    expect(auth.getToken()).toBeNull();
    expect(transition.phase()).toBe('idle');
    expect(auth.message()).toContain('inconclusiva');
    expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')).toEqual(other);
    http.expectNone(operation + '/session');
    http.expectNone(api + '/sessions/refresh');
  });

  it('AC-003: unconfirmed revocation reports uncertainty after closing local access', async () => {
    await openSelector();
    confirm().error(new ProgressEvent('error'));
    const logout = firstValueFrom(transition.logout());
    http.expectOne({ method: 'DELETE', url: operation + '/session' }).error(new ProgressEvent('error'));
    expect(await logout).toBeFalse();
    expect(auth.message()).toContain('Não foi possível confirmar');
    expect(await firstValueFrom(auth.ensureSession())).toBeFalse();
    http.expectNone(operation);
  });

  it('AC-003: a reloaded selector never restores cookies after losing its local proof', async () => {
    await openSelector();
    confirm().error(new ProgressEvent('error'));
    const restarted = runInInjectionContext(TestBed.inject(EnvironmentInjector), () => new AuthService());
    expect(await firstValueFrom(restarted.ensureSession())).toBeFalse();
    expect(restarted.message()).toContain('inconclusiva');
    http.expectNone(api + '/sessions/refresh');
    http.expectNone(operation);
  });

  it('AC-003: only explicit revalidation may adopt a newer selection in the same browser family', async () => {
    const renewed = firstValueFrom(auth.refresh(false));
    http.expectOne(api + '/sessions/refresh').flush(session);
    await renewed;
    await openSelector();
    confirm().error(new ProgressEvent('error'));
    transition.recover();
    const reading = receipt();
    const browser = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    localStorage.setItem(storageKey, JSON.stringify({
      ...browser, revision: browser.revision + 1, refreshSlot: slot,
    }));
    reading.flush(committedReceipt());
    expect(transition.phase()).toBe('another-tab');
    expect(auth.getToken()).toBeNull();
    http.expectNone(api + '/sessions/refresh');
    transition.resumeAnotherTab();
    const refresh = http.expectOne(api + '/sessions/refresh');
    expect(refresh.request.headers.get('X-Context-Refresh-Slot')).toBe(slot);
    refresh.flush({
      ...session, context: destination, refreshSlot: '27cfc17e-30ac-4abe-b665-ccb7a48c0f76',
    });
    expect(auth.context()).toEqual(destination);
  });
});
