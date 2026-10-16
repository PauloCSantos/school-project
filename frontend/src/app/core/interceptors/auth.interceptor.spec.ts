import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from '../services/auth.service';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { authInterceptor } from './auth.interceptor';
const base = 'http://localhost:3003';
const session = {
  accessToken: 'token-a',
  expiresIn: 900,
  context: { organizationId: 'org-a', role: 'master' as const },
};
describe('FEAT-002 authInterceptor', () => {
  let http: HttpClient, controller: HttpTestingController, auth: AuthService;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
      ],
    });
    http = TestBed.inject(HttpClient);
    controller = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    auth.setSession(session);
  });
  afterEach(() => controller.verify({ ignoreCancelled: true }));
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
    it('does not disclose the bearer to a foreign origin', () => {
      http.get('https://example.com/data').subscribe();
      const req = controller.expectOne('https://example.com/data');
      expect(req.request.headers.has('Authorization')).toBeFalse();
      req.flush({});
    });
  });
});
