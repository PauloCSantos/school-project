import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of } from 'rxjs';
import { routes } from '../../app.routes';
import { AuthService } from '../services/auth.service';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { baseUrlInterceptor } from '../interceptors/base-url.interceptor';
import { apiErrorInterceptor } from '../interceptors/api-error.interceptor';
import { RegisterTenantComponent } from '../../features/auth/register-tenant/register-tenant.component';

const base = 'http://localhost:3003';
describe('REGRESSION — AC-FR-001-01 / AUD-001: public router', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        provideHttpClient(
          withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor]),
        ),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
      ],
    }),
  );
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  for (const activeSession of [false, true]) {
    it(`keeps /register public with existing session=${activeSession}, without calling ensureSession`, async () => {
      const auth = TestBed.inject(AuthService);
      if (activeSession)
        auth.setSession({
          accessToken: 'existing-token',
          expiresIn: 900,
          context: { organizationId: 'previous-organization', role: 'master' },
        });
      const ensure = spyOn(auth, 'ensureSession').and.returnValue(of(false));
      const harness = await RouterTestingHarness.create();
      await harness.navigateByUrl('/register', RegisterTenantComponent);
      expect(TestBed.inject(Router).url).toBe('/register');
      expect(ensure).not.toHaveBeenCalled();
      expect(auth.getToken()).toBe(activeSession ? 'existing-token' : null);
      TestBed.inject(HttpTestingController).expectNone(base + '/api/v1/auth/sessions/refresh');
    });
  }

  it('posts without bearer/refresh/replay and returns to login after success without restoring prior session', async () => {
    const auth = TestBed.inject(AuthService);
    auth.setSession({
      accessToken: 'existing-token',
      expiresIn: 900,
      context: { organizationId: 'previous-organization', role: 'master' },
    });
    const ensure = spyOn(auth, 'ensureSession').and.returnValue(of(false));
    const harness = await RouterTestingHarness.create();
    const component = await harness.navigateByUrl('/register', RegisterTenantComponent);
    component.form.setValue({
      email: 'new@example.com',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      cnpj: '12345678000190',
    });
    component.submit();
    const http = TestBed.inject(HttpTestingController);
    const req = http.expectOne(base + '/registerTenant');
    expect(req.request.headers.has('Authorization')).toBeFalse();
    expect(req.request.withCredentials).toBeFalse();
    req.flush({ email: 'new@example.com', masterId: 'new-organization' });
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(ensure).not.toHaveBeenCalled();
    expect(auth.getToken()).toBe('existing-token');
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
  });
  for (const status of [0, 401, 403, 409, 422, 500]) {
    it(`AC-FR-001-01/02: handles HTTP ${status} in the real router/interceptors without session restoration or replay`, async () => {
      const auth = TestBed.inject(AuthService);
      auth.setSession({
        accessToken: 'expired-token',
        expiresIn: -1,
        context: { organizationId: 'previous-organization', role: 'master' },
      });
      const refresh = spyOn(auth, 'refresh').and.callThrough();
      const harness = await RouterTestingHarness.create();
      const component = await harness.navigateByUrl('/register', RegisterTenantComponent);
      component.form.setValue({
        email: 'new@example.com',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        cnpj: '12345678000190',
      });
      component.submit();
      const http = TestBed.inject(HttpTestingController);
      const req = http.expectOne(base + '/registerTenant');
      expect(req.request.headers.has('Authorization')).toBeFalse();
      if (status === 0) req.error(new ProgressEvent('error'));
      else req.flush({ message: 'Cadastro recusado' }, { status, statusText: 'Failure' });
      harness.detectChanges();
      expect(refresh).not.toHaveBeenCalled();
      expect(component.loading()).toBeFalse();
      expect(component.outcomeUnknown()).toBe(status === 0 || status >= 500);
      expect(component.apiError()).toContain(
        status === 0 || status >= 500 ? 'Não foi possível confirmar' : 'Cadastro recusado',
      );
      expect(TestBed.inject(Router).url).toBe('/register');
      http.expectNone(base + '/registerTenant');
      http.expectNone(base + '/api/v1/auth/sessions/refresh');
    });
  }
});
