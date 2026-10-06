import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { TenantService } from './register-tenant.service';
import { AuthService } from '../../../core/services/auth.service';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import { baseUrlInterceptor } from '../../../core/interceptors/base-url.interceptor';
import { authInterceptor } from '../../../core/interceptors/auth.interceptor';

const base = 'http://localhost:3003';
describe('Public registration REGRESSION', () => {
  it('sends registration without restoring a session after an anonymous visit', () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([baseUrlInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
      ],
    });
    const router = TestBed.inject(Router);
    spyOn(router, 'navigate').and.returnValue(Promise.resolve(true));
    const auth = TestBed.inject(AuthService);
    auth.expire();
    const http = TestBed.inject(HttpTestingController);
    const data = {
      email: 'public@example.test',
      password: 'Password123!',
      cnpj: '12345678000190',
      role: 'master' as const,
    };
    let received = false;
    TestBed.inject(TenantService)
      .registerTenant(data)
      .subscribe({ next: () => (received = true), error: () => {} });
    http.expectNone(base + '/api/v1/auth/sessions/refresh');
    const req = http.expectOne(base + '/registerTenant');
    expect(req.request.body).toEqual(data);
    expect(req.request.headers.has('Authorization')).toBeFalse();
    req.flush({ email: data.email, masterId: 'organization-id' });
    expect(received).toBeTrue();
    http.verify();
  });
});
