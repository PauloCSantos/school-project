import { PeopleService } from '../services/people.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';

export type AuthenticatedPerson = { token: TokenData; personId: string };
/** Resolves session authority server-side; no tenant/role from request data is trusted. */
export interface PeopleIdentityFacade {
  resolveAuthenticatedPerson(accessToken: string): Promise<AuthenticatedPerson>;
}
export class ExistingPeopleIdentityFacade implements PeopleIdentityFacade {
  constructor(
    private readonly people: Pick<PeopleService, 'resolveAuthenticatedPerson'>
  ) {}
  resolveAuthenticatedPerson(accessToken: string): Promise<AuthenticatedPerson> {
    return this.people.resolveAuthenticatedPerson(accessToken);
  }
}

export type MembershipEligibility = {
  organizationId: string;
  personId: string;
  role: TokenData['role'];
  state: 'active' | 'inactive' | 'pending';
  eligible: boolean;
};
export type ParticipantReference = {
  personId: string;
  profileId: string;
  role: TokenData['role'];
  state: string;
};
export type DisplayReference = { id: string; displayName: string | null };
/** Target People read surface. The caller supplies only server-validated session authority. */
export interface PeopleReferencesFacade {
  membershipOptions(identity: { email: string }): Promise<MembershipEligibility[]>;
  participant(
    context: TokenData,
    profileId: string,
    role: TokenData['role']
  ): Promise<ParticipantReference>;
  /** Resolves the actor's profile without consulting a session or credential gateway. */
  ownParticipant(context: TokenData): Promise<ParticipantReference>;
  displayReferences(
    context: TokenData,
    personIds: readonly string[]
  ): Promise<DisplayReference[]>;
}

/** Opaque capability retaining People-owned organization/membership candidates. */
declare const preparedMembership: unique symbol;
export type PreparedMembership = { readonly [preparedMembership]: true };
export interface OrganizationMembershipFacade {
  prepare(input: {
    email: string;
    role: import('@/modules/@shared/type/sharedTypes').RoleUsers;
    organizationId?: string;
    cnpj?: string;
  }): Promise<PreparedMembership>;
  publish(prepared: PreparedMembership): Promise<{ organizationId: string }>;
}
