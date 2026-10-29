import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { MasterItemResponseDto } from '../dto/master/list.response';
import { ListParams } from '../tokens/users.tokens';
import { MasterProfileRequest } from '../dto/master/master.request';
import { profileToRequest } from '../mappers/profile.mapper';
import { MasterProfile } from '../../../../domain/users/profile.type';

@Injectable({ providedIn: 'root' })
export class MasterProfileService {
  private readonly endpoint = '/user-master';
  private readonly http = inject(HttpClient);

  create(payload: MasterProfileRequest): Observable<{ id: string }> {
    const body = profileToRequest(payload);
    return this.http.post<{ id: string }>(this.endpoint, body);
  }

  getById(id: string): Observable<MasterItemResponseDto> {
    return this.http.get<MasterItemResponseDto>(`${this.endpoint}/${id}`);
  }

  update(id: string, payload: Partial<MasterProfile>): Observable<{ id: string }> {
    const body = profileToRequest(payload);
    return this.http.patch<{ id: string }>(`${this.endpoint}/${id}`, body);
  }

  delete(id: string): Observable<void> {
    return this.http.delete<void>(`${this.endpoint}/${id}`);
  }

  list(params?: ListParams): Observable<MasterItemResponseDto[]> {
    return this.http.get<MasterItemResponseDto[]>(this.endpoint, {
      params: new HttpParams({ fromObject: { ...params } }),
    });
  }
}
