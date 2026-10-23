import { SnapshotGateway } from '../gateway/snapshot.gateway';
import { RoleUsers } from '../../type/sharedTypes';

export type DisplayReference = { id: string; displayName: string | null };
type NamedPerson = { name?: { fullName?: string } };
type ProfileIdentity = { userId: string };

/** Read projection only: callers must authorize and filter references first. */
export class DisplayReferenceService {
  constructor(private readonly database: SnapshotGateway) {}

  people(ids: readonly string[]): DisplayReference[] {
    const people = this.database.collection(
      'people',
      () => new Map<string, NamedPerson>()
    );
    const names = new Map<string, string | null>();
    for (const id of new Set(ids)) {
      const name = people.get(id)?.name?.fullName;
      names.set(id, typeof name === 'string' && name.trim() ? name : null);
    }
    return ids.map(id => ({ id, displayName: names.get(id) ?? null }));
  }

  person(id: string): DisplayReference {
    return this.people([id])[0];
  }

  profiles(tenant: string, role: RoleUsers, ids: readonly string[]): DisplayReference[] {
    const profiles = this.database
      .collection(
        role + 'Profiles',
        () => new Map<string, Map<string, ProfileIdentity>>()
      )
      .get(tenant);
    const identities = new Map<string, string>();
    for (const id of new Set(ids)) {
      const profile = profiles?.get(id);
      if (profile) identities.set(id, profile.userId);
    }
    const names = new Map(
      this.people([...identities.values()]).map(p => [p.id, p.displayName])
    );
    return ids.map(id => ({
      id,
      displayName: names.get(identities.get(id) ?? '') ?? null,
    }));
  }
}
