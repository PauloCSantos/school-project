import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from './app.routes';
import { apiErrorInterceptor } from './core/interceptors/api-error.interceptor';
import { authInterceptor } from './core/interceptors/auth.interceptor';
import { baseUrlInterceptor } from './core/interceptors/base-url.interceptor';
import { AuthService, SessionResponse } from './core/services/auth.service';
import { clearBrowserSessionFixture, synchronousSessionLocks } from './core/services/session-lock.testing';
import { API_BASE_URL } from './core/tokens/api-base-url.token';
import { ContextSwitchComponent } from './features/auth/context-switch/context-switch.component';
import { LoginComponent } from './features/auth/login/login.component';
import { RegisterTenantComponent } from './features/auth/register-tenant/register-tenant.component';
import { AssistedFirstAccessComponent } from './features/users/pages/assisted-first-access/assisted-first-access.component';

const base = 'http://localhost:3003';
const api = base + '/api/v1';
const authUrl = api + '/auth';
const operations = authUrl + '/context-transitions';
const operation = operations + '/test-operation';
const destinationSlot = '17cfc17e-30ac-4abe-b665-ccb7a48c0f76';
const source: SessionResponse['context'] = { organizationId: 'school-a', role: 'master' };
const destination: SessionResponse['context'] = { organizationId: 'school-b', role: 'teacher' };
const options = { data: [
  { organizationId: source.organizationId, roles: [source.role] },
  { organizationId: destination.organizationId, roles: [destination.role] },
] };
const page = { data: [], page: { next: null } };

describe('FEAT-010/F02 actual route composition', () => {
  let auth: AuthService;
  let router: Router;
  let http: HttpTestingController;
  beforeEach(() => {
    clearBrowserSessionFixture(base);
    TestBed.configureTestingModule({ providers: [
      provideRouter(routes),
      provideHttpClient(withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor])),
      provideHttpClientTesting(),
      { provide: API_BASE_URL, useValue: base },
      synchronousSessionLocks,
    ] });
    auth = TestBed.inject(AuthService);
    router = TestBed.inject(Router);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => clearBrowserSessionFixture(base));
  afterEach(() => http.verify());
  function seed() {
    auth.setSession({ accessToken: 'source', expiresIn: 900, context: source });
  }
  function loadedPeople(bearer: string) {
    for (const collection of ['people', 'memberships']) {
      const req = http.expectOne((request) => request.url === api + '/' + collection);
      expect(req.request.headers.get('Authorization')).toBe('Bearer ' + bearer);
      req.flush(page);
    }
  }
  function choose(harness: RouterTestingHarness): void {
    http.expectOne(authUrl + '/context-options').flush(options);
    harness.detectChanges();
    const root = harness.routeNativeElement!;
    root.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].click();
    harness.detectChanges();
    [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Trocar contexto')!.click();
  }

  it('FEAT-019: first access has a public route and leaves an active context intact', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/primeiro-acesso', AssistedFirstAccessComponent);
    expect(router.url).toBe('/primeiro-acesso');
    expect(harness.routeNativeElement!.querySelector('app-sidebar')).toBeNull();
    expect(auth.getToken()).toBeNull();
    seed();
    await harness.navigateByUrl('/primeiro-acesso', AssistedFirstAccessComponent);
    expect(auth.context()).toEqual(source);
    expect(auth.getToken()).toBe('source');
    http.expectNone(authUrl + '/sessions/refresh');
  });

  it('AC-R12-003-01/02: header opens the dedicated selector outside the shell; cancelling revalidates and reloads', async () => {
    seed();
    const harness = await RouterTestingHarness.create('/users');
    loadedPeople('source');
    harness.detectChanges();
    const root = harness.routeNativeElement!;
    root.querySelector<HTMLButtonElement>('app-header .user-menu__btn')!.click();
    harness.detectChanges();
    [...root.querySelectorAll<HTMLButtonElement>('app-header [role=menuitem]')]
      .find((button) => button.textContent?.trim() === 'Trocar contexto')!.click();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(router.url).toBe('/context-switch');
    expect(harness.routeNativeElement!.querySelector('app-sidebar')).toBeNull();
    expect(auth.context()).toBeNull();
    http.expectOne(authUrl + '/context-options').flush(options);
    await harness.navigateByUrl('/academic-structure', ContextSwitchComponent);
    expect(router.url).toBe('/context-switch');
    harness.detectChanges();
    [...harness.routeNativeElement!.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Cancelar')!.click();
    http.expectOne(authUrl + '/context-options').flush(options);
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(router.url).toBe('/users');
    loadedPeople('source');
    http.expectNone(authUrl + '/sessions/current');
  });

  it('AC-R12-003-02: cancel cannot re-enter a context removed from the authoritative options', async () => {
    seed();
    const harness = await RouterTestingHarness.create();
    const selector = await harness.navigateByUrl('/context-switch', ContextSwitchComponent);
    http.expectOne(authUrl + '/context-options').flush(options);
    selector.transition.cancel();
    http.expectOne(authUrl + '/context-options').flush({ data: [options.data[1]] });
    await harness.fixture.whenStable();
    expect(router.url).toBe('/context-switch');
    expect(selector.transition.phase()).toBe('selecting');
    expect(selector.transition.options()).toEqual([options.data[1]]);
    expect(selector.transition.origin()).toBeNull();
    expect(auth.getToken()).toBeNull();
    http.expectNone(authUrl + '/sessions/refresh');
  });

  it('AC-R12-003-03: unknown survives URL/login navigation and only the known receipt opens the destination', async () => {
    seed();
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/context-switch', ContextSwitchComponent);
    choose(harness);
    const expiresAt = new Date(Date.now() + 90_000).toISOString();
    http.expectOne(operations).flush({
      operationId: 'test-operation', state: 'prepared', destination,
      proof: 'synthetic-proof', expiresAt, authExpiresAt: expiresAt,
    });
    http.expectOne(operation + '/confirm').error(new ProgressEvent('error'));
    const selector = await harness.navigateByUrl('/login', ContextSwitchComponent);
    expect(router.url).toBe('/context-switch');
    await harness.navigateByUrl('/lessons', ContextSwitchComponent);
    http.expectNone(authUrl + '/sessions/refresh');
    http.expectNone(operation + '/confirm');
    http.expectNone(operation);
    expect(auth.context()).toBeNull();
    expect(harness.fixture.nativeElement.querySelector(
      'app-sidebar, app-header, .area-announcement, #main-content',
    )).toBeNull();
    selector.transition.recover();
    http.expectOne(operation).flush({
      operationId: 'test-operation', state: 'committed', destination, expiresAt,
      committedAt: new Date().toISOString(),
    });
    expect(selector.transition.phase()).toBe('committed');
    expect(auth.getToken()).toBeNull();
    http.expectNone(operation + '/session');
    selector.transition.resume();
    http.expectOne({ method: 'POST', url: operation + '/session' }).flush({
      operationId: 'test-operation', state: 'committed', destination, expiresAt,
      committedAt: new Date().toISOString(), refreshSlot: destinationSlot,
      session: { accessToken: 'destination', expiresIn: 70, context: destination, authExpiresAt: expiresAt },
    });
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(router.url).toBe('/profile');
    loadedPeople('destination');
  });

  it('FEAT-017 AC-002 marks the canonical link through aliases and announces arrival outside the menu', async () => {
    seed();
    const harness = await RouterTestingHarness.create('/pessoas');
    loadedPeople('source');
    harness.detectChanges();
    await harness.fixture.whenStable();
    const activeLink = () => harness.routeNativeElement!.querySelector('nav [aria-current=page]');
    const announcement = () => harness.routeNativeElement!.querySelector('[role=status]')?.textContent;

    expect(router.url).toBe('/users');
    expect(activeLink()?.getAttribute('href')).toBe('/users');
    expect(activeLink()?.classList.contains('active')).toBeTrue();
    expect(announcement()).toContain('Pessoas e vínculos');

    const shell = harness.routeNativeElement!;
    const main = shell.querySelector<HTMLElement>('main')!;
    shell.querySelector<HTMLAnchorElement>('a[href="#main-content"]')!.click();
    expect(main.ownerDocument.activeElement).toBe(main);
    expect(router.url).toBe('/users');

    await harness.navigateByUrl('/perfil?source=alias');
    loadedPeople('source');
    harness.detectChanges();
    await harness.fixture.whenStable();

    expect(router.url).toBe('/profile?source=alias');
    expect(activeLink()?.getAttribute('href')).toBe('/profile');
    expect(harness.routeNativeElement!.querySelectorAll('nav [aria-current]')).toHaveSize(1);
    expect(announcement()).toContain('Meu perfil');
    expect(main.ownerDocument.activeElement).toBe(main);
  });

  it('FEAT-017 sends focus to the destination content after compact menu activation', async () => {
    const matchMedia = window.matchMedia.bind(window);
    spyOn(window, 'matchMedia').and.callFake((query) => {
      const result = matchMedia(query);
      if (query === '(max-width: 48rem)') Object.defineProperty(result, 'matches', { value: true });
      return result;
    });
    seed();
    const harness = await RouterTestingHarness.create('/profile');
    loadedPeople('source');
    harness.detectChanges();

    const shell = harness.routeNativeElement!;
    const main = shell.querySelector<HTMLElement>('main')!;
    const toggle = shell.querySelector<HTMLButtonElement>('.side-brand')!;
    const link = shell.querySelector<HTMLAnchorElement>('nav a[href="/users"]')!;

    toggle.click();
    harness.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    link.focus();
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    harness.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(router.url).toBe('/profile');

    link.click();
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    loadedPeople('source');
    harness.detectChanges();

    expect(router.url).toBe('/users');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(shell.ownerDocument.activeElement).toBe(main);
  });

  it('FEAT-017 AC-002 suppresses origin presentation throughout pending confirmation and shows only the committed destination', async () => {
    seed();
    const harness = await RouterTestingHarness.create('/users');
    loadedPeople('source');
    harness.detectChanges();
    const root = harness.fixture.nativeElement as HTMLElement;
    expect(root.querySelector('app-context-badge')?.textContent).toContain('school-a');
    const selector = await harness.navigateByUrl('/context-switch', ContextSwitchComponent);
    choose(harness);

    const expiresAt = new Date(Date.now() + 90_000).toISOString();
    http.expectOne(operations).flush({
      operationId: 'test-operation', state: 'prepared', destination,
      proof: 'synthetic-proof', expiresAt, authExpiresAt: expiresAt,
    });
    const confirm = http.expectOne(operation + '/confirm');
    expect(confirm.request.method).toBe('POST');
    expect(confirm.request.body).toBeNull();
    expect(confirm.request.headers.get('Authorization')).toBe('Bearer source');
    expect(confirm.request.headers.get('X-Context-Transition-Proof')).toBe('synthetic-proof');
    expect(selector.transition.phase()).toBe('submitting');
    await harness.navigateByUrl('/perfil', ContextSwitchComponent);
    expect(auth.context()).toBeNull();
    expect(root.querySelector('app-sidebar, app-header, .area-announcement, #main-content')).toBeNull();
    http.expectNone(operation);

    confirm.flush({
      operationId: 'test-operation', state: 'committed', destination, expiresAt,
      committedAt: new Date().toISOString(), refreshSlot: destinationSlot,
      session: { accessToken: 'destination', expiresIn: 70, context: destination, authExpiresAt: expiresAt },
    });
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    loadedPeople('destination');
    harness.detectChanges();
    await harness.fixture.whenStable();
    expect(router.url).toBe('/profile');
    expect(root.querySelector('app-context-badge')?.textContent).toContain('school-b · Professor');
    expect(root.querySelector('nav a[href="/users"]')).toBeNull();
    expect(root.querySelector('nav [aria-current=page]')?.getAttribute('href')).toBe('/profile');
    http.expectNone(operation);
  });

  it('FEAT-017 AC-002 shows the origin again only after a refused change is revalidated', async () => {
    seed();
    const harness = await RouterTestingHarness.create('/pessoas');
    loadedPeople('source');
    const selector = await harness.navigateByUrl('/context-switch', ContextSwitchComponent);
    choose(harness);
    http.expectOne(operations).flush({
      statusCode: 403, code: 'CONTEXT_UNAVAILABLE', message: 'Destino não autorizado.',
    }, { status: 403, statusText: 'Forbidden' });
    http.expectOne(authUrl + '/context-options').flush({ data: [options.data[0]] });
    expect(auth.context()).toBeNull();
    expect(harness.fixture.nativeElement.querySelector('app-layout')).toBeNull();

    selector.transition.cancel();
    const revalidate = http.expectOne(authUrl + '/context-options');
    expect(auth.context()).toBeNull();
    revalidate.flush({ data: [options.data[0]] });
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    loadedPeople('source');
    expect(router.url).toBe('/users');
    expect(harness.routeNativeElement!.querySelector('app-context-badge')?.textContent).toContain('school-a');
  });

  it('FEAT-017 AC-002 removes expired shell, then a fresh login rebuilds the menu for another role', async () => {
    seed();
    const harness = await RouterTestingHarness.create('/pessoas');
    loadedPeople('source');
    const root = harness.fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLAnchorElement>('nav a[href="/users"]')!.focus();
    auth.expire();
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(router.url).toBe('/login');
    expect(root.querySelector('app-sidebar, app-header, .area-announcement, #main-content')).toBeNull();
    expect(auth.context()).toBeNull();

    const login = harness.routeDebugElement!.componentInstance as LoginComponent;
    login.credentials.setValue({ email: 'teacher@example.test', password: 'synthetic-password' });
    login.discover();
    http.expectOne(authUrl + '/context-options').flush({ data: [options.data[1]] });
    http.expectOne(authUrl + '/sessions').flush({
      accessToken: 'destination', expiresIn: 900, context: destination,
    });
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    loadedPeople('destination');
    await harness.navigateByUrl('/perfil');
    expect(router.url).toBe('/profile');
    expect(root.querySelector('nav a[href="/users"]')).toBeNull();
    expect(root.querySelector('nav a[href="/eventos"]')).not.toBeNull();
    expect(root.querySelector('nav [aria-current=page]')?.getAttribute('href')).toBe('/profile');
    expect(root.querySelector('app-context-badge')?.textContent).toContain('school-b · Professor');
  });

  it('public onboarding entry and its explicit login destination preserve the authenticated context', async () => {
    seed();
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/register', RegisterTenantComponent);
    await router.navigate(['/login'], { state: { registrationComplete: true } });
    expect(harness.routeDebugElement?.componentInstance).toBeInstanceOf(LoginComponent);
    expect(auth.context()).toEqual(source);
    http.expectNone(authUrl + '/sessions/refresh');
  });
});
