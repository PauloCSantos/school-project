import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { GuardsCheckStart, Router, provideRouter } from '@angular/router';
import { filter, firstValueFrom } from 'rxjs';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from './app.routes';
import { apiErrorInterceptor } from './core/interceptors/api-error.interceptor';
import { authInterceptor } from './core/interceptors/auth.interceptor';
import { baseUrlInterceptor } from './core/interceptors/base-url.interceptor';
import { AuthService, SessionResponse } from './core/services/auth.service';
import { clearBrowserSessionFixture, synchronousSessionLocks } from './core/services/session-lock.testing';
import { ThemeService } from './core/services/theme.service';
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
  let previousTheme: string | null;
  let previousPreference: string | null;
  beforeEach(() => {
    clearBrowserSessionFixture(base);
    previousTheme = document.documentElement.getAttribute('data-theme');
    previousPreference = localStorage.getItem('schoolproject.theme');
    TestBed.configureTestingModule({ providers: [
      provideRouter(routes),
      provideHttpClient(withXhr(), withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor])),
      provideHttpClientTesting(),
      { provide: API_BASE_URL, useValue: base },
      synchronousSessionLocks,
    ] });
    auth = TestBed.inject(AuthService);
    router = TestBed.inject(Router);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    clearBrowserSessionFixture(base);
    if (previousTheme === null) document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', previousTheme);
    if (previousPreference === null) localStorage.removeItem('schoolproject.theme');
    else localStorage.setItem('schoolproject.theme', previousPreference);
  });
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
    root.querySelector<HTMLInputElement>('input[type=radio]')!.click();
    harness.detectChanges();
    [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Trocar contexto')!.click();
  }

  const toggleTheme = (harness: RouterTestingHarness) =>
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('app-theme-toggle button')!;

  it('FEAT-024: preserves public form values and the theme preference across entry routes', async () => {
    auth.logout().subscribe();
    const theme = TestBed.inject(ThemeService);
    theme.setPreference(null);
    const systemDark = matchMedia('(prefers-color-scheme: dark)').matches;
    const preferred = systemDark ? 'light' : 'dark';
    const harness = await RouterTestingHarness.create('/login');
    const field = harness.routeNativeElement!.querySelector<HTMLInputElement>('#email')!;
    field.value = 'entrada@example.test';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    const toggle = toggleTheme(harness);
    expect(toggle.textContent?.trim()).toBe(systemDark ? 'Modo escuro' : 'Modo claro');
    toggle.focus();
    toggle.click();
    harness.detectChanges();
    expect(document.documentElement.dataset['theme']).toBe(preferred);
    expect(document.activeElement).toBe(toggle);
    expect(router.url).toBe('/login');
    expect(field.value).toBe('entrada@example.test');

    await harness.navigateByUrl('/register', RegisterTenantComponent);
    expect(toggleTheme(harness).textContent?.trim()).toBe(preferred === 'dark' ? 'Modo escuro' : 'Modo claro');
    await harness.navigateByUrl('/primeiro-acesso', AssistedFirstAccessComponent);
    const firstAccessTheme = toggleTheme(harness);
    const description = document.getElementById(firstAccessTheme.getAttribute('aria-describedby')!);
    expect(description?.textContent?.trim()).toBe(
      preferred === 'dark' ? 'Alternar para o modo claro' : 'Alternar para o modo escuro',
    );
    expect(localStorage.getItem('schoolproject.theme')).toBe(preferred);
    expect(auth.context()).toBeNull();
  });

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
    harness.detectChanges();
    const destinationOption = harness.routeNativeElement!.querySelector<HTMLInputElement>('input[type=radio]')!;
    destinationOption.click();
    harness.detectChanges();
    const currentTheme = document.documentElement.dataset['theme'];
    const switchingToggle = toggleTheme(harness);
    switchingToggle.focus();
    switchingToggle.click();
    harness.detectChanges();
    expect(document.documentElement.dataset['theme']).not.toBe(currentTheme);
    expect(document.activeElement).toBe(switchingToggle);
    expect(destinationOption.checked).toBeTrue();
    expect(router.url).toBe('/context-switch');
    expect(auth.context()).toBeNull();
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

  async function openSelectorFrom(harness: RouterTestingHarness): Promise<ContextSwitchComponent> {
    const header = harness.routeNativeElement!.querySelector('app-header')!;
    header.querySelector<HTMLButtonElement>('.user-menu__btn')!.click();
    harness.detectChanges();
    [...header.querySelectorAll<HTMLButtonElement>('[role=menuitem]')]
      .find((button) => button.textContent?.trim() === 'Trocar contexto')!.click();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(router.url).toBe('/context-switch');
    return harness.routeDebugElement!.componentInstance;
  }

  function confirmDestination(): void {
    const expiresAt = new Date(Date.now() + 90_000).toISOString();
    http.expectOne(operations).flush({
      operationId: 'test-operation', state: 'prepared', destination,
      proof: 'synthetic-proof', expiresAt, authExpiresAt: expiresAt,
    });
    http.expectOne(operation + '/confirm').flush({
      operationId: 'test-operation', state: 'committed', destination, expiresAt,
      committedAt: new Date().toISOString(), refreshSlot: destinationSlot,
      session: { accessToken: 'destination', expiresIn: 70, context: destination, authExpiresAt: expiresAt },
    });
  }

  function destinationOptions(): void {
    const lookup = http.expectOne(authUrl + '/context-options');
    expect(lookup.request.headers.get('X-Context-Refresh-Slot')).toBe(destinationSlot);
    lookup.flush({ ...options, originStatus: 'eligible' });
  }

  function eventRequest(size: string | null) {
    return http.expectOne((request) => request.url === api + '/events' &&
      (size ? request.params.get('page[size]') === size : request.params.get('page[size]') !== '1'));
  }

  for (const status of [401, 503]) {
    it(`FEAT-018 AC-002 handles HTTP ${status} when cancelling from Eventos`, async () => {
      seed();
      const harness = await RouterTestingHarness.create('/eventos');
      eventRequest(null).flush(page);
      http.expectOne((request) => request.url === api + '/memberships').flush(page);
      const selector = await openSelectorFrom(harness);
      http.expectOne(authUrl + '/context-options').flush(options);
      selector.transition.cancel();
      http.expectOne(authUrl + '/context-options').flush({}, { status, statusText: 'Failure' });
      harness.detectChanges();
      await harness.fixture.whenStable();
      if (status === 401) {
        expect(router.url).toBe('/login');
        expect(auth.context()).toBeNull();
        return;
      }
      expect(router.url).toBe('/context-switch');
      expect(auth.context()).toBeNull();
      expect(harness.fixture.nativeElement.querySelector('app-sidebar')).toBeNull();
      expect(selector.transition.phase()).toBe('revalidating');
      selector.transition.retryRevalidation();
      http.expectOne(authUrl + '/context-options').flush(options);
      harness.detectChanges();
      await harness.fixture.whenStable();
      harness.detectChanges();
      expect(router.url).toBe('/eventos');
      const freshRead = eventRequest(null);
      expect(freshRead.request.headers.get('Authorization')).toBe('Bearer source');
      freshRead.flush(page);
      http.expectOne((request) => request.url === api + '/memberships').flush(page);
    });
  }

  for (const retryStatus of [200, 403]) {
    it(`FEAT-018 AC-002 preserves the confirmed context through a route retry returning ${retryStatus}`, async () => {
      seed();
      const harness = await RouterTestingHarness.create('/eventos');
      eventRequest(null).flush(page);
      http.expectOne((request) => request.url === api + '/memberships').flush(page);
      const selector = await openSelectorFrom(harness);
      choose(harness);
      confirmDestination();
      harness.detectChanges();
      destinationOptions();
      const read = eventRequest('1');
      expect(read.request.headers.get('Authorization')).toBe('Bearer destination');
      const membershipRead = http.expectOne((request) => request.url === api + '/memberships'
        && request.params.get('page[size]') === '1');
      read.flush({}, { status: 503, statusText: 'Unavailable' });
      expect(membershipRead.cancelled).toBeTrue();
      harness.detectChanges();
      expect(selector.routeState()).toBe('retry');
      expect(router.url).toBe('/context-switch');
      expect(auth.context()).toEqual(destination);
      expect(harness.fixture.nativeElement.querySelector('app-sidebar, app-events')).toBeNull();
      await harness.navigateByUrl('/profile', ContextSwitchComponent);
      http.expectNone((request) => request.url === api + '/people');

      selector.verifyRoute();
      selector.verifyRoute();
      destinationOptions();
      const retry = eventRequest('1');
      expect(retry.request.headers.get('Authorization')).toBe('Bearer destination');
      const membershipProbe = http.expectOne((request) => request.url === api + '/memberships'
        && request.params.get('page[size]') === '1');
      expect(membershipProbe.request.headers.get('Authorization')).toBe('Bearer destination');
      if (retryStatus === 403) {
        retry.flush({}, { status: 403, statusText: 'Forbidden' });
        expect(membershipProbe.cancelled).toBeTrue();
      } else {
        retry.flush(page);
        membershipProbe.flush(page);
      }
      harness.detectChanges();
      await harness.fixture.whenStable();
      harness.detectChanges();
      if (retryStatus === 403) {
        expect(router.url).toBe('/profile');
        expect(harness.routeNativeElement!.querySelector('.area-announcement')?.textContent)
          .toContain('A área anterior está fora do escopo deste vínculo. Área atual: Meu perfil');
        loadedPeople('destination');
      } else {
        expect(router.url).toBe('/eventos');
        const freshRead = eventRequest(null);
        expect(freshRead.request.headers.get('Authorization')).toBe('Bearer destination');
        freshRead.flush(page);
        http.expectOne((request) => request.url === api + '/memberships').flush(page);
      }
    });
  }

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

  for (const refusal of ['confirmação direta', 'recibo rejeitado']) {
    it(`FEAT-018 mantém a origem inelegível fora do seletor após ${refusal}`, async () => {
      const sourceSlot = '5cea7bae-a755-46cf-aa89-2d7b19fec535';
      const expiresAt = new Date(Date.now() + 90_000).toISOString();
      auth.setSession({ accessToken: 'source', expiresIn: 90, context: source, refreshSlot: sourceSlot, authExpiresAt: expiresAt });
      const harness = await RouterTestingHarness.create('/users');
      loadedPeople('source');
      const selector = await openSelectorFrom(harness);
      choose(harness);
      http.expectOne(operations).flush({
        operationId: 'test-operation', state: 'prepared', destination,
        proof: 'synthetic-proof', expiresAt, authExpiresAt: expiresAt,
      });
      const confirm = http.expectOne(operation + '/confirm');
      expect(confirm.request.headers.get('X-Context-Refresh-Slot')).toBe(sourceSlot);
      const error = { code: 'FORBIDDEN', message: 'Destino indisponível.', requestId: 'synthetic-request' };
      if (refusal === 'confirmação direta') {
        confirm.flush({ error }, { status: 403, statusText: 'Forbidden' });
        http.expectNone(operation);
      } else {
        confirm.error(new ProgressEvent('error'));
        selector.transition.recover();
        const receipt = http.expectOne(operation);
        expect(receipt.request.credentials).toBe('omit');
        receipt.flush({ operationId: 'test-operation', state: 'rejected', destination, expiresAt, error });
      }
      const optionsLookup = http.expectOne(authUrl + '/context-options');
      expect(optionsLookup.request.headers.get('X-Context-Refresh-Slot')).toBe(sourceSlot);
      expect(optionsLookup.request.headers.has('Authorization')).toBeFalse();
      const alternatives = refusal === 'confirmação direta' ? [options.data[1]] : [];
      optionsLookup.flush({ data: alternatives, originStatus: 'ineligible' });
      harness.detectChanges();
      await harness.fixture.whenStable();
      harness.detectChanges();
      const root = harness.fixture.nativeElement as HTMLElement;
      expect(selector.transition.phase()).toBe('selecting');
      expect(selector.transition.origin()).toBeNull();
      expect(auth.context()).toBeNull();
      expect(root.querySelector('app-sidebar, app-header, .origin, [aria-current=page]')).toBeNull();
      expect(root.textContent).not.toContain(source.organizationId);
      expect(root.textContent).not.toContain('Cancelar');
      expect(root.textContent).not.toContain('Master');
      if (alternatives.length) {
        expect(root.querySelector('input[type=radio]')).not.toBeNull();
        const confirm = Array.from(root.querySelectorAll('section > button')).find(
          (button) => button.textContent?.trim() === 'Trocar contexto',
        );
        expect((confirm as HTMLButtonElement | undefined)?.disabled).toBeTrue();
      } else {
        expect(root.querySelector('input[type=radio]')).toBeNull();
        expect(root.textContent).toContain('Nenhum vínculo disponível.');
        expect(root.querySelector('[data-phase-focus]')?.textContent?.trim()).toBe('Sair');
      }
    });
  }

  it('FEAT-018 opens restricted selection after the access token expires while the slot is valid', async () => {
    const now = Date.now();
    const clock = spyOn(Date, 'now').and.returnValue(now);
    const sourceSlot = '5cea7bae-a755-46cf-aa89-2d7b19fec535';
    auth.setSession({
      accessToken: 'source', expiresIn: 60, context: source, refreshSlot: sourceSlot,
      authExpiresAt: new Date(now + 900_000).toISOString(),
    });
    const harness = await RouterTestingHarness.create('/eventos');
    eventRequest(null).flush(page);
    http.expectOne((request) => request.url === api + '/memberships').flush(page);
    clock.and.returnValue(now + 75_000);

    const selector = await openSelectorFrom(harness);
    const lookup = http.expectOne(authUrl + '/context-options');
    expect(lookup.request.headers.get('X-Context-Refresh-Slot')).toBe(sourceSlot);
    expect(lookup.request.headers.has('Authorization')).toBeFalse();
    lookup.flush({ ...options, originStatus: 'eligible' });
    harness.detectChanges();

    expect(router.url).toBe('/context-switch');
    expect(selector.transition.phase()).toBe('selecting');
    expect(selector.transition.origin()).toEqual(source);
    expect(harness.routeNativeElement?.querySelector('input[name=destination]')).not.toBeNull();
    expect(harness.fixture.nativeElement.querySelector('app-sidebar, app-header')).toBeNull();
    http.expectNone(authUrl + '/sessions/refresh');
  });

  it('FEAT-018 renews an expired access token before retrying a confirmed route', async () => {
    const now = Date.now();
    const clock = spyOn(Date, 'now').and.returnValue(now);
    seed();
    const harness = await RouterTestingHarness.create('/eventos');
    eventRequest(null).flush(page);
    http.expectOne((request) => request.url === api + '/memberships').flush(page);
    const selector = await openSelectorFrom(harness);
    choose(harness);
    confirmDestination();
    harness.detectChanges();
    destinationOptions();
    const firstProbe = http.expectOne(req => req.url === api + '/memberships' && req.params.get('page[size]') === '1');
    eventRequest('1').flush({}, { status: 503, statusText: 'Unavailable' });
    expect(firstProbe.cancelled).toBeTrue();
    http.expectNone(api + '/auth/sessions/refresh');
    clock.and.returnValue(now + 75_000);
    for (const status of [0, 429, 500, 503]) {
      selector.verifyRoute();
      const unavailable = http.expectOne(authUrl + '/sessions/refresh');
      expect(unavailable.request.headers.get('X-Context-Refresh-Slot')).toBe(destinationSlot);
      if (status === 0) unavailable.error(new ProgressEvent('error'));
      else unavailable.flush({}, { status, statusText: 'Unavailable' });
      harness.detectChanges();
      expect(router.url).toBe('/context-switch');
      expect(selector.routeState()).toBe('retry');
      expect(auth.context()).toEqual(destination);
      expect(harness.routeNativeElement?.querySelector('app-sidebar, app-header')).toBeNull();
      http.expectNone(authUrl + '/context-options');
    }
    const rotated = '6c7bcaf5-c646-404b-bd09-75f732c7a3c1';
    selector.verifyRoute();
    const refresh = http.expectOne(authUrl + '/sessions/refresh');
    expect(refresh.request.headers.get('X-Context-Refresh-Slot')).toBe(destinationSlot);
    refresh.flush({
      accessToken: 'renewed-destination', expiresIn: 10, context: destination,
      refreshSlot: rotated, authExpiresAt: new Date(now + 90_000).toISOString(),
    });
    const lookup = http.expectOne(authUrl + '/context-options');
    expect(lookup.request.headers.get('X-Context-Refresh-Slot')).toBe(rotated);
    lookup.flush({ ...options, originStatus: 'eligible' });
    const retry = eventRequest('1');
    expect(retry.request.headers.get('Authorization')).toBe('Bearer renewed-destination');
    const renewedProbe = http.expectOne(req => req.url === api + '/memberships' && req.params.get('page[size]') === '1');
    retry.flush({}, { status: 503, statusText: 'Unavailable' });
    expect(renewedProbe.cancelled).toBeTrue();
    expect(selector.routeState()).toBe('retry');
    expect(auth.context()).toEqual(destination);
    expect(router.url).toBe('/context-switch');
  });

  it('FEAT-018 keeps selection authority if the confirmed binding is lost before route verification', async () => {
    seed();
    const harness = await RouterTestingHarness.create('/eventos');
    eventRequest(null).flush(page);
    http.expectOne((request) => request.url === api + '/memberships').flush(page);
    const selector = await openSelectorFrom(harness);
    choose(harness);
    confirmDestination();
    harness.detectChanges();
    const lookup = http.expectOne(authUrl + '/context-options');
    expect(lookup.request.headers.get('X-Context-Refresh-Slot')).toBe(destinationSlot);
    lookup.flush({ data: [options.data[0]], originStatus: 'ineligible' });
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(router.url).toBe('/context-switch');
    expect(auth.context()).toBeNull();
    expect(selector.transition.origin()).toBeNull();
    expect(selector.transition.options()).toEqual([options.data[0]]);
    const root = harness.fixture.nativeElement as HTMLElement;
    expect(root.querySelector('app-sidebar, app-header')).toBeNull();
    expect(root.textContent).not.toContain('school-b');
    expect(root.textContent).not.toContain('Cancelar');
    http.expectNone(api + '/events');
  });

  it('FEAT-018 revalidates the slot if route data rejects the confirmed bearer', async () => {
    seed();
    const harness = await RouterTestingHarness.create('/eventos');
    eventRequest(null).flush(page);
    http.expectOne(request => request.url === api + '/memberships').flush(page);
    const selector = await openSelectorFrom(harness);
    choose(harness);
    confirmDestination();
    harness.detectChanges();
    destinationOptions();
    const membershipProbe = http.expectOne(req => req.url === api + '/memberships' && req.params.get('page[size]') === '1');
    eventRequest('1').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(membershipProbe.cancelled).toBeTrue();
    const lookup = http.expectOne(authUrl + '/context-options');
    expect(lookup.request.headers.get('X-Context-Refresh-Slot')).toBe(destinationSlot);
    lookup.flush({ data: [], originStatus: 'ineligible' });
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(selector.transition.phase()).toBe('selecting');
    expect(selector.transition.origin()).toBeNull();
    expect(harness.routeNativeElement?.textContent).toContain('Nenhum vínculo disponível.');
    expect(router.url).toBe('/context-switch');
    http.expectNone(api + '/events');
  });

  it('FEAT-018 clears the route verification if another tab replaces the selected session', async () => {
    seed();
    const harness = await RouterTestingHarness.create('/eventos');
    eventRequest(null).flush(page);
    http.expectOne((request) => request.url === api + '/memberships').flush(page);
    await openSelectorFrom(harness);
    choose(harness);
    confirmDestination();
    harness.detectChanges();
    const probe = http.expectOne(authUrl + '/context-options');
    const key = 'schoolproject.session:' + new URL(base).href;
    const selected = JSON.parse(localStorage.getItem(key) ?? '{}');
    const replacement = JSON.stringify({ revision: selected.revision + 1, family: crypto.randomUUID() });
    localStorage.setItem(key, replacement);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: replacement }));
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(probe.cancelled).toBeTrue();
    expect(router.url).toBe('/login');
    expect(auth.context()).toBeNull();
    expect(localStorage.getItem(key)).toBe(replacement);
  });

  for (const path of ['/login', '/eventos']) {
    it(`FEAT-018 routes a restricted restoration from ${path} to the selector without exposing a shell`, async () => {
      const harness = await RouterTestingHarness.create();
      const entering = firstValueFrom(router.events.pipe(filter(event => event instanceof GuardsCheckStart)));
      const pending = harness.navigateByUrl(path, ContextSwitchComponent);
      await entering;
      const refresh = http.expectOne(authUrl + '/sessions/refresh');
      expect(refresh.request.body).toEqual({ sessionMode: 'slot' });
      refresh.flush({
        originStatus: 'ineligible',
        refreshSlot: destinationSlot,
        authExpiresAt: new Date(Date.now() + 90_000).toISOString(),
      });
      const selector = await pending;
      const lookup = http.expectOne(authUrl + '/context-options');
      expect(lookup.request.headers.get('X-Context-Refresh-Slot')).toBe(destinationSlot);
      lookup.flush({ data: [], originStatus: 'ineligible' });
      harness.detectChanges();
      expect(router.url).toBe('/context-switch');
      expect(selector.transition.origin()).toBeNull();
      expect(auth.context()).toBeNull();
      expect(harness.fixture.nativeElement.querySelector('app-layout')).toBeNull();
      expect(harness.routeNativeElement?.textContent).not.toContain('Cancelar');
      http.expectNone(api + '/events');
    });
  }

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
    const creation = http.expectOne(authUrl + '/sessions');
    expect(creation.request.body.sessionMode).toBe('slot');
    creation.flush({
      accessToken: 'destination', expiresIn: 900, context: destination,
      refreshSlot: destinationSlot, authExpiresAt: new Date(Date.now() + 900_000).toISOString(),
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
