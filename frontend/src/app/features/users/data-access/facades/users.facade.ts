import { inject, Injectable } from '@angular/core';
import {
  USER_ROLE_REGISTRY,
  UserRoleDataService,
  ListParams,
  TokenRoles,
} from '../tokens/users.tokens';

@Injectable()
export class UsersFacade {
  private readonly map = new Map<TokenRoles, UserRoleDataService>();

  constructor() {
    const entries = inject(USER_ROLE_REGISTRY, { optional: true });
    (entries ?? []).forEach((entry) => this.map.set(entry.role, entry.service));
  }

  private get(role: TokenRoles): UserRoleDataService {
    const svc = this.map.get(role);
    if (!svc) throw new Error(`Nenhum service registrado para o tipo: ${role}`);
    return svc;
  }

  list(role: TokenRoles, params?: ListParams) {
    return this.get(role).list(params);
  }
  getById(role: TokenRoles, id: string) {
    return this.get(role).getById(id);
  }
  create(role: TokenRoles, payload: unknown) {
    return this.get(role).create(payload);
  }
  update(role: TokenRoles, id: string, payload: unknown) {
    return this.get(role).update(id, payload);
  }
  delete(role: TokenRoles, id: string) {
    return this.get(role).delete(id);
  }
}
