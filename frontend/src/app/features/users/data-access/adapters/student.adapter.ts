import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { StudentProfileRequest } from '../dto/student/student.request';
import { StudentItemResponseDto } from '../dto/student/list.response';
import { StudentProfile } from '../../../../domain/users/profile.type';
import { ListParams, UserRoleDataService } from '../tokens/users.tokens';
import { StudentProfileService } from '../services/student-profile.service';

@Injectable()
export class StudentUsersAdapter
  implements
    UserRoleDataService<
      StudentItemResponseDto,
      StudentProfileRequest,
      Partial<StudentProfile>,
      { id: string }
    >
{
  private readonly svc = inject(StudentProfileService);

  list(params?: ListParams): Observable<StudentItemResponseDto[]> {
    return this.svc.list(params);
  }

  getById(id: string): Observable<StudentItemResponseDto> {
    return this.svc.getById(id);
  }

  create(payload: StudentProfileRequest): Observable<{ id: string }> {
    return this.svc.create(payload);
  }

  update(id: string, payload: Partial<StudentProfile>): Observable<{ id: string }> {
    return this.svc.update(id, payload);
  }

  delete(id: string): Observable<void> {
    return this.svc.delete(id);
  }
}
