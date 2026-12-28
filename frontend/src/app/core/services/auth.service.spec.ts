import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { HttpClient, provideHttpClient, withXhr } from '@angular/common/http';
import { EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthService, SESSION_LOCKS, SessionResponse } from './auth.service';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { clearBrowserSessionFixture } from './session-lock.testing';
const base = 'http://localhost:3003';
const storageKey = 'schoolproject.session:' + new URL(base).href;
const testLocks = { run: (_name: string, _signal: AbortSignal, operation: () => Promise<void>) => operation() };

const session: SessionResponse = {
  accessToken: 'access-a',
  expiresIn: 900,
  context: { organizationId: 'organization-a', role: 'master' },
};
describe('FEAT-002 AuthService', () => {
  let auth: AuthService, http: HttpTestingController;
  beforeEach(() => {
    clearBrowserSessionFixture(base);
    localStorage.setItem('auth.token', 'old-token');
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
        { provide: SESSION_LOCKS, useValue: testLocks },
      ],
    });
    auth = TestBed.inject(AuthService);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { http.verify(); clearBrowserSessionFixture(base); });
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
  describe('Seleção após perda do vínculo de origem', () => {
    const slot = 'b4fe5769-3526-42a6-8d43-04d06c8eeecb';
    const otherSlot = 'f91cb2c9-17c6-419c-8711-01af03620201';
    const authExpiresAt = '2099-01-01T00:00:00Z';
    const endpoint = base + '/api/v1/auth';

    it('migra a credencial legada sem ativar um contexto e permite sair pelo slot', () => {
      auth.ensureSession().subscribe(restored => expect(restored).toBeFalse());
      const migration = http.expectOne(endpoint + '/sessions/refresh');
      expect(migration.request.body).toEqual({ sessionMode: 'slot' });
      migration.flush({ originStatus: 'ineligible', refreshSlot: slot, authExpiresAt });
      expect(auth.contextRestoration()?.kind).toBe('selection');
      expect(auth.transitioning()).toBeTrue();
      expect(auth.getToken()).toBeNull();
      expect(auth.context()).toBeNull();

      auth.logout().subscribe(revoked => expect(revoked).toBeTrue());
      const logout = http.expectOne(endpoint + '/sessions/current');
      expect(logout.request.headers.get('X-Context-Refresh-Slot')).toBe(slot);
      expect(logout.request.headers.get('Authorization')).toBeNull();
      logout.flush(null, { status: 204, statusText: 'No Content' });
      expect(auth.contextRestoration()).toBeNull();
    });

    it('busca opções vazias pelo mesmo slot quando a renovação recusa apenas a origem', () => {
      auth.setSession({ ...session, refreshSlot: slot, authExpiresAt });
      auth.refresh(false).subscribe({ error: () => {} });
      const renewal = http.expectOne(endpoint + '/sessions/refresh');
      expect(renewal.request.headers.get('X-Context-Refresh-Slot')).toBe(slot);
      renewal.flush({}, { status: 401, statusText: 'Unauthorized' });
      const options = http.expectOne(endpoint + '/context-options');
      expect(options.request.headers.get('X-Context-Refresh-Slot')).toBe(slot);
      expect(options.request.headers.get('Authorization')).toBeNull();
      expect(options.request.withCredentials).toBeTrue();
      options.flush({ originStatus: 'ineligible', data: [] });
      expect(auth.contextRestoration()).toEqual({
        kind: 'selection',
        expiresAt: Date.parse(authExpiresAt),
        options: { originStatus: 'ineligible', data: [] },
      });
      expect(auth.context()).toBeNull();
    });

    it('mantém o slot suspenso durante indisponibilidade e só renova por tentativa explícita', () => {
      auth.setSession({ ...session, refreshSlot: slot, authExpiresAt });
      auth.refresh(false).subscribe({ error: () => {} });
      http.expectOne(endpoint + '/sessions/refresh').flush({}, { status: 503, statusText: 'Unavailable' });
      expect(auth.contextRestoration()).toEqual({ kind: 'retry' });
      expect(auth.getToken()).toBeNull();
      http.expectNone(endpoint + '/sessions/refresh');
      auth.retryContextRestoration().subscribe(restored => expect(restored).toBeTrue());
      const retry = http.expectOne(endpoint + '/sessions/refresh');
      expect(retry.request.headers.get('X-Context-Refresh-Slot')).toBe(slot);
      retry.flush({ ...session, refreshSlot: otherSlot, authExpiresAt });
      expect(auth.contextRestoration()).toBeNull();
      expect(auth.context()).toEqual(session.context);
    });

    it('exige nova entrada se o mesmo slot não autentica a consulta de opções', () => {
      auth.setSession({ ...session, refreshSlot: slot, authExpiresAt });
      auth.refresh().subscribe({ error: () => {} });
      const invalid = { status: 401, statusText: 'Unauthorized' };
      http.expectOne(endpoint + '/sessions/refresh').flush({}, invalid);
      http.expectOne(endpoint + '/context-options').flush({}, invalid);
      expect(auth.contextRestoration()).toBeNull();
      expect(auth.context()).toBeNull();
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
    clearBrowserSessionFixture(base);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
        { provide: SESSION_LOCKS, useValue: testLocks },
      ],
    });
    auth = TestBed.inject(AuthService);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { http.verify(); clearBrowserSessionFixture(base); });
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

describe('FEAT-018 session selection', () => {
  const firstSlot = '17cfc17e-30ac-4abe-b665-ccb7a48c0f76';
  const nextSlot = '27cfc17e-30ac-4abe-b665-ccb7a48c0f76';
  const family = '37cfc17e-30ac-4abe-b665-ccb7a48c0f76';
  const end = 'http://localhost:3003/api/v1/auth';
  const newSession = { ...session, authExpiresAt: '2099-01-01T00:00:00.000Z' };
  let active = false;

  function setup(locks: typeof testLocks | null = testLocks) {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
        { provide: SESSION_LOCKS, useValue: locks ?? undefined },
      ],
    });
    return { auth: TestBed.inject(AuthService), http: TestBed.inject(HttpTestingController) };
  }

  beforeEach(() => localStorage.setItem(storageKey, JSON.stringify({ revision: 1, family, refreshSlot: firstSlot })));
  afterEach(() => clearBrowserSessionFixture(base));

  it('adopts a rotated slot inside the lock and uses the selector on the next request', async () => {
    const { auth, http } = setup({ run: async (_name, _signal, operation) => {
      active = true;
      try { await operation(); } finally { active = false; }
    } });
    auth.setSession({ ...newSession, refreshSlot: firstSlot });
    auth.refresh().subscribe(() => {
      expect(active).toBeTrue();
      expect(auth.getToken()).toBe('rotated');
      expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')).toEqual({
        revision: 2, family, refreshSlot: nextSlot,
      });
    });
    const refreshing = http.expectOne(end + '/sessions/refresh');
    expect(refreshing.request.headers.get('X-Context-Refresh-Slot')).toBe(firstSlot);
    refreshing.flush({ ...newSession, refreshSlot: nextSlot, accessToken: 'rotated' });
    await Promise.resolve();
    expect(active).toBeFalse();
    auth.logout().subscribe();
    const logout = http.expectOne(end + '/sessions/current');
    expect(logout.request.headers.get('X-Context-Refresh-Slot')).toBe(nextSlot);
    logout.flush(null);
    http.verify();
  });

  it('keeps a queued login in another client behind deferred HTTP and refresh adoption', async () => {
    let tail = Promise.resolve();
    const { auth, http } = setup({ run: (_name, signal, operation) => {
      const next = tail.then(() => signal.aborted ? undefined : operation());
      tail = next.catch(() => undefined);
      return next;
    } });
    const other = runInInjectionContext(TestBed.inject(EnvironmentInjector), () => new AuthService());
    const client = TestBed.inject(HttpClient);
    auth.setSession({ ...newSession, refreshSlot: firstSlot });
    let adopted = false;
    auth.refresh().subscribe(() => { adopted = true; });
    other.coordinateLogin(() => client.post<SessionResponse>(end + '/sessions', {})).subscribe((login) => other.setSession(login));
    http.expectNone(end + '/sessions/refresh');
    http.expectNone(end + '/sessions');

    await Promise.resolve();
    const pending = http.expectOne(end + '/sessions/refresh');
    http.expectNone(end + '/sessions');
    pending.flush({ ...newSession, refreshSlot: nextSlot, accessToken: 'rotated' });
    expect(adopted).toBeTrue();
    expect(auth.getToken()).toBe('rotated');
    expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}').revision).toBe(2);

    await new Promise<void>((done) => setTimeout(done));
    const login = http.expectOne(end + '/sessions');
    login.flush({ ...session, accessToken: 'second-client' });
    expect(other.getToken()).toBe('second-client');
    expect(auth.getToken()).toBeNull();
    const current = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    expect(current.revision).toBe(3);
    expect(current.family).not.toBe(family);
    expect(current.refreshSlot).toBeUndefined();
    http.verify();
  });

  it('discards a response after a competing revision without sending a fallback refresh', () => {
    const { auth, http } = setup();
    auth.setSession({ ...newSession, refreshSlot: firstSlot });
    let adopted = false;
    auth.refresh(false).subscribe({ next: () => { adopted = true; }, error: () => {} });
    const renewing = http.expectOne(end + '/sessions/refresh');
    const competing = { revision: 8, family: crypto.randomUUID() };
    localStorage.setItem(storageKey, JSON.stringify(competing));
    renewing.flush({ ...newSession, refreshSlot: nextSlot, accessToken: 'obsolete' });
    expect(adopted).toBeFalse();
    expect(auth.getToken()).toBeNull();
    expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')).toEqual(competing);
    http.expectNone(end + '/sessions/refresh');
    http.verify();
  });

  it('does not send an automatic refresh if cross-tab coordination is unavailable', () => {
    const { auth, http } = setup(null);
    let restored = true;
    auth.ensureSession().subscribe((value) => { restored = value; });
    expect(restored).toBeFalse();
    expect(auth.context()).toBeNull();
    expect(auth.message()).toContain('Entre novamente');
    http.expectNone(end + '/sessions/refresh');
    http.verify();
  });

  it('uses the selected cookie on own-password writes without retrying a wrong password', () => {
    const { auth, http } = setup();
    auth.setSession({ ...newSession, refreshSlot: firstSlot });
    auth.changeOwnPassword('incorrect', 'new-password').subscribe({ error: () => {} });
    const password = http.expectOne(end + '/credentials/password');
    expect(password.request.headers.get('X-Context-Refresh-Slot')).toBe(firstSlot);
    expect(password.request.headers.get('Authorization')).toBe('Bearer access-a');
    expect(password.request.withCredentials).toBeTrue();
    password.flush({ error: { code: 'UNAUTHORIZED', message: 'Senha atual inválida.' } }, { status: 401, statusText: 'Unauthorized' });
    expect(auth.getToken()).toBe('access-a');
    http.expectNone(end + '/sessions/refresh');
    http.verify();
  });
});
