import { sessionGuard } from './core/guards/session.guard';
import { Routes } from '@angular/router';
import { AppLayoutComponent } from './core/layout/app-layout/layout.component';
import { loginRedirectGuard } from './core/guards/login-redirect.guard';
import { contextTransitionGuard } from './core/guards/context-transition.guard';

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
  {
    path: 'login',
    loadComponent: () =>
      import('./features/auth/login/login.component').then((m) => m.LoginComponent),
    canActivate: [loginRedirectGuard],
  },
  {
    path: 'primeiro-acesso',
    loadComponent: () =>
      import('./features/users/pages/assisted-first-access/assisted-first-access.component').then(
        (m) => m.AssistedFirstAccessComponent,
      ),
  },
  {
    path: 'context-switch',
    canActivate: [contextTransitionGuard],
    loadComponent: () =>
      import('./features/auth/context-switch/context-switch.component').then(
        (m) => m.ContextSwitchComponent,
      ),
  },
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
      {
        path: 'academic-structure',
        loadComponent: () =>
          import('./features/academic-structure/academic-structure.component').then(
            (m) => m.AcademicStructureComponent,
          ),
      },
      {
        path: 'lessons',
        loadComponent: () =>
          import('./features/lessons/lessons.component').then((m) => m.LessonsComponent),
      },
      {
        path: 'schedules',
        loadComponent: () =>
          import('./features/schedules/schedules.component').then((m) => m.SchedulesComponent),
      },
      {
        path: 'academic-records',
        loadComponent: () =>
          import('./features/academic-records/academic-records.component').then(
            (m) => m.AcademicRecordsComponent,
          ),
      },
      {
        path: 'consulta-academica',
        loadComponent: () =>
          import('./features/academic-view/academic-view.component').then(
            (m) => m.AcademicViewComponent,
          ),
      },
      {
        path: 'eventos',
        loadComponent: () =>
          import('./features/events/events.component').then((m) => m.EventsComponent),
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
