import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthService, SessionResponse } from './auth.service';
import { API_BASE_URL } from '../tokens/api-base-url.token';
const base = 'http://localhost:3003';
const session: SessionResponse = {
  accessToken: 'access-a',
  expiresIn: 900,
  context: { organizationId: 'organization-a', role: 'master' },
};
describe('FEAT-002 AuthService', () => {
  let auth: AuthService, http: HttpTestingController;
  beforeEach(() => {
    localStorage.setItem('auth.token', 'old-token');
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
      ],
    });
    auth = TestBed.inject(AuthService);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  describe('PRD', () => {
    it('D-031 / NFR-004: access remains in memory and removes the legacy token', () => {
      auth.setSession(session);
      expect(auth.getToken()).toBe('access-a');
      expect(localStorage.getItem('auth.token')).toBeNull();
      expect(sessionStorage.getItem('auth.token')).toBeNull();
    });
    it('AC-FR-003-01: concurrent refresh uses one request', () => {
      let completed = 0;
      auth.refresh().subscribe(() => completed++);
      auth.refresh().subscribe(() => completed++);
      const req = http.expectOne(base + '/api/v1/auth/sessions/refresh');
      expect(req.request.withCredentials).toBeTrue();
      req.flush(session);
      expect(completed).toBe(2);
      expect(auth.getToken()).toBe('access-a');
    });
    it('AC-FR-003-02: logout clears local state immediately and revokes remotely', () => {
      auth.setSession(session);
      let result = false;
      auth.logout().subscribe((ok) => (result = ok));
      expect(auth.getToken()).toBeNull();
      expect(auth.context()).toBeNull();
      const req = http.expectOne(base + '/api/v1/auth/sessions/current');
      expect(req.request.headers.get('Authorization')).toBe('Bearer access-a');
      req.flush(null, { status: 204, statusText: 'No Content' });
      expect(result).toBeTrue();
    });
  });
  describe('EDGE CASES', () => {
    it('AC-FR-003-02: failed server logout reports missing confirmation', () => {
      auth.setSession(session);
      let ok = true;
      auth.logout().subscribe((value) => (ok = value));
      http.expectOne(base + '/api/v1/auth/sessions/current').error(new ProgressEvent('error'));
      expect(ok).toBeFalse();
      expect(auth.getToken()).toBeNull();
      expect(auth.message()).toContain('Não foi possível confirmar');
    });
    it('AC-FR-003-02: invalid refresh requires new entry', () => {
      auth.refresh().subscribe({ error: () => {} });
      http
        .expectOne(base + '/api/v1/auth/sessions/refresh')
        .flush({}, { status: 401, statusText: 'Unauthorized' });
      expect(auth.isAuthenticated()).toBeFalse();
      expect(auth.message()).toContain('Entre novamente');
    });
  });
  describe('REGRESSION', () => {
    it('anonymous session restoration does not redirect away from a public route', () => {
      const navigate = spyOn(TestBed.inject(Router), 'navigate').and.returnValue(
        Promise.resolve(true),
      );
      let restored = true;
      auth.ensureSession().subscribe((value) => (restored = value));
      http
        .expectOne(base + '/api/v1/auth/sessions/refresh')
        .flush({}, { status: 401, statusText: 'Unauthorized' });
      expect(restored).toBeFalse();
      expect(auth.isAuthenticated()).toBeFalse();
      expect(navigate).not.toHaveBeenCalled();
    });

    it('AC-FR-003-01/03: late refresh cannot replace a new context', () => {
      auth.refresh().subscribe({ error: () => {} });
      const old = http.expectOne(base + '/api/v1/auth/sessions/refresh');
      auth.setSession({
        ...session,
        accessToken: 'access-b',
        context: { organizationId: 'organization-b', role: 'teacher' },
      });
      expect(old.cancelled).toBeTrue();
      expect(auth.getToken()).toBe('access-b');
      expect(auth.context()?.organizationId).toBe('organization-b');
    });
  });
});

describe('REGRESSION — FEAT-002 context lifecycle / D-031', () => {
  let auth: AuthService, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
      ],
    });
    auth = TestBed.inject(AuthService);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('AC-FR-003-01/03: observers see cleared access and context', () => {
    auth.setSession(session);
    let token: string | null = 'stale';
    let context: SessionResponse['context'] | null = session.context;
    auth.contextChanged.subscribe(() => {
      token = auth.getToken();
      context = auth.context();
    });
    auth.clearToken();
    expect(token).toBeNull();
    expect(context).toBeNull();
  });
  it('AC-FR-003-01/03: a new context never reuses a previous refresh flight', () => {
    auth.refresh().subscribe({ error: () => {} });
    const old = http.expectOne(base + '/api/v1/auth/sessions/refresh');
    auth.setSession({ ...session, accessToken: 'access-b' });
    auth.refresh().subscribe();
    const current = http.expectOne(base + '/api/v1/auth/sessions/refresh');
    expect(old.cancelled).toBeTrue();
    current.flush({ ...session, accessToken: 'fresh-b' });
    expect(auth.getToken()).toBe('fresh-b');
  });
  it('AC-R12-003-02: suspends data while waiting for a refresh already sent', () => {
    auth.setSession(session);
    auth.refresh().subscribe();
    const refreshing = http.expectOne(base + '/api/v1/auth/sessions/refresh');
    let ready = false;
    auth.beginContextTransition().subscribe((started) => (ready = started));
    expect(auth.getToken()).toBeNull();
    expect(auth.context()).toBeNull();
    expect(ready).toBeFalse();
    auth.ensureSession().subscribe((restored) => expect(restored).toBeFalse());
    expect(refreshing.cancelled).toBeFalse();
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
    refreshing.flush({ ...session, accessToken: 'refreshed-source' });
    expect(ready).toBeTrue();
    expect(auth.contextTransitionSource()?.token).toBe('refreshed-source');
    expect(auth.getToken()).toBeNull();
    expect(auth.context()).toBeNull();
  });
  it('D-031: HttpBackend refresh errors preserve the canonical message and requestId', () => {
    let error: { message?: string; envelope?: { body: { requestId?: string } } } = {};
    auth.refresh(false).subscribe({ error: (value) => (error = value) });
    http.expectOne(base + '/api/v1/auth/sessions/refresh').flush(
      {
        error: {
          code: 'RATE_LIMITED',
          message: 'Aguarde antes de tentar novamente.',
          requestId: 'synthetic-request',
        },
      },
      { status: 429, statusText: 'Too Many Requests' },
    );
    expect(error.message).toBe('Aguarde antes de tentar novamente.');
    expect(error.envelope?.body.requestId).toBe('synthetic-request');
  });
  it('AC-FR-003-01/03: an old logout failure cannot contaminate a new session', () => {
    auth.setSession(session);
    auth.logout().subscribe();
    const logout = http.expectOne(base + '/api/v1/auth/sessions/current');
    auth.setSession({ ...session, accessToken: 'access-b' });
    expect(logout.cancelled).toBeTrue();
    expect(auth.message()).toBeNull();
    expect(auth.getToken()).toBe('access-b');
  });
});
