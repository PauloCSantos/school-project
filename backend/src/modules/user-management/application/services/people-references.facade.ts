import { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type {
  PeopleMembershipReference,
  PeopleReferencesGateway,
} from '../gateway/people-references.gateway';
import type {
  DisplayReference,
  MembershipEligibility,
  ParticipantReference,
  PeopleReferencesFacade,
} from '../public';

const normalize = (email: string) => email.trim().toLowerCase();
const notFound = (): never => {
  throw new AppError(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
};

/** Read API for trusted application callers, independent of credentials and sessions. */
export class PeopleReferencesService implements PeopleReferencesFacade {
  constructor(
    private readonly references: PeopleReferencesGateway,
    private readonly unitOfWork: UnitOfWork
  ) {}

  async membershipOptions(identity: { email: string }): Promise<MembershipEligibility[]> {
    const email = normalize(identity.email);
    const { current, registered } = await this.unitOfWork.read(async () => ({
      current: await this.references.memberships(email),
      registered: await this.references.hasRegisteredIdentity(email),
    }));
    if (current.length && !registered) {
      // Bootstrap may reserve the initial master's identity, never inside a read.
      // Re-read in the serialized candidate rather than publishing stale eligibility.
      return this.unitOfWork.write(async () => {
        if ((await this.references.memberships(email)).length)
          await this.references.ensureIdentity(email);
        return this.options(await this.references.memberships(email));
      });
    }
    return this.options(current);
  }

  private options(members: PeopleMembershipReference[]): MembershipEligibility[] {
    return members.map(member => ({
      organizationId: member.organizationId,
      personId: member.personId ?? notFound(),
      role: member.role,
      state: member.state,
      eligible: member.state === 'active',
    }));
  }

  private async context(context: TokenData): Promise<PeopleMembershipReference[]> {
    const members = await this.references.organizationMemberships(context.masterId);
    if (
      !members.some(
        member =>
          normalize(member.email) === normalize(context.email) &&
          member.role === context.role &&
          member.state === 'active'
      )
    )
      throw new AppError(
        ErrorKindEnum.UNAUTHORIZED,
        'UNAUTHORIZED',
        'Vínculo indisponível.'
      );
    return members;
  }

  private eligible(
    reference: ParticipantReference | null,
    members: PeopleMembershipReference[]
  ): ParticipantReference {
    if (
      !reference ||
      reference.state !== 'active' ||
      !members.some(
        member =>
          member.personId === reference.personId &&
          member.role === reference.role &&
          member.state === 'active'
      )
    )
      return notFound();
    return reference;
  }

  participant(
    context: TokenData,
    profileId: string,
    role: TokenData['role']
  ): Promise<ParticipantReference> {
    return this.unitOfWork.read(async () => {
      const members = await this.context(context);
      // This is a minimal participation reference, not access to profile data.
      // The academic caller still authorizes its resource/relationship separately.
      if (context.role === 'administrator' && role === 'master') return notFound();
      return this.eligible(
        await this.references.profile(context.masterId, role, profileId),
        members
      );
    });
  }

  /** The initial master has an active identity before completing a profile. */
  activePersonId(context: TokenData): Promise<string> {
    return this.unitOfWork.read(async () => {
      const members = await this.context(context);
      const self = members.find(
        member =>
          normalize(member.email) === normalize(context.email) &&
          member.role === context.role &&
          member.state === 'active'
      );
      return self?.personId ?? notFound();
    });
  }

  ownParticipant(context: TokenData): Promise<ParticipantReference> {
    return this.unitOfWork.read(async () => {
      const members = await this.context(context);
      const self = members.find(
        member =>
          normalize(member.email) === normalize(context.email) &&
          member.role === context.role
      );
      if (!self?.personId) return notFound();
      return this.eligible(
        await this.references.ownProfile(context.masterId, context.role, self.personId),
        members
      );
    });
  }

  authorizedProfileDisplays(
    context: TokenData,
    role: TokenData['role'],
    profileIds: readonly string[]
  ): Promise<DisplayReference[]> {
    return this.unitOfWork.read(async () => {
      await this.context(context);
      if (role !== 'teacher' && role !== 'student') return notFound();
      const names = new Map<string, string | null>();
      for (const id of new Set(profileIds)) {
        const profile = await this.references.profile(context.masterId, role, id);
        names.set(
          id,
          profile ? await this.references.displayName(profile.personId) : null
        );
      }
      return profileIds.map(id => ({ id, displayName: names.get(id) ?? null }));
    });
  }

  authorizedEventCreatorDisplays(
    context: TokenData,
    personIds: readonly string[]
  ): Promise<DisplayReference[]> {
    return this.unitOfWork.read(async () => {
      await this.context(context);
      // The event caller has already filtered and authorized these relationships.
      // Historical authors need not retain a current membership or complete profile.
      const names = new Map<string, string | null>();
      for (const id of new Set(personIds))
        names.set(id, await this.references.displayName(id));
      return personIds.map(id => ({ id, displayName: names.get(id) ?? null }));
    });
  }

  displayReferences(
    context: TokenData,
    personIds: readonly string[]
  ): Promise<DisplayReference[]> {
    return this.unitOfWork.read(async () => {
      const members = await this.context(context);
      const visible = (member: PeopleMembershipReference) =>
        context.role === 'master' ||
        (context.role === 'administrator'
          ? member.role !== 'master'
          : normalize(member.email) === normalize(context.email) &&
            member.role === context.role);
      if (
        personIds.some(
          id => !members.some(member => member.personId === id && visible(member))
        )
      )
        return notFound();
      return Promise.all(
        personIds.map(async id => ({
          id,
          displayName: await this.references.displayName(id),
        }))
      );
    });
  }
}
