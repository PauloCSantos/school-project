import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { Observable, map } from 'rxjs';
import { LoginDiscoverRequest, LoginSessionRequest } from './login.request';
import { LoginDiscoverResponse, LoginSessionResponse } from './login.response';
import { SKIP_AUTH } from '../../../core/interceptors/auth.interceptor';

@Injectable({ providedIn: 'root' })
export class LoginService {
  private readonly path = '/api/v1/auth';
  private readonly http = inject(HttpClient);

  discoverTenants(payload: LoginDiscoverRequest): Observable<LoginDiscoverResponse> {
    return this.http.post<LoginDiscoverResponse>(this.path + '/context-options', payload, {
      context: new HttpContext().set(SKIP_AUTH, true),
      credentials: 'omit',
    });
  }

  createSession(payload: LoginSessionRequest): Observable<LoginSessionResponse> {
    return this.http.post<LoginSessionResponse>(this.path + '/sessions', payload, {
      context: new HttpContext().set(SKIP_AUTH, true),
      withCredentials: true,
    }).pipe(map((session) => {
      if (!session?.accessToken || !session.refreshSlot ||
        !(Date.parse(session.authExpiresAt ?? '') > Date.now()) ||
        session.context?.organizationId !== payload.organizationId ||
        session.context?.role !== payload.role) {
        throw new Error('A resposta de sessão não corresponde ao vínculo solicitado.');
      }
      return session;
    }));
  }
}
