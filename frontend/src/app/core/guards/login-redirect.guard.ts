import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { map } from 'rxjs';
import { AuthService } from '../services/auth.service';
export const loginRedirectGuard: CanActivateFn = (route) => {
  const auth = inject(AuthService),
    router = inject(Router);
  // Onboarding and its success destination stay public even with an existing session.
  if (
    route.data['publicRegistration'] ||
    router.currentNavigation()?.extras.state?.['registrationComplete']
  )
    return true;
  return auth.ensureSession().pipe(map((ok) => (ok ? router.createUrlTree(['/users']) : true)));
};
