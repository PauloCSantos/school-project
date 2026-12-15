import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { RoleUsers, TokenData } from '@/modules/@shared/type/sharedTypes';
import type { IdentityMaintenanceFacade } from '@/modules/authentication-authorization-management/application/public';
import {
  PeopleError,
  validatePerson,
  registrationPath,
  type AssistedRegistrationReservations,
  type AssistedProfileInput,
  type PeopleMaintenanceFacade,
} from '@/modules/user-management/application/public';

export interface PeopleAccessTokens {
  validateToken(raw: string): Promise<TokenData | null>;
}
export async function authenticatePeople(
  raw: string,
  people: Pick<PeopleMaintenanceFacade, 'verifyContext'>,
  tokens: PeopleAccessTokens
): Promise<TokenData> {
  const token = await tokens.validateToken(raw);
  if (!token)
    throw new PeopleError(
      ErrorKindEnum.UNAUTHORIZED,
      'UNAUTHORIZED',
      'Sessão inválida. Entre novamente.'
    );
  return people.verifyContext(token);
}

const normalize = (email: string) => email.trim().toLowerCase();
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PeopleError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Objeto inválido.');
  return value as Record<string, unknown>;
};
const emailValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 254 &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/** Sole coordinator for commands which span Identity and People; providers never call back. */
export class PeopleCredentialCoordinator {
  constructor(
    private readonly people: PeopleMaintenanceFacade,
    private readonly identity: IdentityMaintenanceFacade,
    private readonly tokens: PeopleAccessTokens,
    private readonly unitOfWork: UnitOfWork,
    private readonly assistedRegistrations?: AssistedRegistrationReservations
  ) {}
  authenticate(raw: string) {
    return authenticatePeople(raw, this.people, this.tokens);
  }
  private read<T>(raw: string, work: (token: TokenData) => Promise<T>) {
    return this.unitOfWork.read(async () => work(await this.authenticate(raw)));
  }
  private write<T>(raw: string, work: (token: TokenData) => Promise<T>) {
    return this.unitOfWork.write(async () => work(await this.authenticate(raw)));
  }
  resolveAuthenticatedPerson(raw: string) {
    return this.read(raw, token => this.people.resolveAuthenticatedPerson(token));
  }
  register(raw: string, value: unknown, key: unknown, route = registrationPath) {
    return this.write(raw, async token => {
      this.people.requireManager(token);
      const request = this.people.registrationRequest(value, key, route);
      const { email, initialPassword } = request.input.credential;
      const hasLocalMembership = await this.people.authorizeRegistration(token, email);
      const replay = await this.people.replayRegistration(token, request);
      if (replay) return replay;
      this.assistedRegistrations?.assertOrdinaryRegistrationAvailable(
        token.masterId,
        request.input.role,
        email
      );
      const existing =
        !request.localOnly || hasLocalMembership
          ? await this.identity.lookup(email)
          : null;
      const result = await this.people.register(
        token,
        request,
        Boolean(existing),
        hasLocalMembership
      );
      if (!existing && initialPassword !== undefined) {
        const candidate = await this.identity.prepareNew({
          email,
          password: initialPassword,
        });
        await this.identity.publish(candidate);
      }
      return result;
    });
  }
  publishAssisted(
    organizationId: string,
    submitted: AssistedProfileInput,
    password?: string
  ) {
    return this.unitOfWork.write(async () => {
      const candidate =
        password === undefined
          ? undefined
          : await this.identity.prepareNew({ email: submitted.email, password });
      const membership = await this.people.publishAssistedMembership(
        organizationId,
        submitted,
        password
      );
      if (candidate) await this.identity.publish(candidate);
      return membership;
    });
  }

  assistedMembershipEligible(
    ...address: Parameters<PeopleMaintenanceFacade['assistedMembershipEligible']>
  ) {
    return this.people.assistedMembershipEligible(...address);
  }

  recoverRegistration(raw: string, value: unknown, key: unknown) {
    return this.read(raw, async token => {
      this.people.requireManager(token);
      const registration = this.people.registrationRequest(value, key, registrationPath);
      const receipt = await this.people.replayRegistration(token, registration);
      if (!receipt)
        throw new PeopleError(
          ErrorKindEnum.NOT_FOUND,
          'NOT_FOUND',
          'Recurso não encontrado.'
        );
      return receipt;
    });
  }
  getPerson(raw: string, id: string) {
    return this.read(raw, token => this.people.getPerson(token, id));
  }
  getProfile(raw: string, role: RoleUsers, id: string) {
    return this.read(raw, token => this.people.getProfile(token, role, id));
  }
  getMembership(raw: string, id: string) {
    return this.read(raw, token => this.people.getMembership(token, id));
  }
  getMembershipRegistrationData(raw: string, id: string) {
    return this.read(raw, token => this.people.getMembershipRegistrationData(token, id));
  }
  list(
    raw: string,
    kind: 'people' | 'profiles' | 'memberships',
    query: Record<string, unknown>,
    role?: RoleUsers
  ) {
    return this.read(raw, token => this.people.list(token, kind, query, role));
  }
  patchPerson(raw: string, id: string, value: unknown, expectedVersion: unknown) {
    validatePerson(value, true);
    return this.write(raw, async token => {
      return this.patchPersonWithIdentity(token, id, value, expectedVersion);
    });
  }
  private async patchPersonWithIdentity(
    token: TokenData,
    id: string,
    value: unknown,
    expectedVersion: unknown
  ) {
    const { result, previousEmail } = await this.people.patchPerson(
      token,
      id,
      value,
      expectedVersion
    );
    if (normalize(previousEmail) !== normalize(result.data.email)) {
      if (this.assistedRegistrations)
        this.assistedRegistrations.assertIdentityRenameAvailable(
          normalize(result.data.email),
          await this.people.membershipContexts(result.data.email)
        );
      await this.identity.rename(previousEmail, result.data.email);
    }
    return result;
  }
  updateLegacyProfile(
    raw: string,
    role: RoleUsers,
    id: string,
    person: Record<string, unknown>,
    profile: Record<string, unknown>,
    expectedVersion?: number
  ) {
    return this.write(raw, async token => {
      this.people.requireManager(token);
      const { data: current } = await this.people.getProfile(token, role, id);
      await this.people.authorizePerson(current.personId, token);
      if (expectedVersion !== undefined && expectedVersion !== current.version)
        throw new PeopleError(
          ErrorKindEnum.CONFLICT,
          'VERSION_CONFLICT',
          'O registro foi alterado. Confira antes de retomar.'
        );
      if (Object.keys(person).length) validatePerson(person, true);
      if (Object.keys(profile).length)
        await this.people.patchProfile(
          token,
          role,
          id,
          profile,
          expectedVersion ?? current.version
        );
      if (Object.keys(person).length) {
        const snapshot = await this.people.getPerson(token, current.personId);
        const updated = await this.patchPersonWithIdentity(
          token,
          current.personId,
          person,
          snapshot.meta.version
        );
        if (snapshot.data.email === token.email)
          token = { ...token, email: updated.data.email };
      }
      return (await this.people.getProfile(token, role, id)).data;
    });
  }
  patchProfile(
    raw: string,
    role: RoleUsers,
    id: string,
    value: unknown,
    expectedVersion: unknown
  ) {
    return this.write(raw, token =>
      this.people.patchProfile(token, role, id, value, expectedVersion)
    );
  }
  patchMembership(raw: string, id: string, value: unknown, expectedVersion: unknown) {
    return this.write(raw, token =>
      this.people.patchMembership(token, id, value, expectedVersion)
    );
  }
  completeOwnMaster(raw: string, value: unknown) {
    return this.write(raw, token => this.people.completeOwnMaster(token, value));
  }
  deactivatePerson(raw: string, id: string, expectedVersion: unknown) {
    return this.write(raw, token =>
      this.people.deactivatePerson(token, id, expectedVersion)
    );
  }
  deactivateLegacyMembership(raw: string, email: string, role?: unknown) {
    return this.write(raw, token =>
      this.people.deactivateLegacyMembership(token, email, role)
    );
  }
  updateLegacyCredential(raw: string, value: unknown) {
    const input = object(value);
    const patch = object(input.authUserDataToUpdate);
    if (
      Object.keys(input).some(key => !['email', 'authUserDataToUpdate'].includes(key)) ||
      !emailValid(input.email) ||
      !Object.keys(patch).length ||
      Object.keys(patch).some(key => !['email', 'password', 'role'].includes(key)) ||
      (patch.email !== undefined && !emailValid(patch.email))
    )
      throw new PeopleError(
        ErrorKindEnum.BAD_REQUEST,
        'BAD_REQUEST',
        'Campos inválidos.'
      );
    return this.write(raw, async token => {
      const email = normalize(input.email as string);
      const members = await this.people.credentialTarget(
        token,
        email,
        patch.email !== undefined || patch.role !== undefined
      );
      if (patch.password !== undefined && normalize(token.email) !== email)
        throw new PeopleError(
          ErrorKindEnum.FORBIDDEN,
          'FORBIDDEN',
          'Somente o titular pode alterar a senha.'
        );
      if (
        patch.role !== undefined &&
        (patch.role !== token.role || normalize(token.email) !== email)
      )
        throw new PeopleError(
          ErrorKindEnum.FORBIDDEN,
          'FORBIDDEN',
          'Altere o vínculo pela operação contextual.'
        );
      if (!(await this.identity.lookup(email)))
        throw new PeopleError(
          ErrorKindEnum.NOT_FOUND,
          'NOT_FOUND',
          'Recurso não encontrado.'
        );
      if (patch.password !== undefined) {
        if (typeof patch.password !== 'string')
          throw new PeopleError(
            ErrorKindEnum.BAD_REQUEST,
            'BAD_REQUEST',
            'Senha inválida.'
          );
        await this.identity.changeOwnPassword(token, email, patch.password);
      }
      if (patch.email !== undefined) {
        const next = normalize(patch.email as string);
        if (next !== email && this.assistedRegistrations)
          this.assistedRegistrations.assertIdentityRenameAvailable(
            next,
            await this.people.membershipContexts(email)
          );
        await this.people.renameIdentity(members[0].personId, email, next);
        await this.identity.rename(email, next);
      }
      return {
        email: normalize((patch.email as string | undefined) ?? email),
        role: token.role,
      };
    });
  }
}
