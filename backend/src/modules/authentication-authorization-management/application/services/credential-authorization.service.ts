import type { PeopleReferencesFacade } from '@/modules/user-management/application/public';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { FunctionCalled, RoleUsers, TokenData } from '@/modules/@shared/type/sharedTypes';
import { ModulesNameEnum, RoleUsersEnum } from '@/modules/@shared/enums/enums';
import { AuthUserNotFoundError } from '../errors/auth-user-not-found.error';
import { AcessDeniedError } from '@/modules/@shared/application/errors/access-denied.error';

/** Resolves legacy credential targets from server-side memberships before access. */
export class CredentialAuthorizationService {
  constructor(
    private readonly people: PeopleReferencesFacade,
    private readonly policies: PoliciesServiceInterface
  ) {}

  async authorize(
    email: string,
    action: FunctionCalled,
    token: TokenData,
    requestedRole?: RoleUsers
  ): Promise<void> {
    const roles = (await this.people.membershipOptions({ email })).filter(
      member => member.organizationId === token.masterId
    );
    if (!roles.length) throw new AuthUserNotFoundError();

    // A credential may have multiple roles; a supplied role cannot hide master.
    const targetRole = roles.some(role => role.role === RoleUsersEnum.MASTER)
      ? RoleUsersEnum.MASTER
      : roles[0].role;
    await this.policies.verifyPolicies(ModulesNameEnum.AUTHUSER, action, token, {
      targetEmail: email,
      targetRole,
    });

    if (requestedRole !== undefined) {
      if (requestedRole === RoleUsersEnum.MASTER && targetRole !== requestedRole)
        throw new AcessDeniedError('Assigning the MASTER role is not allowed');
      if (
        token.role !== RoleUsersEnum.MASTER &&
        token.role !== RoleUsersEnum.ADMINISTRATOR &&
        requestedRole !== token.role
      )
        throw new AcessDeniedError('Changing your own role is not allowed');
    }
  }
}
