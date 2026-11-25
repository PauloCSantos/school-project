import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { map } from 'rxjs';
import { ContextTransitionService } from '../services/context-transition.service';

export const contextTransitionGuard: CanActivateFn = () => {
  const transition = inject(ContextTransitionService);
  const router = inject(Router);
  return transition.enter().pipe(map((allowed) => allowed || router.createUrlTree(['/login'])));
};
