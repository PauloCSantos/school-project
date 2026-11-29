import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { StudentItemResponseDto } from '../dto/student/list.response';
import { ListParams } from '../tokens/users.tokens';
import { StudentProfileRequest } from '../dto';
import { profileToRequest } from '../mappers/profile.mapper';
import { StudentProfile } from '../../../../domain/users/profile.type';

@Injectable({ providedIn: 'root' })
export class StudentProfileService {
  private readonly endpoint = '/user-student';
  private readonly endpointAll = '/users-student';
  private readonly http = inject(HttpClient);

  create(payload: StudentProfileRequest): Observable<{ id: string }> {
    const body = profileToRequest(payload);
    return this.http.post<{ id: string }>(this.endpoint, body);
  }

  getById(id: string): Observable<StudentItemResponseDto> {
    return this.http.get<StudentItemResponseDto>(`${this.endpoint}/${id}`);
  }

  update(id: string, payload: Partial<StudentProfile>): Observable<{ id: string }> {
    const body = profileToRequest(payload);
    return this.http.patch<{ id: string }>(`${this.endpoint}/${id}`, body);
  }

  delete(id: string): Observable<void> {
    return this.http.delete<void>(`${this.endpoint}/${id}`);
  }

  list(params?: ListParams): Observable<StudentItemResponseDto[]> {
    return this.http.get<StudentItemResponseDto[]>(this.endpointAll, {
      params: new HttpParams({ fromObject: { ...params } }),
    });
  }
}
