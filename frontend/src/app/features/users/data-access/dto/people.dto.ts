import { Role } from '../../../../domain/users/role.type';
export type NameInput = { firstName: string; middleName?: string; lastName: string };
export type Address = {
  street: string;
  avenue: string;
  city: string;
  zip: string;
  number: number;
  state: string;
};
export type PersonInput = { name: NameInput; address: Address; birthday: string };
export type PersonPatch = Partial<PersonInput> & { email?: string };
export type StoredPersonData = {
  name?: Partial<NameInput>;
  address?: Partial<Address>;
  birthday?: string;
};
type RegistrationSource = { personId: string; membershipId: string; role: Role; email: string };
export type PersonRegistrationData = RegistrationSource &
  (
    | { baseState: 'absent'; person: null; personVersion: null }
    | { baseState: 'incomplete'; person: StoredPersonData; personVersion: number }
    | { baseState: 'complete'; person: PersonInput; personVersion: number }
  );
export type Salary = { amount: number; currency: 'BRL' | 'EUR' | 'USD' };
export type ProfileInput = {
  graduation?: string;
  academicTitle?: string;
  salary?: Salary;
  paymentYear?: number;
  cnpj?: string;
};
export type Person = {
  id: string;
  name: { fullName: string; shortName: string };
  address: Address;
  email: string;
  birthday: string;
  state: string;
  version: number;
};
export type DisplayReference = { id: string; displayName: string | null };
// Shared lookup consumers use this projection while each write has its role-specific DTO.
export type Profile = ProfileInput & {
  person: DisplayReference;
  id: string;
  personId: string;
  role: Role;
  state: string;
  version: number;
};
export type Membership = {
  person: DisplayReference;
  email: string;
  id: string;
  personId: string;
  role: Role;
  state: string;
  effectiveAt: string;
  endedAt?: string | null;
  version: number;
};
export type Registration = {
  personId: string;
  membershipId: string;
  profileId?: string | null;
  role: Exclude<Role, 'master'>;
  state: string;
};
export type ProfileByRole = {
  administrator: { graduation: string; salary: Salary };
  teacher: { graduation: string; academicTitle: string; salary: Salary };
  student: { paymentYear: number };
  worker: { salary: Salary };
};
type CredentialInput = { email: string; initialPassword?: string };
export type RegistrationInput =
  | {
      mode: 'partial';
      role: Exclude<Role, 'master'>;
      credential: CredentialInput;
      person: PersonInput;
      profile?: never;
    }
  | {
      [R in keyof ProfileByRole]: {
        mode: 'complete';
        role: R;
        credential: CredentialInput;
        person: PersonInput;
        profile: ProfileByRole[R];
      };
    }[keyof ProfileByRole];
export type Envelope<T> = { data: T; meta: { version: number } };
export type Page<T> = { data: T[]; page: { next: string | null } };
