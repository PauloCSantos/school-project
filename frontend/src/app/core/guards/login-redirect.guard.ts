import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { map } from 'rxjs';
import { AuthService } from '../services/auth.service';
import { ContextReturnService } from '../services/context-return.service';
export const loginRedirectGuard: CanActivateFn = (route) => {
  const auth = inject(AuthService),
    router = inject(Router);
  const state = router.currentNavigation()?.extras.state;
  // Registration and its return to sign-in stay public regardless of stored credentials.
  if (
    route.data['publicRegistration'] ||
    state?.['registrationComplete'] ||
    state?.['registrationUnknown']
  )
    return true;
  if (auth.transitioning() || inject(ContextReturnService).suspended()) {
    return router.createUrlTree(['/context-switch']);
  }
  return auth.ensureSession().pipe(
    map((ok) => {
      if (!ok) return auth.transitioning() ? router.createUrlTree(['/context-switch']) : true;
      const manager = ['master', 'administrator'].includes(auth.context()?.role ?? '');
      return router.createUrlTree([manager ? '/users' : '/profile']);
    }),
  );
};
