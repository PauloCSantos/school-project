import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { RoleUsers, TokenData } from '@/modules/@shared/type/sharedTypes';
import type { IdentityMaintenanceFacade } from '@/modules/authentication-authorization-management/application/public';
import {
  PeopleError,
  validateRegistration,
  validatePerson,
  type PeopleMaintenanceFacade,
} from '@/modules/user-management/application/public';

export interface PeopleAccessTokens {
  validateToken(raw: string): Promise<TokenData | null>;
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
    private readonly unitOfWork: UnitOfWork
  ) {}
  async authenticate(raw: string): Promise<TokenData> {
    const token = await this.tokens.validateToken(raw);
    if (!token)
      throw new PeopleError(
        ErrorKindEnum.UNAUTHORIZED,
        'UNAUTHORIZED',
        'Sessão inválida. Entre novamente.'
      );
    return this.people.verifyContext(token);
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
  register(raw: string, value: unknown, key: unknown) {
    validateRegistration(value);
    return this.write(raw, async token => {
      const email = normalize(value.credential.email);
      const existing = await this.identity.lookup(email);
      const result = await this.people.register(token, value, key, Boolean(existing));
      if (!existing) {
        const candidate = await this.identity.prepareNew({
          email,
          password: value.credential.initialPassword!,
        });
        await this.identity.publish(candidate);
      }
      return result;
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
      const previous = await this.people.getPerson(token, id);
      const result = await this.people.patchPerson(token, id, value, expectedVersion);
      if (normalize(previous.data.email) !== normalize(result.data.email))
        await this.identity.rename(previous.data.email, result.data.email);
      return result;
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
      const members = await this.people.credentialTarget(token, email);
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
