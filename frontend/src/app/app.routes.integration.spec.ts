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
import { API_BASE_URL } from './core/tokens/api-base-url.token';
import { ContextSwitchComponent } from './features/auth/context-switch/context-switch.component';
import { LoginComponent } from './features/auth/login/login.component';
import { RegisterTenantComponent } from './features/auth/register-tenant/register-tenant.component';

const base = 'http://localhost:3003';
const api = base + '/api/v1';
const authUrl = api + '/auth';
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
    TestBed.configureTestingModule({ providers: [
      provideRouter(routes),
      provideHttpClient(withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor])),
      provideHttpClientTesting(),
      { provide: API_BASE_URL, useValue: base },
    ] });
    auth = TestBed.inject(AuthService);
    router = TestBed.inject(Router);
    http = TestBed.inject(HttpTestingController);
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
    root.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].click();
    harness.detectChanges();
    [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Trocar contexto')!.click();
  }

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
    expect(router.url).toBe('/login');
    expect(auth.getToken()).toBeNull();
    http.expectNone(authUrl + '/sessions/refresh');
  });

  it('AC-R12-003-03: unknown survives URL/login navigation and only the known receipt opens the destination', async () => {
    seed();
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/context-switch', ContextSwitchComponent);
    choose(harness);
    const expiresAt = new Date(Date.now() + 90_000).toISOString();
    const operations = authUrl + '/context-transitions';
    const operation = operations + '/test-operation';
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
    selector.transition.recover();
    http.expectOne(operation).flush({
      operationId: 'test-operation', state: 'committed', destination, expiresAt,
      session: { accessToken: 'destination', expiresIn: 70, context: destination, authExpiresAt: expiresAt },
    });
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(router.url).toBe('/profile');
    loadedPeople('destination');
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
