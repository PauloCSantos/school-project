import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { map } from 'rxjs';
import { AuthService } from '../services/auth.service';
export const sessionGuard: CanActivateFn = () => {
  const auth = inject(AuthService),
    router = inject(Router);
  if (auth.transitioning()) return router.createUrlTree(['/context-switch']);
  return auth.ensureSession().pipe(map((ok) => ok || router.createUrlTree(['/login'])));
};
