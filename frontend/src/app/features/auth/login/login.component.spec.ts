import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { LoginComponent } from './login.component';
import { LoginService } from './login.service';
import { AuthService, SessionResponse } from '../../../core/services/auth.service';
import { ApiError } from '../../../core/interceptors/api-error.interceptor';
import { TenantOption } from './login.response';
describe('FEAT-002 LoginComponent', () => {
  let component: LoginComponent,
    discovery: Subject<{ data: TenantOption[] }>,
    creation: Subject<SessionResponse>;
  let service: { discoverTenants: jasmine.Spy; createSession: jasmine.Spy },
    auth: { setSession: jasmine.Spy; message: () => null; contextChanged: Subject<void> };
  beforeEach(() => {
    discovery = new Subject();
    creation = new Subject();
    service = {
      discoverTenants: jasmine.createSpy().and.returnValue(discovery),
      createSession: jasmine.createSpy().and.returnValue(creation),
    };
    auth = {
      setSession: jasmine.createSpy(),
      message: () => null,
      contextChanged: new Subject<void>(),
    };
    TestBed.configureTestingModule({
      imports: [LoginComponent],
      providers: [
        provideRouter([]),
        { provide: LoginService, useValue: service },
        { provide: AuthService, useValue: auth },
      ],
    });
    component = TestBed.createComponent(LoginComponent).componentInstance;
    component.credentials.setValue({ email: 'user@example.com', password: 'password123' });
  });
  describe('PRD', () => {
    it('AC-FR-002-01: one eligible context starts a session without an initial role choice', () => {
      component.discover();
      discovery.next({ data: [{ organizationId: 'org-a', roles: ['master'] }] });
      discovery.complete();
      expect(service.discoverTenants).toHaveBeenCalledWith({
        email: 'user@example.com',
        password: 'password123',
      });
      expect(service.createSession).toHaveBeenCalledWith({
        email: 'user@example.com',
        password: 'password123',
        organizationId: 'org-a',
        role: 'master',
        sessionMode: 'slot',
      });
      expect(component.loading()).toBeTrue();
    });
    it('AC-FR-002-02: multiple roles require explicit confirmation', () => {
      component.discover();
      discovery.next({ data: [{ organizationId: 'org-a', roles: ['teacher', 'student'] }] });
      discovery.complete();
      expect(component.step()).toBe('context');
      expect(service.createSession).not.toHaveBeenCalled();
      component.contextForm.patchValue({ role: 'student' });
      component.confirm();
      expect(service.createSession.calls.mostRecent().args[0].role).toBe('student');
    });
    it('AC-FR-002-03: empty options do not manufacture a context or session', () => {
      component.discover();
      discovery.next({ data: [] });
      discovery.complete();
      expect(component.error()).toContain('Nenhum vínculo');
      expect(service.createSession).not.toHaveBeenCalled();
      expect(component.loading()).toBeFalse();
    });
  });
  describe('EDGE CASES', () => {
    it('AC-FR-002-03: failure permits explicit retry and back clears the password', () => {
      component.discover();
      discovery.error(new Error('offline'));
      expect(component.loading()).toBeFalse();
      component.back();
      expect(component.credentials.controls.password.value).toBe('');
      expect(component.options()).toEqual([]);
    });
  });
  it('AC-FR-002-01/03: a successful HTTP status with a parsing failure remains unconfirmed', () => {
    component.discover();
    discovery.next({ data: [{ organizationId: 'org-a', roles: ['master'] }] });
    discovery.complete();
    creation.error(
      new ApiError({
        statusCode: 201,
        body: { code: 'UNKNOWN_ERROR', message: 'JSON parse failure' },
      }),
    );
    expect(component.outcomeUnknown()).toBeTrue();
    expect(auth.setSession).not.toHaveBeenCalled();
    component.discover();
    expect(service.createSession).toHaveBeenCalledTimes(1);
  });
});
