import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Component } from '@angular/core';
import { provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { AuthService, SessionResponse } from './auth.service';
import { ContextTransitionService } from './context-transition.service';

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
const expiry = () => new Date(Date.now() + 90_000).toISOString();
const preparation = () => ({
  operationId: 'synthetic-operation',
  state: 'prepared',
  destination,
  expiresAt: expiry(),
  authExpiresAt: expiry(),
  proof,
});
const committed = () => ({
  operationId: 'synthetic-operation',
  state: 'committed',
  destination,
  expiresAt: expiry(),
  committedAt: new Date().toISOString(),
  session: { accessToken: 'destination', expiresIn: 80, context: destination, authExpiresAt: expiry() },
});
const header = 'X-Context-Transition-Proof';
@Component({ template: '' })
class LoginDestination {}

describe('FEAT-010/F02 contextual session HTTP integration', () => {
  let http: HttpTestingController;
  let auth: AuthService;
  let transition: ContextTransitionService;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(withInterceptors([authInterceptor])),
      provideHttpClientTesting(),
      provideRouter([{ path: 'login', component: LoginDestination }]),
      { provide: API_BASE_URL, useValue: base },
    ] });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    transition = TestBed.inject(ContextTransitionService);
    auth.setSession(session);
  });
  afterEach(() => http.verify());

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
    expect(request.request.withCredentials).toBeTrue();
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
    receipt().flush(committed());
    expect(auth.getToken()).toBe('destination');
    const data = firstValueFrom(TestBed.inject(HttpClient).get(academicUrl));
    const academic = http.expectOne(academicUrl);
    expect(academic.request.headers.get('Authorization')).toBe('Bearer destination');
    expect(academic.request.headers.has(header)).toBeFalse();
    academic.flush({ data: [] });
    await data;
  });

  it('AC-R12-003-04: logout during unknown revokes the committed bearer without exposing context', async () => {
    await openSelector();
    confirm().error(new ProgressEvent('error'));
    const logout = firstValueFrom(transition.logout());
    expect(auth.context()).toBeNull();
    expect(transition.phase()).toBe('idle');
    const path = api + '/sessions/current';
    const stale = http.expectOne({ method: 'DELETE', url: path });
    expect(stale.request.headers.get('Authorization')).toBe('Bearer source');
    expect(stale.request.withCredentials).toBeTrue();
    expect(stale.request.headers.has(header)).toBeFalse();
    stale.flush({ error: { code: 'UNAUTHORIZED' } }, { status: 401, statusText: 'Unauthorized' });
    receipt().flush(committed());
    const revoke = http.expectOne({ method: 'DELETE', url: path });
    expect(revoke.request.headers.get('Authorization')).toBe('Bearer destination');
    expect(revoke.request.headers.has(header)).toBeFalse();
    revoke.flush(null, { status: 204, statusText: 'No Content' });
    expect(await logout).toBeTrue();
    expect(auth.getToken()).toBeNull();
    expect(await firstValueFrom(auth.ensureSession())).toBeFalse();
    http.expectNone(api + '/sessions/refresh');
  });

  it('AC-R12-003-04: refused proof clears the suspended session and prevents any automatic refresh', async () => {
    await openSelector();
    confirm().error(new ProgressEvent('error'));
    transition.recover();
    receipt().flush({ error: { code: 'UNAUTHORIZED' } }, { status: 401, statusText: 'Unauthorized' });
    expect(transition.phase()).toBe('idle');
    expect(auth.transitioning()).toBeFalse();
    expect(await firstValueFrom(auth.ensureSession())).toBeFalse();
    http.expectNone(api + '/sessions/refresh');
  });
});
