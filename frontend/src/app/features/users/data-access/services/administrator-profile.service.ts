import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { AdministratorItemResponseDto } from '../dto/administrator/list.response';
import { ListParams } from '../tokens/users.tokens';
import { AdministratorProfileRequest } from '../dto';
import { profileToRequest } from '../mappers/profile.mapper';
import { AdministratorProfile } from '../../../../domain/users/profile.type';

@Injectable({ providedIn: 'root' })
export class AdministratorProfileService {
  private readonly endpoint = '/user-administrator';
  private readonly endpointAll = '/users-administrator';
  private readonly http = inject(HttpClient);

  create(payload: AdministratorProfileRequest): Observable<{ id: string }> {
    const body = profileToRequest(payload);
    return this.http.post<{ id: string }>(this.endpoint, body);
  }

  getById(id: string): Observable<AdministratorItemResponseDto> {
    return this.http.get<AdministratorItemResponseDto>(`${this.endpoint}/${id}`);
  }

  update(id: string, payload: Partial<AdministratorProfile>): Observable<{ id: string }> {
    const body = profileToRequest(payload);
    return this.http.patch<{ id: string }>(`${this.endpoint}/${id}`, body);
  }

  delete(id: string): Observable<void> {
    return this.http.delete<void>(`${this.endpoint}/${id}`);
  }

  list(params?: ListParams): Observable<AdministratorItemResponseDto[]> {
    return this.http.get<AdministratorItemResponseDto[]>(this.endpointAll, {
      params: new HttpParams({ fromObject: { ...params } }),
    });
  }
}
