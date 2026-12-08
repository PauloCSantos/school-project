import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { LoginComponent } from './login.component';
import { AuthService } from '../../../core/services/auth.service';
import { clearBrowserSessionFixture, synchronousSessionLocks } from '../../../core/services/session-lock.testing';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import { baseUrlInterceptor } from '../../../core/interceptors/base-url.interceptor';
import { apiErrorInterceptor } from '../../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../../core/interceptors/auth.interceptor';
import { routes } from '../../../app.routes';

const base = 'http://localhost:3003';
const orgA = '00112233-4455-4677-8899-aabbccddeeff';
const orgB = 'aabbccdd-eeff-4011-8233-445566778899';
const requestId = 'b431ed2b-c952-4564-a908-e63948fb9020';
const session = {
  accessToken: 'session-a',
  expiresIn: 900,
  context: { organizationId: orgA, role: 'master' as const },
};
describe('FEAT-002 real login transport / D-031', () => {
  let component: LoginComponent, http: HttpTestingController, auth: AuthService;
  beforeEach(() => {
    clearBrowserSessionFixture(base);
    TestBed.configureTestingModule({
      imports: [LoginComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(
          withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor]),
        ),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
        synchronousSessionLocks,
      ],
    });
    component = TestBed.createComponent(LoginComponent).componentInstance;
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    spyOn(TestBed.inject(Router), 'navigate').and.returnValue(Promise.resolve(true));
    component.credentials.setValue({ email: 'person@example.test', password: 'Password123!' });
  });
  afterEach(() => clearBrowserSessionFixture(base));
  afterEach(() => http.verify({ ignoreCancelled: true }));
  const discoverSingle = () => {
    component.discover();
    const req = http.expectOne(base + '/api/v1/auth/context-options');
    expect(req.request.headers.has('Authorization')).toBeFalse();
    req.flush({ data: [{ organizationId: orgA, roles: ['master'] }] });
    const creation = http.expectOne(base + '/api/v1/auth/sessions');
    expect(creation.request.withCredentials).toBeTrue();
    expect(creation.request.headers.has('Authorization')).toBeFalse();
    return creation;
  };
  it('AC-FR-002-01: real public transport enters the only eligible context without refresh or bearer', () => {
    discoverSingle().flush(session, { status: 201, statusText: 'Created' });
    expect(auth.context()).toEqual(session.context);
    expect(component.credentials.controls.password.value).toBe('');
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
  });
  for (const status of [400, 401, 429])
    it(`AC-FR-002-03 / D-031: canonical ${status} discovery error is rendered`, () => {
      component.discover();
      http.expectOne(base + '/api/v1/auth/context-options').flush(
        {
          error: {
            code: 'ACCESS_DENIED',
            message: 'Mensagem segura do contrato.',
            requestId,
          },
        },
        { status, statusText: 'Rejected' },
      );
      expect(component.error()).toBe('Mensagem segura do contrato.');
      expect(auth.context()).toBeNull();
      expect(component.loading()).toBeFalse();
    });
  it('AC-FR-002-03: invalidated selection is refused without session', () => {
    discoverSingle().flush(
      { error: { code: 'FORBIDDEN', message: 'Vínculo indisponível.', requestId } },
      { status: 403, statusText: 'Forbidden' },
    );
    expect(auth.getToken()).toBeNull();
    expect(component.outcomeUnknown()).toBeFalse();
    expect(component.error()).toBe('Vínculo indisponível.');
  });
  for (const status of [0, 503])
    it(`AC-FR-002-01/03: uncertain creation ${status} requires explicit matching session verification`, () => {
      const request = discoverSingle();
      if (status === 0) request.error(new ProgressEvent('error'));
      else request.flush({}, { status: 503, statusText: 'Unavailable' });
      expect(component.outcomeUnknown()).toBeTrue();
      component.discover();
      http.expectNone(base + '/api/v1/auth/sessions');
      component.checkSession();
      const refresh = http.expectOne(base + '/api/v1/auth/sessions/refresh');
      expect(refresh.request.withCredentials).toBeTrue();
      refresh.flush(session);
      expect(auth.getToken()).toBe('session-a');
      expect(component.outcomeUnknown()).toBeFalse();
      http.expectNone(base + '/api/v1/auth/sessions');
    });
  it('AC-FR-003-01/03: context invalidation cancels old login responses', () => {
    const old = discoverSingle();
    auth.expire();
    expect(old.cancelled).toBeTrue();
    expect(auth.getToken()).toBeNull();
    expect(component.loading()).toBeFalse();
  });
  it('AC-FR-002-01: the actual login route loads the standalone page lazily', () => {
    const login = routes.find((route) => route.path === 'login')!;
    expect(login.component).toBeUndefined();
    expect(login.loadComponent).toBeDefined();
  });
  it('AC-FR-002-03: uncertain verification stays blocked until a confirmed absence permits retry', () => {
    discoverSingle().error(new ProgressEvent('error'));
    component.checkSession();
    http
      .expectOne(base + '/api/v1/auth/sessions/refresh')
      .flush({}, { status: 503, statusText: 'Unavailable' });
    expect(component.outcomeUnknown()).toBeTrue();
    component.checkSession();
    http
      .expectOne(base + '/api/v1/auth/sessions/refresh')
      .flush(
        { error: { code: 'UNAUTHORIZED', message: 'Sessão ausente', requestId } },
        { status: 401, statusText: 'Unauthorized' },
      );
    expect(component.outcomeUnknown()).toBeFalse();
    expect(auth.context()).toBeNull();
    expect(component.error()).toContain('Nenhuma sessão ativa');
  });
  it('AC-FR-002-02/03: verification never accepts a different context', () => {
    discoverSingle().error(new ProgressEvent('error'));
    component.checkSession();
    http
      .expectOne(base + '/api/v1/auth/sessions/refresh')
      .flush({ ...session, context: { organizationId: orgB, role: 'teacher' } });
    expect(auth.getToken()).toBeNull();
    http
      .expectOne(base + '/api/v1/auth/sessions/current')
      .flush(null, { status: 204, statusText: 'No Content' });
    expect(component.outcomeUnknown()).toBeFalse();
    expect(TestBed.inject(Router).navigate).not.toHaveBeenCalled();
  });
  it('AC-FR-003-01/03: an obsolete verification is cancelled without reopening its context', () => {
    discoverSingle().error(new ProgressEvent('error'));
    component.checkSession();
    const old = http.expectOne(base + '/api/v1/auth/sessions/refresh');
    auth.setSession({ ...session, accessToken: 'new-token' });
    expect(old.cancelled).toBeTrue();
    expect(auth.getToken()).toBe('new-token');
    expect(TestBed.inject(Router).navigate).not.toHaveBeenCalled();
  });
});
