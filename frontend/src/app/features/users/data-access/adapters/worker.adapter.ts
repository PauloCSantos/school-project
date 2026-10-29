import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { WorkerProfileRequest } from '../dto/worker/worker.request';
import { WorkerItemResponseDto } from '../dto/worker/list.response';
import { WorkerProfile } from '../../../../domain/users/profile.type';
import { ListParams, UserRoleDataService } from '../tokens/users.tokens';
import { WorkerProfileService } from '../services/worker-profile.service';

@Injectable()
export class WorkerUsersAdapter
  implements
    UserRoleDataService<
      WorkerItemResponseDto,
      WorkerProfileRequest,
      Partial<WorkerProfile>,
      { id: string }
    >
{
  private readonly svc = inject(WorkerProfileService);

  list(params?: ListParams): Observable<WorkerItemResponseDto[]> {
    return this.svc.list(params);
  }

  getById(id: string): Observable<WorkerItemResponseDto> {
    return this.svc.getById(id);
  }

  create(payload: WorkerProfileRequest): Observable<{ id: string }> {
    return this.svc.create(payload);
  }

  update(id: string, payload: Partial<WorkerProfile>): Observable<{ id: string }> {
    return this.svc.update(id, payload);
  }

  delete(id: string): Observable<void> {
    return this.svc.delete(id);
  }
}
