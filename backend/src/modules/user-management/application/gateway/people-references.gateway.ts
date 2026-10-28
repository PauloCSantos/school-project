import type { RoleUsers, States } from '@/modules/@shared/type/sharedTypes';
import type { ParticipantReference } from '../public';

export type PeopleMembershipReference = {
  organizationId: string;
  personId: string | null;
  email: string;
  role: RoleUsers;
  state: States;
};

/** People-owned storage port; no collection or entity crosses this boundary. */
export interface PeopleReferencesGateway {
  memberships(email: string): Promise<PeopleMembershipReference[]>;
  organizationMemberships(organizationId: string): Promise<PeopleMembershipReference[]>;
  hasRegisteredIdentity(email: string): Promise<boolean>;
  /** Called only within the shared write boundary; preserves existing person IDs. */
  ensureIdentity(email: string): Promise<void>;
  profile(
    organizationId: string,
    role: RoleUsers,
    profileId: string
  ): Promise<ParticipantReference | null>;
  ownProfile(
    organizationId: string,
    role: RoleUsers,
    personId: string
  ): Promise<ParticipantReference | null>;
  displayName(personId: string): Promise<string | null>;
}
