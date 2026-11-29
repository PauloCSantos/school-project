import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import type { StoredBaseUser } from '../dto/persistence-base-user.dto';
import type { NativeProfile, MembershipRecord, Replay } from '../dto/people.dto';

/** People-owned persistence ports. No database, transaction or arbitrary collection escapes. */
export interface PeopleStore {
  person(id: string): StoredBaseUser | undefined;
  allPeople(): StoredBaseUser[];
  savePerson(id: string, person: StoredBaseUser): void;
  personVersion(id: string): number;
  identity(email: string): string | undefined;
  saveIdentity(email: string, id: string): void;
  removeIdentity(email: string): void;
  profile(role: RoleUsers, organization: string, id: string): NativeProfile | undefined;
  allProfiles(role: RoleUsers, organization: string): NativeProfile[];
  saveProfile(
    role: RoleUsers,
    organization: string,
    id: string,
    profile: NativeProfile
  ): void;
  membership(key: string): MembershipRecord | undefined;
  allMemberships(): MembershipRecord[];
  saveMembership(key: string, member: MembershipRecord): void;
  replay(key: string): Replay | undefined;
  allReplays(): Array<[string, Replay]>;
  saveReplay(key: string, replay: Replay): void;
  removeReplay(key: string): void;
  profileIdentity(key: string): string | undefined;
  saveProfileIdentity(key: string, id: string): void;
  version(key: string, digest: string): number;
}
