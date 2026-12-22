import { ThemeService } from '../../../core/services/theme.service';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { NavigationEnd, Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../../app.routes';
import { AuthService, SessionResponse } from '../../../core/services/auth.service';
import { clearBrowserSessionFixture, synchronousSessionLocks } from '../../../core/services/session-lock.testing';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import { baseUrlInterceptor } from '../../../core/interceptors/base-url.interceptor';
import { apiErrorInterceptor } from '../../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../../core/interceptors/auth.interceptor';
import { LoginComponent } from './login.component';
import { Role } from '../../../domain/users/role.type';
import { filter, firstValueFrom } from 'rxjs';

const base = 'http://localhost:3003';
const orgA = '00112233-4455-4677-8899-aabbccddeeff';
const orgB = 'aabbccdd-eeff-4011-8233-445566778899';
const session = (role: Role = 'master', organizationId = orgA): SessionResponse => ({
  accessToken: 'synthetic-access-token',
  expiresIn: 900,
  context: { organizationId, role },
});
const error = (message: string) => ({
  error: {
    code: 'ACCESS_DENIED',
    message,
    requestId: 'b431ed2b-c952-4564-a908-e63948fb9020',
  },
});

describe('FEAT-002/F1 — real router, forms, session and HTTP integration', () => {
  let http: HttpTestingController, auth: AuthService, harness: RouterTestingHarness;
  let previousTheme: string | null;
  let previousPreference: string | null;
  const darkSystem = matchMedia('(prefers-color-scheme: dark)').matches;
  const explicitTheme = darkSystem ? 'light' : 'dark';
  const explicitBackground = darkSystem ? 'rgb(247, 248, 252)' : 'rgb(17, 23, 38)';

  beforeEach(async () => {
    clearBrowserSessionFixture(base);
    previousTheme = document.documentElement.getAttribute('data-theme');
    previousPreference = localStorage.getItem('schoolproject.theme');

    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        provideHttpClient(
          withXhr(),
          withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor]),
        ),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
        synchronousSessionLocks,
      ],
    });
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    // An explicitly signed-out browser must not restore its former session.
    auth.logout().subscribe();
    localStorage.setItem('schoolproject.theme', explicitTheme);
    TestBed.inject(ThemeService);
    harness = await RouterTestingHarness.create();
  });
  afterEach(() => clearBrowserSessionFixture(base));
  afterEach(() => {
    if (previousTheme === null) document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', previousTheme);
    if (previousPreference === null) localStorage.removeItem('schoolproject.theme');
    else localStorage.setItem('schoolproject.theme', previousPreference);
    http.verify();
  });

  const root = () => harness.routeNativeElement!;
  const accountAction = (label: string) => {
    root().querySelector<HTMLButtonElement>('button[aria-label="Menu da conta"]')!.click();
    harness.detectChanges();
    Array.from(root().querySelectorAll<HTMLButtonElement>('#account-actions [role="menuitem"]'))
      .find((button) => button.textContent?.trim() === label)!.click();
  };
  const input = (selector: string, value: string) => {
    const field = root().querySelector<HTMLInputElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    harness.detectChanges();
  };
  const submit = () => {
    root().querySelector<HTMLFormElement>('form')!.requestSubmit();
    harness.detectChanges();
  };
  const start = async (email = 'person@example.test') => {
    const component = await harness.navigateByUrl('/login', LoginComponent);
    expect(document.documentElement.dataset['theme']).toBe(explicitTheme);
    expect(getComputedStyle(root()).backgroundColor).toBe(explicitBackground);
    input('#email', email);
    input('#password', 'Password123!');
    submit();
    const request = http.expectOne(base + '/api/v1/auth/context-options');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      email,
      password: 'Password123!',
    });
    expect(request.request.withCredentials).toBeFalse();
    expect(request.request.headers.has('Authorization')).toBeFalse();
    expect(root().querySelector('form')!.getAttribute('aria-busy')).toBe('true');
    expect(root().querySelector('input')!.matches(':disabled')).toBeTrue();
    return { component, request };
  };
  const pageData = (token = 'synthetic-access-token') => {
    const requests = http.match(
      (req) => req.url === base + '/api/v1/people' || req.url === base + '/api/v1/memberships',
    );
    expect(requests.length).toBe(2);
    for (const request of requests) {
      expect(request.request.headers.get('Authorization')).toBe('Bearer ' + token);
      request.flush({ data: [], page: { next: null } });
    }
  };

  it('FEAT-024: labels outlined credentials, exposes the error and keeps the illustration in both themes', async () => {
    await harness.navigateByUrl('/login', LoginComponent);
    const email = root().querySelector<HTMLInputElement>('#email')!;
    const password = root().querySelector<HTMLInputElement>('#password')!;
    expect(email.labels?.[0]?.textContent?.trim()).toBe('E-mail');
    expect(password.labels?.[0]?.textContent?.trim()).toBe('Senha');
    expect(email.closest('mat-form-field')?.getAttribute('appearance')).toBe('outline');
    expect(root().querySelector('button[type=submit]')?.getAttribute('matButton')).toBe('filled');
    input('#email', 'inválido');
    email.focus();
    email.blur();
    harness.detectChanges();
    expect(email.getAttribute('aria-invalid')).toBe('true');
    const errorText = document.getElementById(email.getAttribute('aria-describedby')!);
    expect(errorText?.textContent?.trim()).toBe('Informe um e-mail válido.');

    const illustration = root().querySelector<HTMLImageElement>('.auth-visual img')!;
    const original = illustration.getAttribute('src');
    expect(original).toContain('/assets/approved-design/login.png');
    const theme = TestBed.inject(ThemeService);
    for (const choice of ['light', 'dark'] as const) {
      theme.setPreference(choice);
      harness.detectChanges();
      expect(document.documentElement.dataset['theme']).toBe(choice);
      expect(illustration.getAttribute('src')).toBe(original);
      expect(getComputedStyle(illustration.parentElement!).backgroundColor).toBe('rgb(244, 248, 255)');
    }
    http.expectNone(base + '/api/v1/auth/context-options');
  });

  it('REGRESSION AC-FR-002-02: confirms the selected organization and role through real selectors before opening the contextual page', async () => {
    const { component, request } = await start();
    request.flush({
      data: [
        { organizationId: orgA, roles: ['master', 'teacher'] },
        { organizationId: orgB, roles: ['student'] },
      ],
    });
    harness.detectChanges();
    expect(document.activeElement).toBe(root().querySelector('#organization'));
    http.expectNone(base + '/api/v1/auth/sessions');
    const organization = root().querySelector<HTMLSelectElement>('#organization')!;
    organization.value = orgB;
    organization.dispatchEvent(new Event('change', { bubbles: true }));
    harness.detectChanges();
    const roles = root().querySelector<HTMLSelectElement>('#role')!;
    expect(Array.from(roles.options).map((option) => option.value)).toEqual(['student']);
    submit();
    const creation = http.expectOne(base + '/api/v1/auth/sessions');
    expect(creation.request.method).toBe('POST');
    expect(creation.request.withCredentials).toBeTrue();
    expect(creation.request.headers.has('Authorization')).toBeFalse();
    expect(creation.request.body).toEqual({
      email: 'person@example.test',
      password: 'Password123!',
      organizationId: orgB,
      role: 'student',
      sessionMode: 'slot',
    });
    const entered = firstValueFrom(
      TestBed.inject(Router).events.pipe(filter((event) => event instanceof NavigationEnd)),
    );
    creation.flush({
      ...session('student', orgB),
      refreshSlot: 'aabbccdd-1122-4333-8444-556677889900',
      authExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    }, { status: 201, statusText: 'Created' });
    await entered;
    harness.detectChanges();
    pageData();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(TestBed.inject(Router).url).toBe('/profile');
    expect(root().textContent).toContain('Meu perfil');
    expect(document.documentElement.dataset['theme']).toBe(explicitTheme);
    expect(getComputedStyle(document.body).backgroundColor).toBe(explicitBackground);
    expect(auth.context()).toEqual({ organizationId: orgB, role: 'student' });
    expect(component.credentials.controls.password.value).toBe('');
    expect(localStorage.getItem('auth.token')).toBeNull();
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
  });

  it('AC-FR-002-03: empty discovery renders feedback without creating a session', async () => {
    const { request } = await start();
    request.flush({ data: [] });
    harness.detectChanges();
    expect(root().querySelector('[role="alert"]')!.textContent).toContain('Nenhum vínculo ativo');
    expect(root().querySelector('input')!.matches(':disabled')).toBeFalse();
    http.expectNone(base + '/api/v1/auth/sessions');
  });

  it('REGRESSION AC-FR-002-02/03: returning from context selection clears password and selection and restores keyboard focus', async () => {
    const { component, request } = await start();
    request.flush({ data: [{ organizationId: orgA, roles: ['master', 'teacher'] }] });
    harness.detectChanges();
    Array.from(root().querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.trim() === 'Voltar')!
      .click();
    harness.detectChanges();
    expect(document.activeElement).toBe(root().querySelector('#password'));
    expect(component.credentials.controls.password.value).toBe('');
    expect(component.contextForm.getRawValue()).toEqual({ organizationId: '', role: '' });
    expect(component.options()).toEqual([]);
    http.expectNone(base + '/api/v1/auth/sessions');
  });

  for (const pendingCreation of [false, true]) {
    it(`REGRESSION AC-FR-003-01/03: context invalidation clears login credentials and choices with pending creation=${pendingCreation}`, async () => {
      const { component, request } = await start();
      request.flush({ data: [{ organizationId: orgA, roles: ['master', 'teacher'] }] });
      harness.detectChanges();
      if (pendingCreation) submit();
      const creation = pendingCreation ? http.expectOne(base + '/api/v1/auth/sessions') : null;
      auth.clearToken();
      harness.detectChanges();
      expect(creation?.cancelled ?? true).toBeTrue();
      expect(component.credentials.getRawValue()).toEqual({ email: '', password: '' });
      expect(component.contextForm.getRawValue()).toEqual({ organizationId: '', role: '' });
      expect(component.options()).toEqual([]);
      expect(component.roles()).toEqual([]);
      expect(component.step()).toBe('credentials');
      expect(root().querySelector('#password')).not.toBeNull();
      expect(root().querySelector('#organization')).toBeNull();
      expect(component.loading()).toBeFalse();
      http.expectNone(base + '/api/v1/auth/sessions/refresh');
    });
  }

  it('AC-002: lost direct entry stays suspended until the person explicitly starts a new entry', async () => {
    const { component, request } = await start();
    request.flush({ data: [{ organizationId: orgA, roles: ['master'] }] });
    http.expectOne(base + '/api/v1/auth/sessions').error(new ProgressEvent('error'));
    harness.detectChanges();
    const feedback = root().querySelector('app-state-banner [data-state="unknown"]')!;
    expect(feedback.getAttribute('role')).toBe('status');
    expect(feedback.getAttribute('aria-live')).toBe('polite');
    expect(feedback.textContent).toContain('A entrada ficou inconclusiva');
    expect(root().querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBeTrue();
    expect(component.credentials.controls.password.value).toBe('');
    component.discover();
    http.expectNone(base + '/api/v1/auth/context-options');
    Array.from(root().querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.trim() === 'Iniciar nova entrada')!
      .click();
    harness.detectChanges();
    await harness.fixture.whenStable();
    expect(document.activeElement).toBe(root().querySelector('#password'));
    expect(component.outcomeUnknown()).toBeFalse();
    expect(auth.getToken()).toBeNull();
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
    http.expectNone(base + '/api/v1/auth/sessions/current');
    http.expectNone(base + '/api/v1/auth/sessions');
  });

  for (const identity of ['same-account', 'other-account']) {
    it(`AC-001/002: lost discovery and lost explicit creation preserve the existing ${identity} session`, async () => {
      const existingToken = 'synthetic-existing-' + identity;
      auth.setSession({ ...session(), accessToken: existingToken });
      const router = TestBed.inject(Router);
      await router.navigate(['/login'], { state: { registrationUnknown: true } });
      harness.detectChanges();
      expect(root().textContent).toContain('O cadastro segue inconclusivo');
      input('#email', 'person@example.test');
      input('#password', 'Password123!');
      submit();
      http.expectOne(base + '/api/v1/auth/context-options').error(new ProgressEvent('error'));
      harness.detectChanges();
      expect(root().textContent).toContain('Não foi possível consultar os vínculos');
      expect(root().querySelector<HTMLInputElement>('#password')?.value).toBe('');
      http.expectNone(base + '/api/v1/auth/sessions');
      expect(auth.getToken()).toBe(existingToken);

      input('#password', 'Password123!');
      submit();
      http.expectOne(base + '/api/v1/auth/context-options').flush({
        data: [{ organizationId: orgA, roles: ['master', 'teacher'] }],
      });
      harness.detectChanges();
      http.expectNone(base + '/api/v1/auth/sessions');
      submit();
      http.expectOne(base + '/api/v1/auth/sessions').error(new ProgressEvent('error'));
      harness.detectChanges();
      expect(root().textContent).toContain('A entrada ficou inconclusiva');
      expect(auth.getToken()).toBe(existingToken);
      expect(router.url).toBe('/login');
      http.expectNone(base + '/api/v1/auth/sessions/refresh');
      http.expectNone(base + '/api/v1/auth/sessions/current');
      http.expectNone(base + '/registerTenant');
    });
  }

  for (const status of [400, 401, 429]) {
    it(`D-031 / AC-FR-002-03: discovery HTTP ${status} displays the canonical error without session restoration`, async () => {
      const { request } = await start();
      request.flush(error('Mensagem segura do contrato.'), { status, statusText: 'Rejected' });
      harness.detectChanges();
      expect(root().querySelector('[role="alert"]')!.textContent).toContain(
        'Mensagem segura do contrato.',
      );
      expect(auth.context()).toBeNull();
      http.expectNone(base + '/api/v1/auth/sessions');
      http.expectNone(base + '/api/v1/auth/sessions/refresh');
    });
  }

  for (const role of ['master', 'administrator', 'teacher', 'student', 'worker'] as const) {
    it(`REGRESSION AC-FR-002-01/003-02: an existing ${role} session redirects to its applicable real page`, async () => {
      auth.setSession(session(role));
      await harness.navigateByUrl('/login');
      pageData();
      await harness.fixture.whenStable();
      expect(TestBed.inject(Router).url).toBe(
        ['master', 'administrator'].includes(role) ? '/users' : '/profile',
      );
      http.expectNone(base + '/api/v1/auth/sessions/refresh');
    });
  }

  it('AC-R12-003-01/02: Trocar contexto cancels requests from the Pessoas alias and preserves the theme in the authorized destination', async () => {
    auth.setSession(session());
    await harness.navigateByUrl('/pessoas');
    const pending = http.match(
      (req) => req.url === base + '/api/v1/people' || req.url === base + '/api/v1/memberships',
    );
    expect(pending.length).toBe(2);
    const entering = firstValueFrom(TestBed.inject(Router).events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd &&
        event.urlAfterRedirects === '/context-switch'),
    ));
    harness.detectChanges();
    accountAction('Trocar contexto');
    await entering;
    harness.detectChanges();
    expect(auth.context()).toBeNull();
    expect(auth.getToken()).toBeNull();
    expect(pending.every((request) => request.cancelled)).toBeTrue();
    expect(document.documentElement.dataset['theme']).toBe(explicitTheme);
    expect(getComputedStyle(document.body).backgroundColor).toBe(explicitBackground);
    http.expectOne({ method: 'GET', url: base + '/api/v1/auth/context-options' })
      .flush({ data: [{ organizationId: orgB, roles: ['student'] }] });
    harness.detectChanges();
    root().querySelector<HTMLInputElement>('input[name="destination"]')!.click();
    harness.detectChanges();
    Array.from(root().querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.trim() === 'Trocar contexto')!.click();

    const transitions = base + '/api/v1/auth/context-transitions';
    const operationId = 'synthetic-operation';
    const destination = session('student', orgB).context;
    const expiresAt = new Date(Date.now() + 90_000).toISOString();
    const prepare = http.expectOne({ method: 'POST', url: transitions });
    expect(prepare.request.body).toEqual(destination);
    prepare.flush({
      operationId,
      state: 'prepared',
      destination,
      expiresAt,
      authExpiresAt: expiresAt,
      proof: 'synthetic-proof',
    }, { status: 201, statusText: 'Created' });

    const destinationPage = firstValueFrom(TestBed.inject(Router).events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd &&
        event.urlAfterRedirects === '/profile'),
    ));
    http.expectOne({ method: 'POST', url: transitions + '/' + operationId + '/confirm' }).flush({
      operationId,
      state: 'committed',
      destination,
      expiresAt,
      committedAt: new Date().toISOString(),
      refreshSlot: '17cfc17e-30ac-4abe-b665-ccb7a48c0f76',
      session: { ...session('student', orgB), authExpiresAt: expiresAt },
    });
    harness.detectChanges();
    const lookup = http.expectOne({ method: 'GET', url: base + '/api/v1/auth/context-options' });
    expect(lookup.request.headers.get('X-Context-Refresh-Slot')).toBeTruthy();
    lookup.flush({ originStatus: 'eligible', data: [{ organizationId: orgB, roles: ['student'] }] });
    await destinationPage;
    expect(auth.context()).toEqual(destination);
    expect(document.documentElement.dataset['theme']).toBe(explicitTheme);
    expect(getComputedStyle(document.body).backgroundColor).toBe(explicitBackground);
    http.expectNone(base + '/api/v1/auth/sessions/current');
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
  });

  it('FEAT-024: keeps the explicit theme on the real shell after signing in as a second person', async () => {
    const theme = TestBed.inject(ThemeService);
    theme.setPreference(null);
    await harness.navigateByUrl('/login', LoginComponent);
    const themeButton = () => root().querySelector<HTMLButtonElement>('app-theme-toggle button')!;
    themeButton().click();
    harness.detectChanges();
    expect(localStorage.getItem('schoolproject.theme')).toBe(explicitTheme);

    const signIn = async (
      email: string, response: SessionResponse, refreshSlot: string, landingPage: string,
    ) => {
      const { request } = await start(email);
      const { organizationId, role } = response.context;
      request.flush({ data: [{ organizationId, roles: [role] }] });
      const creation = http.expectOne({ method: 'POST', url: base + '/api/v1/auth/sessions' });
      expect(creation.request.body).toEqual({
        email, password: 'Password123!', organizationId, role, sessionMode: 'slot',
      });
      const entered = firstValueFrom(
        TestBed.inject(Router).events.pipe(filter((event) => event instanceof NavigationEnd)),
      );
      creation.flush({
        ...response,
        refreshSlot,
        authExpiresAt: new Date(Date.now() + 900_000).toISOString(),
      }, { status: 201, statusText: 'Created' });
      await entered;
      harness.detectChanges();
      pageData(response.accessToken);
      await harness.fixture.whenStable();
      harness.detectChanges();

      expect(TestBed.inject(Router).url).toBe(landingPage);
      expect(auth.context()).toEqual(response.context);
      expect(themeButton().textContent?.trim()).toBe(darkSystem ? 'Modo claro' : 'Modo escuro');
      expect(document.documentElement.dataset['theme']).toBe(explicitTheme);
      expect(getComputedStyle(document.body).backgroundColor).toBe(explicitBackground);
      expect(getComputedStyle(root().querySelector('app-header header')!).backgroundColor)
        .toBe(darkSystem ? 'rgb(255, 255, 255)' : 'rgb(26, 34, 51)');
    };

    await signIn('first@example.test', session(), 'aabbccdd-1122-4333-8444-556677889900', '/users');
    accountAction('Sair');
    const logout = http.expectOne({ method: 'DELETE', url: base + '/api/v1/auth/sessions/current' });
    logout.flush(null, { status: 204, statusText: 'No Content' });
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(auth.context()).toBeNull();
    expect(localStorage.getItem('schoolproject.theme')).toBe(explicitTheme);

    await signIn('second@example.test', {
      ...session('student', orgB),
      accessToken: 'second-synthetic-access-token',
    }, '17cfc17e-30ac-4abe-b665-ccb7a48c0f76', '/profile');
    expect(localStorage.getItem('schoolproject.theme')).toBe(explicitTheme);
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
  });

  it('AC-FR-003-01/03: Sair clears the actual page and pending HTTP even when server logout is unconfirmed', async () => {
      auth.setSession(session());
      await harness.navigateByUrl('/users');
      const pending = http.match(
        (req) => req.url === base + '/api/v1/people' || req.url === base + '/api/v1/memberships',
      );
      expect(pending.length).toBe(2);
      harness.detectChanges();
      accountAction('Sair');
      expect(auth.context()).toBeNull();
      expect(auth.getToken()).toBeNull();
      expect(pending.every((request) => request.cancelled)).toBeTrue();
      const logout = http.expectOne(base + '/api/v1/auth/sessions/current');
      expect(logout.request.method).toBe('DELETE');
      expect(logout.request.withCredentials).toBeTrue();
      expect(logout.request.headers.get('Authorization')).toBe('Bearer synthetic-access-token');
      logout.error(new ProgressEvent('error'));
      await harness.fixture.whenStable();
      harness.detectChanges();
      expect(TestBed.inject(Router).url).toBe('/login');
      expect(document.documentElement.dataset['theme']).toBe(explicitTheme);
      expect(getComputedStyle(root()).backgroundColor).toBe(explicitBackground);
      expect(root().querySelector('[role="status"]')!.textContent).toContain(
        'Não foi possível confirmar o encerramento no servidor',
      );
      http.expectNone(base + '/api/v1/auth/sessions/refresh');
  });
});
