import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AuthService, SESSION_LOCKS } from '../services/auth.service';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { authInterceptor } from './auth.interceptor';
const base = 'http://localhost:3003';
const storageKey = 'schoolproject.session:' + new URL(base).href;
const session = {
  accessToken: 'token-a',
  expiresIn: 900,
  context: { organizationId: 'org-a', role: 'master' as const },
};
describe('FEAT-002 authInterceptor', () => {
  let http: HttpClient, controller: HttpTestingController, auth: AuthService;
  beforeEach(() => {
    localStorage.removeItem(storageKey);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withXhr(), withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
        { provide: SESSION_LOCKS, useValue: { run: (_name: string, _signal: AbortSignal, operation: () => Promise<void>) => operation() } },
      ],
    });
    http = TestBed.inject(HttpClient);
    controller = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    auth.setSession(session);
  });
  afterEach(() => { controller.verify({ ignoreCancelled: true }); localStorage.removeItem(storageKey); });
  describe('PRD', () => {
    it('AC-FR-003-01/02: concurrent reads renew once and replay with the new token', () => {
      http.get(base + '/one').subscribe();
      http.get(base + '/two').subscribe();
      controller.expectOne(base + '/one').flush({}, { status: 401, statusText: 'Unauthorized' });
      controller.expectOne(base + '/two').flush({}, { status: 401, statusText: 'Unauthorized' });
      controller
        .expectOne(base + '/api/v1/auth/sessions/refresh')
        .flush({ ...session, accessToken: 'token-b' });
      const one = controller.expectOne(base + '/one'),
        two = controller.expectOne(base + '/two');
      expect(one.request.headers.get('Authorization')).toBe('Bearer token-b');
      one.flush({});
      two.flush({});
    });
    it('AC-FR-003-01/02: a mutation is never replayed after renewal', () => {
      let status = 0;
      http.post(base + '/change', {}).subscribe({ error: (e) => (status = e.status) });
      controller.expectOne(base + '/change').flush({}, { status: 401, statusText: 'Unauthorized' });
      controller
        .expectOne(base + '/api/v1/auth/sessions/refresh')
        .flush({ ...session, accessToken: 'token-b' });
      controller.expectNone(base + '/change');
      expect(status).toBe(401);
      expect(auth.getToken()).toBe('token-b');
    });
    it('AC-FR-003-01/03: context change cancels an in-flight response', () => {
      let received = false;
      http.get(base + '/one').subscribe(() => (received = true));
      const req = controller.expectOne(base + '/one');
      auth.setSession({ ...session, accessToken: 'token-b' });
      expect(req.cancelled).toBeTrue();
      expect(received).toBeFalse();
    });
  });
  describe('EDGE CASES', () => {
    it('uses the proof routes without adding a contextual bearer, renewal or retry', () => {
      const routes = ['/api/v1/auth/context-transitions/op/session', '/api/v1/auth/assisted-first-access/attempts/op/confirmation'];
      for (const path of routes) {
        http.post(base + path, {}).subscribe({ error: () => {} });
        const request = controller.expectOne(base + path);
        expect(request.request.headers.has('Authorization')).toBeFalse();
        request.flush({}, { status: 401, statusText: 'Unauthorized' });
        controller.expectNone(base + path);
        controller.expectNone(base + '/api/v1/auth/sessions/refresh');
      }
    });

    it('holds login coordination through the normal subscriber session adoption', () => {
      http.post<typeof session>(base + '/api/v1/auth/sessions', {}).subscribe((result) => auth.setSession(result));
      const request = controller.expectOne(base + '/api/v1/auth/sessions');
      expect(request.request.headers.has('Authorization')).toBeFalse();
      request.flush(session);
      const stored = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
      expect(stored.revision).toBe(1);
      expect(stored.family).toBeTruthy();
      expect(Object.keys(stored).sort()).toEqual(['family', 'revision']);
      expect(auth.getToken()).toBe('token-a');
    });

    it('does not disclose the bearer to a foreign origin', () => {
      http.get('https://example.com/data').subscribe();
      const req = controller.expectOne('https://example.com/data');
      expect(req.request.headers.has('Authorization')).toBeFalse();
      req.flush({});
    });
  });
});
