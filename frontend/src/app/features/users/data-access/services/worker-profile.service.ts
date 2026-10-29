import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { WorkerItemResponseDto } from '../dto/worker/list.response';
import { ListParams } from '../tokens/users.tokens';
import { WorkerProfileRequest } from '../dto';
import { profileToRequest } from '../mappers/profile.mapper';
import { WorkerProfile } from '../../../../domain/users/profile.type';

@Injectable({ providedIn: 'root' })
export class WorkerProfileService {
  private readonly endpoint = '/user-worker';
  private readonly endpointAll = '/users-worker';
  private readonly http = inject(HttpClient);

  create(payload: WorkerProfileRequest): Observable<{ id: string }> {
    const body = profileToRequest(payload);
    return this.http.post<{ id: string }>(this.endpoint, body);
  }

  getById(id: string): Observable<WorkerItemResponseDto> {
    return this.http.get<WorkerItemResponseDto>(`${this.endpoint}/${id}`);
  }

  update(id: string, payload: Partial<WorkerProfile>): Observable<{ id: string }> {
    const body = profileToRequest(payload);
    return this.http.patch<{ id: string }>(`${this.endpoint}/${id}`, body);
  }

  delete(id: string): Observable<void> {
    return this.http.delete<void>(`${this.endpoint}/${id}`);
  }

  list(params?: ListParams): Observable<WorkerItemResponseDto[]> {
    return this.http.get<WorkerItemResponseDto[]>(this.endpointAll, {
      params: new HttpParams({ fromObject: { ...params } }),
    });
  }
}
