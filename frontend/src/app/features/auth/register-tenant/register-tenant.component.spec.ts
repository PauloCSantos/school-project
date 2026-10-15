import { TestBed, ComponentFixture } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { RegisterTenantComponent } from './register-tenant.component';
import { TenantService } from './register-tenant.service';
import { RegisterTenantResponse } from './register-tenant.response';

describe('RegisterTenantComponent', () => {
  let fixture: ComponentFixture<RegisterTenantComponent>;
  let component: RegisterTenantComponent;
  let response: Subject<RegisterTenantResponse>;
  let service: jasmine.SpyObj<TenantService>;
  let router: Router;

  beforeEach(async () => {
    response = new Subject();
    service = jasmine.createSpyObj('TenantService', ['registerTenant']);
    service.registerTenant.and.returnValue(response);
    await TestBed.configureTestingModule({
      imports: [RegisterTenantComponent],
      providers: [{ provide: TenantService, useValue: service }, provideRouter([])],
    }).compileComponents();
    router = TestBed.inject(Router);
    spyOn(router, 'navigate').and.returnValue(Promise.resolve(true));
    fixture = TestBed.createComponent(RegisterTenantComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  function fillValidForm() {
    component.form.setValue({
      email: 'master@example.com',
      cnpj: '12.345.678/0001-90',
      password: 'password123',
      confirmPassword: 'password123',
    });
  }

  describe('PRD', () => {
    it('AC-FR-001-02: invalid form never sends a creation', () => {
      component.submit();
      expect(service.registerTenant).not.toHaveBeenCalled();
      expect(component.form.touched).toBeTrue();
      expect(component.loading()).toBeFalse();
    });

    it('AC-FR-001-01: sends canonical CNPJ and master, excluding confirmation', () => {
      fillValidForm();
      component.submit();
      expect(service.registerTenant).toHaveBeenCalledOnceWith({
        email: 'master@example.com',
        cnpj: '12345678000190',
        password: 'password123',
        role: 'master',
      });
      expect(component.loading()).toBeTrue();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('input').matches(':disabled')).toBeTrue();
    });

    it('AC-FR-001-01: success navigates to login with context and completes loading', () => {
      fillValidForm();
      component.submit();
      response.next({ email: 'master@example.com', masterId: 'organization-id' });
      response.complete();
      expect(router.navigate).toHaveBeenCalledOnceWith(['/login'], {
        state: {
          email: 'master@example.com',
          masterId: 'organization-id',
          registrationComplete: true,
        },
      });
      expect(component.loading()).toBeFalse();
      expect(component.apiError()).toBeNull();
    });
  });

  describe('EDGE CASES', () => {
    it('AC-FR-001-02: rejects invalid email, short CNPJ/password and mismatched confirmation', () => {
      fillValidForm();
      for (const change of [
        { email: 'invalid' },
        { cnpj: '123' },
        { cnpj: '11111111111111' },
        { password: 'short', confirmPassword: 'short' },
        { confirmPassword: 'different' },
      ]) {
        fillValidForm();
        component.form.patchValue(change);
        component.submit();
        expect(service.registerTenant).not.toHaveBeenCalled();
      }
    });

    it('AC-FR-001-02: shows a fallback message for an unknown error without navigation', () => {
      fillValidForm();
      component.submit();
      response.error({});
      expect(component.apiError()).toBeTruthy();
      expect(router.navigate).not.toHaveBeenCalled();
      expect(component.apiSuccess()).toBeNull();
      expect(component.outcomeUnknown()).toBeTrue();
      component.submit();
      expect(service.registerTenant).toHaveBeenCalledTimes(1);
    });
  });

  describe('REGRESSION', () => {
    it('AC-FR-001-02: clears loading on error and permits an explicit retry', () => {
      fillValidForm();
      component.submit();
      response.error(
        new HttpErrorResponse({ status: 409, error: { message: 'CNPJ already in use' } }),
      );
      fixture.detectChanges();
      expect(component.loading()).toBeFalse();
      expect(component.apiError()).toBe('CNPJ already in use');
      expect(fixture.nativeElement.querySelector('button[type="submit"]').disabled).toBeFalse();
      expect(router.navigate).not.toHaveBeenCalled();
      response = new Subject();
      service.registerTenant.and.returnValue(response);
      component.form.patchValue({ cnpj: '98765432000110' });
      component.submit();
      expect(service.registerTenant).toHaveBeenCalledTimes(2);
      expect(component.apiError()).toBeNull();
      expect(component.loading()).toBeTrue();
    });

    it('AC-FR-001-02: ignores another submit while creation is in flight', () => {
      fillValidForm();
      component.submit();
      component.submit();
      expect(service.registerTenant).toHaveBeenCalledTimes(1);
    });
  });
});
