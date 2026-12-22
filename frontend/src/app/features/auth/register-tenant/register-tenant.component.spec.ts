import { ThemeService } from '../../../core/services/theme.service';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { RegisterTenantComponent } from './register-tenant.component';
import { routes } from '../../../app.routes';
import { AuthService } from '../../../core/services/auth.service';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import { baseUrlInterceptor } from '../../../core/interceptors/base-url.interceptor';
import { authInterceptor } from '../../../core/interceptors/auth.interceptor';
import { apiErrorInterceptor } from '../../../core/interceptors/api-error.interceptor';

const base = 'http://localhost:3003';
const tenantId = '8bcbfd8a-3ec7-4bcc-a0d5-a95d9fd54831';

describe('Public organization registration integration', () => {
  let harness: RouterTestingHarness;
  let component: RegisterTenantComponent;
  let http: HttpTestingController;
  let auth: AuthService;
  let router: Router;

  let theme: ThemeService;
  let previousTheme: string | null;
  let previousPreference: string | null;
  const darkSystem = matchMedia('(prefers-color-scheme: dark)').matches;
  const explicitTheme = darkSystem ? 'light' : 'dark';
  const explicitBackground = darkSystem ? 'rgb(247, 248, 252)' : 'rgb(17, 23, 38)';

  beforeEach(async () => {
    previousTheme = document.documentElement.getAttribute('data-theme');
    previousPreference = localStorage.getItem('schoolproject.theme');

    await TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        provideHttpClient(
          withXhr(),
          withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor]),
        ),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    router = TestBed.inject(Router);
    theme = TestBed.inject(ThemeService);
    theme.setPreference(explicitTheme);
    harness = await RouterTestingHarness.create();
    component = await harness.navigateByUrl('/register', RegisterTenantComponent);
  });

  afterEach(() => {
    if (previousTheme === null) document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', previousTheme);
    if (previousPreference === null) localStorage.removeItem('schoolproject.theme');
    else localStorage.setItem('schoolproject.theme', previousPreference);
    http.verify();
  });

  function input(id: string, value: string) {
    const field = harness.routeNativeElement!.querySelector<HTMLInputElement>('#' + id)!;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return field;
  }

  function fill() {
    input('email', 'Master@Example.com');
    input('cnpj', '12345678000190');
    input('password', 'password123');
    input('confirmPassword', 'password123');
    harness.detectChanges();
  }

  function submit() {
    harness
      .routeNativeElement!.querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    harness.detectChanges();
  }

  function request() {
    const req = http.expectOne(base + '/registerTenant');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      email: 'master@example.com',
      password: 'password123',
      cnpj: '12345678000190',
      role: 'master',
    });
    expect(req.request.headers.has('Authorization')).toBeFalse();
    expect(req.request.headers.has('Idempotency-Key')).toBeFalse();
    expect(req.request.withCredentials).toBeFalse();
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
    return req;
  }

  function banner() {
    return harness.routeNativeElement!.querySelector<HTMLElement>('app-state-banner .notice')!;
  }

  describe('PRD', () => {
    it('AC-FR-001-01: public route and canonical request work without restoring an anonymous session', async () => {
      expect(router.url).toBe('/register');
      expect(getComputedStyle(harness.routeNativeElement!).backgroundColor).toBe(explicitBackground);
      http.expectNone(base + '/api/v1/auth/sessions/refresh');
      fill();
      expect(component.f.cnpj.value).toBe('12.345.678/0001-90');
      submit();
      expect(banner().dataset['state']).toBe('loading');
      expect(banner().getAttribute('role')).toBe('status');
      expect(harness.routeNativeElement!.querySelector('input')!.matches(':disabled')).toBeTrue();
      request().flush(
        { email: 'master@example.com', masterId: tenantId },
        {
          status: 201,
          statusText: 'Created',
        },
      );
      await harness.fixture.whenStable();
      expect(router.url).toBe('/login');
      harness.detectChanges();
      expect(document.documentElement.dataset['theme']).toBe(explicitTheme);
      expect(getComputedStyle(harness.routeNativeElement!).backgroundColor).toBe(explicitBackground);
      expect(banner().dataset['tone']).toBe('success');
      expect(banner().textContent).toContain('Instituição cadastrada');
      expect(router.lastSuccessfulNavigation()?.extras.state).toEqual(
        jasmine.objectContaining({
          email: 'master@example.com',
          masterId: tenantId,
          registrationComplete: true,
        }),
      );
      expect(
        harness.routeNativeElement!.querySelector<HTMLInputElement>('input[type="email"]')!.value,
      ).toBe('master@example.com');
      expect(
        harness.routeNativeElement!.querySelector<HTMLInputElement>('input[type="password"]')!
          .value,
      ).toBe('');
      expect(auth.getToken()).toBeNull();
      expect(auth.context()).toBeNull();
      expect(component.loading()).toBeFalse();
      http.expectNone(base + '/api/v1/auth/sessions/refresh');
    });

    it('AC-FR-001-01: an existing session is neither sent nor replaced by onboarding', async () => {
      const session = {
        accessToken: 'existing-token',
        expiresIn: 3600,
        context: { organizationId: tenantId, role: 'master' as const },
      };
      auth.setSession(session);
      await harness.navigateByUrl('/register?from=existing', RegisterTenantComponent);
      fill();
      submit();
      request().flush(
        { email: 'master@example.com', masterId: tenantId },
        {
          status: 201,
          statusText: 'Created',
        },
      );
      await harness.fixture.whenStable();
      expect(router.url).toBe('/login');
      expect(auth.getToken()).toBe(session.accessToken);
      expect(auth.context()).toEqual(session.context);
    });

    for (const status of [400, 409, 422]) {
      it(`AC-FR-001-02: renders raw ${status}, preserves draft and allows only an explicit correction`, () => {
        fill();
        submit();
        request().flush(
          { code: 'VALIDATION_ERROR', message: 'Confira os dados.' },
          {
            status,
            statusText: 'Rejected',
          },
        );
        harness.detectChanges();
        expect(router.url).toBe('/register');
        expect(banner().textContent).toContain('Confira os dados.');
        expect(banner().dataset['state']).toBe(status === 409 ? 'conflict' : 'error');
        expect(banner().getAttribute('role')).toBe(status === 409 ? 'status' : 'alert');
        if (status === 409) {
          theme.setPreference(null);
          expect(getComputedStyle(banner()).color).toBe(
            darkSystem ? 'rgb(249, 203, 127)' : 'rgb(121, 79, 5)',
          );
          theme.setPreference('light');
          expect(getComputedStyle(banner()).color).toBe('rgb(121, 79, 5)');
          theme.setPreference('dark');
          expect(getComputedStyle(banner()).color).toBe('rgb(249, 203, 127)');
        }
        expect(component.f.email.value).toBe('Master@Example.com');
        expect(component.loading()).toBeFalse();
        expect(component.outcomeUnknown()).toBeFalse();
        http.expectNone(base + '/registerTenant');
        input('cnpj', '98765432000110');
        submit();
        const correction = http.expectOne(base + '/registerTenant');
        expect(correction.request.body.cnpj).toBe('98765432000110');
        correction.flush(
          { code: 'CONFLICT', message: 'CNPJ em uso.' },
          {
            status: 409,
            statusText: 'Conflict',
          },
        );
      });
    }

    it('AC-FR-001-02: validates and focuses required fields without sending a request', () => {
      submit();
      expect(component.form.touched).toBeTrue();
      expect(document.activeElement?.id).toBe('cnpj');
      expect(harness.routeNativeElement!.textContent).toContain('CNPJ é obrigatório.');
      expect(component.loading()).toBeFalse();
      http.expectNone(base + '/registerTenant');
    });
  });

  describe('EDGE CASES', () => {
    it('FEAT-024: associates CNPJ help and the group-level confirmation error with their fields', () => {
      const root = harness.routeNativeElement!;
      const cnpjField = root.querySelector<HTMLInputElement>('#cnpj')!;
      const confirmation = root.querySelector<HTMLInputElement>('#confirmPassword')!;
      expect(cnpjField.labels?.[0]?.textContent?.trim()).toBe('CNPJ');
      expect(document.getElementById(cnpjField.getAttribute('aria-describedby')!)?.textContent?.trim()).toBe('14 dígitos');
      expect(root.querySelector('button[type=submit]')?.getAttribute('matButton')).toBe('filled');

      fill();
      component.f.confirmPassword.setValue('OutraSenha123!');
      component.f.confirmPassword.markAsTouched();
      harness.detectChanges();
      expect(confirmation.getAttribute('aria-invalid')).toBe('true');
      expect(document.getElementById(confirmation.getAttribute('aria-describedby')!)?.textContent?.trim()).toBe(
        'As senhas não coincidem.',
      );
      expect(root.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBeTrue();
      http.expectNone(base + '/registerTenant');
    });

    it('rejects invalid email, CNPJ, short password and confirmation mismatch', () => {
      for (const [id, value] of [
        ['email', 'invalid'],
        ['cnpj', '123'],
        ['cnpj', '11111111111111'],
        ['password', 'short'],
        ['confirmPassword', 'different'],
      ]) {
        fill();
        input(id, value);
        submit();
        expect(component.form.invalid).toBeTrue();
        http.expectNone(base + '/registerTenant');
      }
      expect(document.activeElement?.id).toBe('confirmPassword');
    });

    for (const status of [0, 408, 500]) {
      it(`keeps outcome unknown after ${status} and returns explicitly to public login without renewal`, async () => {
        fill();
        submit();
        const req = request();
        expect(req.request.credentials).toBe('omit');
        if (status === 0) req.error(new ProgressEvent('error'));
        else
          req.flush(
            { code: 'INTERNAL_ERROR', message: 'Unexpected error.' },
            {
              status,
              statusText: 'Internal Server Error',
            },
          );
        harness.detectChanges();
        expect(component.outcomeUnknown()).toBeTrue();
        expect(banner().dataset['state']).toBe('unknown');
        expect(banner().textContent).toContain('entre para conferir seus vínculos');
        expect(component.loading()).toBeFalse();
        expect(component.f.password.value).toBe('');
        expect(component.f.confirmPassword.value).toBe('');
        expect(
          harness.routeNativeElement!.querySelector<HTMLButtonElement>('button[type="submit"]')!
            .disabled,
        ).toBeTrue();
        submit();
        http.expectNone(base + '/registerTenant');
        expect(router.url).toBe('/register');
        const signIn = harness.routeNativeElement!.querySelector('a')!;
        expect(signIn.getAttribute('href')).toBe('/login');
        signIn.click();
        await harness.fixture.whenStable();
        expect(router.url).toBe('/login');
        expect(router.lastSuccessfulNavigation()?.extras.state).toEqual(
          jasmine.objectContaining({ registrationUnknown: true, email: 'master@example.com' }),
        );
        http.expectNone(base + '/api/v1/auth/sessions/refresh');
      });
    }

    it('ignores repeated form submissions while a request is in flight', () => {
      fill();
      submit();
      const req = request();
      submit();
      http.expectNone(base + '/registerTenant');
      req.flush(
        { code: 'CONFLICT', message: 'CNPJ em uso.' },
        { status: 409, statusText: 'Conflict' },
      );
    });

    it('cancels observation on route destruction without navigating on a late response', async () => {
      fill();
      submit();
      const req = request();
      await router.navigate(['/login'], { state: { registrationComplete: true } });
      await harness.fixture.whenStable();
      expect(req.cancelled).toBeTrue();
      expect(router.url).toBe('/login');
    });
  });
});
