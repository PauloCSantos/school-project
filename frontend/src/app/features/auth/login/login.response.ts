import { Role } from '../../../domain/users/role.type';
import { SessionResponse } from '../../../core/services/auth.service';
export type TenantOption = Readonly<{ organizationId: string; roles: Role[] }>;
export type LoginDiscoverResponse = Readonly<{ data: ReadonlyArray<TenantOption> }>;
export type LoginSessionResponse = SessionResponse;
