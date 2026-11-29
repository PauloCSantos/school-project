import { Routes } from '@angular/router';
import { provideUsersFeature } from '../users.providers';

export const usersRoutes: Routes = [
  {
    path: '',
    providers: [provideUsersFeature()],
    loadComponent: () => import('../pages/people/people.component').then((m) => m.PeopleComponent),
    // canActivate/canMatch podem entrar aqui (item #4 do seu relatório)
  },
];
