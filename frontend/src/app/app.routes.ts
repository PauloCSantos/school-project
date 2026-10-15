import { sessionGuard } from './core/guards/session.guard';
import { Routes } from '@angular/router';
import { MainLayoutComponent } from './features/auth/main-layout/main-layout.component';
import { LoginComponent } from './features/auth/login/login.component';
import { AppLayoutComponent } from './core/layout/app-layout/layout.component';
import { loginRedirectGuard } from './core/guards/login-redirect.guard';
import { provideUsersFeature } from './features/users/users.providers';

export const routes: Routes = [
  {
    path: 'register',
    data: { publicRegistration: true },
    loadComponent: () =>
      import('./features/auth/register-tenant/register-tenant.component').then(
        (m) => m.RegisterTenantComponent,
      ),
    canActivate: [loginRedirectGuard],
  },
  { path: 'login', component: LoginComponent, canActivate: [loginRedirectGuard] },
  {
    path: '',
    component: AppLayoutComponent,
    canActivate: [sessionGuard],
    children: [
      {
        path: 'profile',
        data: { own: true },
        loadComponent: () =>
          import('./features/users/pages/people/people.component').then((m) => m.PeopleComponent),
      },
      { path: 'perfil', redirectTo: 'profile', pathMatch: 'full' },
      { path: 'pessoas', redirectTo: 'users', pathMatch: 'full' },
      { path: '', pathMatch: 'full', redirectTo: 'profile' },
      {
        path: 'users',
        loadChildren: () => import('./features/users/feature').then((m) => m.usersRoutes),
      },
    ],
  },
  { path: '**', redirectTo: 'login' },
];
