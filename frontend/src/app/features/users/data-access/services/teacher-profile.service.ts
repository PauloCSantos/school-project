import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { TeacherItemResponseDto } from '../dto/teacher/list.response';
import { ListParams } from '../tokens/users.tokens';
import { TeacherProfileRequest } from '../dto';
import { profileToRequest } from '../mappers/profile.mapper';
import { TeacherProfile } from '../../../../domain/users/profile.type';

@Injectable({ providedIn: 'root' })
export class TeacherProfileService {
  private readonly endpoint = '/user-teacher';
  private readonly endpointAll = '/users-teacher';
  private readonly http = inject(HttpClient);

  create(payload: TeacherProfileRequest): Observable<{ id: string }> {
    const body = profileToRequest(payload);
    return this.http.post<{ id: string }>(this.endpoint, body);
  }

  getById(id: string): Observable<TeacherItemResponseDto> {
    return this.http.get<TeacherItemResponseDto>(`${this.endpoint}/${id}`);
  }

  update(id: string, payload: Partial<TeacherProfile>): Observable<{ id: string }> {
    const body = profileToRequest(payload);
    return this.http.patch<{ id: string }>(`${this.endpoint}/${id}`, body);
  }

  delete(id: string): Observable<void> {
    return this.http.delete<void>(`${this.endpoint}/${id}`);
  }

  list(params?: ListParams): Observable<TeacherItemResponseDto[]> {
    return this.http.get<TeacherItemResponseDto[]>(this.endpointAll, {
      params: new HttpParams({ fromObject: { ...params } }),
    });
  }
}
