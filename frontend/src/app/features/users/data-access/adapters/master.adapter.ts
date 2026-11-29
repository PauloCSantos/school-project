import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { MasterProfileRequest } from '../dto/master/master.request';
import { MasterItemResponseDto } from '../dto/master/list.response';
import { MasterProfile } from '../../../../domain/users/profile.type';
import { ListParams, UserRoleDataService } from '../tokens/users.tokens';
import { MasterProfileService } from '../services/master-profile.service';

@Injectable()
export class MasterUsersAdapter
  implements
    UserRoleDataService<
      MasterItemResponseDto,
      MasterProfileRequest,
      Partial<MasterProfile>,
      { id: string }
    >
{
  private readonly svc = inject(MasterProfileService);

  list(params?: ListParams): Observable<MasterItemResponseDto[]> {
    return this.svc.list(params);
  }

  getById(id: string): Observable<MasterItemResponseDto> {
    return this.svc.getById(id);
  }

  create(payload: MasterProfileRequest): Observable<{ id: string }> {
    return this.svc.create(payload);
  }

  update(id: string, payload: Partial<MasterProfile>): Observable<{ id: string }> {
    return this.svc.update(id, payload);
  }

  delete(id: string): Observable<void> {
    return this.svc.delete(id);
  }
}
