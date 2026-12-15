import { Role } from '../../../domain/users/role.type';
export type LoginDiscoverRequest = Readonly<{ email: string; password: string }>;
export type LoginSessionRequest = LoginDiscoverRequest &
  Readonly<{ organizationId: string; role: Role; sessionMode: 'slot' }>;
