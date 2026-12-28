import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { AuthService } from '../services/auth.service';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { baseUrlInterceptor } from '../interceptors/base-url.interceptor';
import { apiErrorInterceptor } from '../interceptors/api-error.interceptor';
import { RegisterTenantComponent } from '../../features/auth/register-tenant/register-tenant.component';
import { LoginComponent } from '../../features/auth/login/login.component';

const base = 'http://localhost:3003';
const organizationId = 'b431ed2b-c952-4564-a908-e63948fb9020';
describe('REGRESSION — AC-FR-001-01 / AUD-001: public router', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        provideHttpClient(
          withXhr(),
          withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor]),
        ),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
      ],
    }),
  );
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('AC-001: an inconclusive registration returns to sign-in without restoring an expired session', async () => {
    const auth = TestBed.inject(AuthService);
    auth.setSession({
      accessToken: 'expired-token',
      expiresIn: -1,
      context: { organizationId, role: 'master' },
    });
    const harness = await RouterTestingHarness.create('/register');
    const router = TestBed.inject(Router);
    await router.navigate(['/login'], { state: { registrationUnknown: true } });
    expect(harness.routeDebugElement?.componentInstance).toBeInstanceOf(LoginComponent);
    TestBed.inject(HttpTestingController).expectNone(base + '/api/v1/auth/sessions/refresh');
    TestBed.inject(HttpTestingController).expectNone(base + '/registerTenant');
  });

  for (const activeSession of [false, true]) {
    it(`keeps /register public with existing session=${activeSession}, without restoring a session`, async () => {
      const auth = TestBed.inject(AuthService);
      if (activeSession)
        auth.setSession({
          accessToken: 'existing-token',
          expiresIn: 900,
          context: { organizationId: 'previous-organization', role: 'master' },
        });
      const harness = await RouterTestingHarness.create();
      await harness.navigateByUrl('/register', RegisterTenantComponent);
      expect(TestBed.inject(Router).url).toBe('/register');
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
    const harness = await RouterTestingHarness.create();
    const component = await harness.navigateByUrl('/register', RegisterTenantComponent);
    component.form.setValue({
      email: 'NEW@example.com',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      cnpj: '12.345.678/0001-90',
    });
    harness.detectChanges();
    harness.routeNativeElement!.querySelector<HTMLFormElement>('form')!.requestSubmit();
    harness.detectChanges();
    expect(component.loading()).toBeTrue();
    expect(harness.routeNativeElement!.querySelector('form')!.getAttribute('aria-busy')).toBe('true');
    expect(harness.routeNativeElement!.querySelector('input')!.matches(':disabled')).toBeTrue();
    const http = TestBed.inject(HttpTestingController);
    const req = http.expectOne(base + '/registerTenant');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      email: 'new@example.com', password: 'Password123!', cnpj: '12345678000190', role: 'master',
    });
    expect(req.request.headers.has('Authorization')).toBeFalse();
    expect(req.request.withCredentials).toBeFalse();
    req.flush(
      { email: 'new@example.com', masterId: organizationId },
      { status: 201, statusText: 'Created' },
    );
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(auth.getToken()).toBe('existing-token');
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
  });
  it('AC-FR-001-02: focuses the confirmation when a mismatched password invalidates the form group', async () => {
    const harness = await RouterTestingHarness.create();
    const component = await harness.navigateByUrl('/register', RegisterTenantComponent);
    component.form.setValue({
      email: 'new@example.com',
      password: 'Password123!',
      confirmPassword: 'DifferentPassword!',
      cnpj: '12345678000190',
    });
    harness.detectChanges();
    const root: HTMLElement = harness.routeNativeElement!;
    root.querySelector<HTMLInputElement>('#cnpj')!.focus();
    root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    harness.detectChanges();
    expect(document.activeElement).toBe(root.querySelector('#confirmPassword'));
    expect(root.querySelector('#confirmPassword')!.getAttribute('aria-invalid')).toBe('true');
    expect(root.querySelector('#confirm-error')!.textContent).toContain('As senhas não coincidem.');
    TestBed.inject(HttpTestingController).expectNone(base + '/registerTenant');
  });
  for (const status of [0, 400, 401, 403, 409, 422, 500]) {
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
      else req.flush({ code: 'REGISTRATION_REJECTED', message: 'Cadastro recusado' }, { status, statusText: 'Failure' });
      harness.detectChanges();
      expect(refresh).not.toHaveBeenCalled();
      expect(component.loading()).toBeFalse();
      expect(component.outcomeUnknown()).toBe(status === 0 || status >= 500);
      expect(component.apiError()).toContain(
        status === 0 || status >= 500 ? 'Não foi possível confirmar' : 'Cadastro recusado',
      );
      expect(TestBed.inject(Router).url).toBe('/register');
      const expectedState =
        status === 0 || status >= 500 ? 'unknown' : status === 409 ? 'conflict' : 'error';
      const urgent = expectedState === 'error';
      const feedback = harness.routeNativeElement!.querySelector('app-state-banner .notice')!;
      expect(feedback.getAttribute('data-state')).toBe(expectedState);
      expect(feedback.getAttribute('role')).toBe(urgent ? 'alert' : 'status');
      expect(feedback.getAttribute('aria-live')).toBe(urgent ? 'assertive' : 'polite');
      expect(feedback.textContent).toContain(component.apiError()!);
      expect(component.form.controls.email.value).toBe('new@example.com');
      if (component.outcomeUnknown()) {
        expect(harness.routeNativeElement!.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBeTrue();
        component.submit();
      }
      http.expectNone(base + '/registerTenant');
      http.expectNone(base + '/api/v1/auth/sessions/refresh');
    });
  }
});
