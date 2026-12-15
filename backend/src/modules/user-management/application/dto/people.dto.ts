import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import type { DisplayReference } from '../public';
import type { UserMapperProps } from '../mapper/user.mapper';
export type { PersonNameParts as NameInput } from './persistence-base-user.dto';
import type { PersonNameParts as NameInput } from './persistence-base-user.dto';
export type AddressInput = UserMapperProps['address'];
export type PersonInput = { name: NameInput; address: AddressInput; birthday: string };
export type SalaryInput = { amount: number; currency?: 'BRL' | 'EUR' | 'USD' };
export type ProfileInput = {
  graduation?: string;
  academicTitle?: string;
  salary?: SalaryInput;
  paymentYear?: number;
  cnpj?: string;
};
export const registrationPath = '/api/v1/people/registrations';
export type RegistrationInput = {
  role: Exclude<RoleUsers, 'master'>;
  credential: { email: string; initialPassword?: string };
  person: PersonInput;
} & ({ mode: 'partial'; profile?: never } | { mode: 'complete'; profile: ProfileInput });
export type StoredPersonData = {
  name?: Partial<NameInput>;
  address?: Partial<AddressInput>;
  birthday?: string;
};
export type PersonRegistrationData = {
  personId: string;
  membershipId: string;
  role: RoleUsers;
  email: string;
} & (
  | { baseState: 'absent'; person: null; personVersion: null }
  | { baseState: 'incomplete'; person: StoredPersonData; personVersion: number }
  | { baseState: 'complete'; person: PersonInput; personVersion: number }
);
export type NativeProfile = {
  id: string;
  userId: string;
  state: string;
  salary?: { salary: number; currency: 'R$' | '€' | '$' };
  graduation?: string;
  academicDegrees?: string;
  paymentYear?: number;
  cnpj?: string;
};
export type PersonView = Omit<UserMapperProps, 'birthday'> & {
  birthday: string;
  state: string;
  version: number;
};
export type ProfileView = ProfileInput & {
  person: DisplayReference;
  id: string;
  personId: string;
  role: RoleUsers;
  state: string;
  version: number;
};
export type MembershipView = {
  person: DisplayReference;
  email: string;
  id: string;
  personId: string;
  role: RoleUsers;
  state: string;
  effectiveAt: string;
  endedAt: string | null;
  version: number;
};
export type MembershipRecord = Omit<MembershipView, 'person'> & {
  organizationId: string;
  email: string;
  reason?: string;
  profileId?: string | null;
};
export type RegistrationView = {
  personId: string;
  membershipId: string;
  profileId: string | null;
  role: Exclude<RoleUsers, 'master'>;
  state: string;
};
export type Envelope<T> = { data: T; meta: { version: number } };
export type RegistrationResult = { created: boolean; result: Envelope<RegistrationView> };
export type Replay = {
  digest: string;
  response: RegistrationResult;
  expiresAt: number;
};
