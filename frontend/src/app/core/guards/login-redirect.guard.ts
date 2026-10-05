import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { map } from 'rxjs';
import { AuthService } from '../services/auth.service';
export const loginRedirectGuard: CanActivateFn = () => {
  const auth = inject(AuthService),
    router = inject(Router);
  return auth.ensureSession().pipe(map((ok) => (ok ? router.createUrlTree(['/users']) : true)));
};
