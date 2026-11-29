import { randomUUID } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type { RoleUsers, States } from '@/modules/@shared/type/sharedTypes';
import type {
  PeopleMembershipReference,
  PeopleReferencesGateway,
} from '../../../application/gateway/people-references.gateway';
import type { ParticipantReference } from '../../../application/public';

import type { StoredBaseUser } from '../../../application/dto/persistence-base-user.dto';
type MembershipRow = { email: string; role: RoleUsers; state: States };
type ProfileRow = { id: string; userId: string; state: string };
const normalize = (email: string) => email.trim().toLowerCase();

/** Adapts the People-owned R1 collections shared with canonical and legacy writers. */
export class MemoryPeopleReferencesRepository implements PeopleReferencesGateway {
  constructor(private readonly database: MemoryDatabase) {}

  private people() {
    return this.database.collection('people', () => new Map<string, StoredBaseUser>());
  }
  private identities() {
    return this.database.collection('personIdentities', () => new Map<string, string>());
  }
  private personId(email: string): string | null {
    const key = normalize(email);
    return (
      [...this.people().values()].find(
        person => typeof person.email === 'string' && normalize(person.email) === key
      )?.id ??
      this.identities().get(key) ??
      null
    );
  }
  async hasRegisteredIdentity(email: string): Promise<boolean> {
    const key = normalize(email);
    const id = this.personId(key);
    return id !== null && this.identities().get(key) === id;
  }
  async ensureIdentity(email: string): Promise<void> {
    const key = normalize(email);
    this.identities().set(key, this.personId(key) ?? randomUUID());
  }
  private membershipsByOrganization() {
    return this.database.collection(
      'tenantMemberships',
      () => new Map<string, Map<number, MembershipRow>>()
    );
  }
  private rows(organizationId: string): PeopleMembershipReference[] {
    // Removed organizations never confer authority even if a stale bucket remains.
    const organizations = this.database.collection('tenants', () => new Map());
    if (!organizations.has(organizationId)) return [];
    return [
      ...(this.membershipsByOrganization().get(organizationId)?.values() ?? []),
    ].map(member => ({
      organizationId,
      personId: this.personId(member.email),
      email: normalize(member.email),
      role: member.role,
      state: member.state,
    }));
  }
  async memberships(email: string): Promise<PeopleMembershipReference[]> {
    const key = normalize(email);
    return [...this.membershipsByOrganization().keys()].flatMap(organizationId =>
      this.rows(organizationId).filter(member => member.email === key)
    );
  }
  async organizationMemberships(
    organizationId: string
  ): Promise<PeopleMembershipReference[]> {
    return this.rows(organizationId);
  }
  private profiles(organizationId: string, role: RoleUsers) {
    return this.database
      .collection(role + 'Profiles', () => new Map<string, Map<string, ProfileRow>>())
      .get(organizationId);
  }
  private reference(profile: ProfileRow, role: RoleUsers): ParticipantReference {
    return {
      personId: profile.userId,
      profileId: profile.id,
      role,
      state: profile.state,
    };
  }
  async profile(
    organizationId: string,
    role: RoleUsers,
    profileId: string
  ): Promise<ParticipantReference | null> {
    const profile = this.profiles(organizationId, role)?.get(profileId);
    return profile ? this.reference(profile, role) : null;
  }
  async ownProfile(
    organizationId: string,
    role: RoleUsers,
    personId: string
  ): Promise<ParticipantReference | null> {
    const profile = [...(this.profiles(organizationId, role)?.values() ?? [])].find(
      profile => profile.userId === personId
    );
    return profile ? this.reference(profile, role) : null;
  }
  async displayName(personId: string): Promise<string | null> {
    const name = this.people().get(personId)?.name?.fullName;
    return typeof name === 'string' && name.trim() ? name : null;
  }
}
