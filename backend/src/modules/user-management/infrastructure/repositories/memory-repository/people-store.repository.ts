import type { PeopleStore } from '../../../application/gateway/people-store.gateway';
import type { StoredBaseUser } from '../../../application/dto/persistence-base-user.dto';
import { isDeepStrictEqual } from 'node:util';
import type {
  NativeProfile,
  MembershipRecord,
  Replay,
} from '../../../application/dto/people.dto';
import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';

/** Resolves every collection against the active shared read/write context. */
export class MemoryPeopleStore implements PeopleStore {
  constructor(private readonly database: MemoryDatabase) {
    this.people();
    this.personVersions();
    this.memberships();
  }
  private people() {
    return this.database.collection('people', () => new Map<string, StoredBaseUser>());
  }
  person(id: string) {
    return this.people().get(id);
  }
  allPeople() {
    return [...this.people().values()];
  }
  savePerson(id: string, person: StoredBaseUser) {
    const previous = this.person(id);
    if (previous && !isDeepStrictEqual(previous, person))
      this.personVersions().set(id, this.personVersion(id) + 1);
    this.people().set(id, person);
  }
  personVersion(id: string): number {
    return this.personVersions().get(id) ?? 1;
  }
  private personVersions() {
    return this.database.collection('personVersions', () => new Map<string, number>());
  }
  private identities() {
    return this.database.collection('personIdentities', () => new Map<string, string>());
  }
  identity(email: string) {
    return this.identities().get(email);
  }
  saveIdentity(email: string, id: string) {
    this.identities().set(email, id);
  }
  removeIdentity(email: string) {
    this.identities().delete(email);
  }
  private profiles(role: RoleUsers, organization: string) {
    const all = this.database.collection(
      role + 'Profiles',
      () => new Map<string, Map<string, NativeProfile>>()
    );
    if (!all.has(organization)) all.set(organization, new Map());
    return all.get(organization)!;
  }
  profile(role: RoleUsers, organization: string, id: string) {
    return this.profiles(role, organization).get(id);
  }
  allProfiles(role: RoleUsers, organization: string) {
    return [...this.profiles(role, organization).values()];
  }
  saveProfile(role: RoleUsers, organization: string, id: string, profile: NativeProfile) {
    this.profiles(role, organization).set(id, profile);
  }
  private memberships() {
    return this.database.collection(
      'membershipRecords',
      () => new Map<string, MembershipRecord>()
    );
  }
  membership(key: string) {
    return this.memberships().get(key);
  }
  allMemberships() {
    return [...this.memberships().values()];
  }
  saveMembership(key: string, member: MembershipRecord) {
    this.memberships().set(key, member);
  }
  private replays() {
    return this.database.collection(
      'registrationReplays',
      () => new Map<string, Replay>()
    );
  }
  replay(key: string) {
    return this.replays().get(key);
  }
  allReplays() {
    return [...this.replays().entries()];
  }
  saveReplay(key: string, replay: Replay) {
    this.replays().set(key, replay);
  }
  removeReplay(key: string) {
    this.replays().delete(key);
  }
  private profileIdentities() {
    return this.database.collection('profileIdentity', () => new Map<string, string>());
  }
  profileIdentity(key: string) {
    return this.profileIdentities().get(key);
  }
  saveProfileIdentity(key: string, id: string) {
    this.profileIdentities().set(key, id);
  }
  version(key: string, digest: string) {
    const versions = this.database.collection(
      'resourceVersions',
      () => new Map<string, { digest: string; version: number }>()
    );
    const current = versions.get(key);
    if (!current || current.digest !== digest)
      versions.set(key, { digest, version: (current?.version ?? 0) + 1 });
    return versions.get(key)!.version;
  }
}
