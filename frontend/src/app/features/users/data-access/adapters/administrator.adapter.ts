import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { AdministratorProfileRequest } from '../dto/administrator/administrator.request';
import { AdministratorItemResponseDto } from '../dto/administrator/list.response';
import { AdministratorProfile } from '../../../../domain/users/profile.type';
import { ListParams, UserRoleDataService } from '../tokens/users.tokens';
import { AdministratorProfileService } from '../services/administrator-profile.service';

@Injectable()
export class AdministratorUsersAdapter
  implements
    UserRoleDataService<
      AdministratorItemResponseDto,
      AdministratorProfileRequest,
      Partial<AdministratorProfile>,
      { id: string }
    >
{
  private readonly svc = inject(AdministratorProfileService);

  list(params?: ListParams): Observable<AdministratorItemResponseDto[]> {
    return this.svc.list(params);
  }

  getById(id: string): Observable<AdministratorItemResponseDto> {
    return this.svc.getById(id);
  }

  create(payload: AdministratorProfileRequest): Observable<{ id: string }> {
    return this.svc.create(payload);
  }

  update(id: string, payload: Partial<AdministratorProfile>): Observable<{ id: string }> {
    return this.svc.update(id, payload);
  }

  delete(id: string): Observable<void> {
    return this.svc.delete(id);
  }
}
