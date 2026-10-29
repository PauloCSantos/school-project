import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { TeacherProfileRequest } from '../dto/teacher/teacher.request';
import { TeacherItemResponseDto } from '../dto/teacher/list.response';
import { TeacherProfile } from '../../../../domain/users/profile.type';
import { ListParams, UserRoleDataService } from '../tokens/users.tokens';
import { TeacherProfileService } from '../services/teacher-profile.service';

@Injectable()
export class TeacherUsersAdapter
  implements
    UserRoleDataService<
      TeacherItemResponseDto,
      TeacherProfileRequest,
      Partial<TeacherProfile>,
      { id: string }
    >
{
  private readonly svc = inject(TeacherProfileService);
  list(params?: ListParams): Observable<TeacherItemResponseDto[]> {
    return this.svc.list(params);
  }
  getById(id: string): Observable<TeacherItemResponseDto> {
    return this.svc.getById(id);
  }
  create(payload: TeacherProfileRequest): Observable<{ id: string }> {
    return this.svc.create(payload);
  }
  update(id: string, payload: Partial<TeacherProfile>): Observable<{ id: string }> {
    return this.svc.update(id, payload);
  }
  delete(id: string): Observable<void> {
    return this.svc.delete(id);
  }
}
