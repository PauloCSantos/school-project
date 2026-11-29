import type {
  IdentityCredentialsFacade,
  RegistrationOperation,
  RegistrationInput,
  OrganizationRegistrationResult,
} from '@/modules/authentication-authorization-management/application/public';
import type { OrganizationMembershipFacade } from '@/modules/user-management/application/public';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  FunctionCalledEnum,
  ModulesNameEnum,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { toRoleType } from '@/modules/@shared/utils/formatting';
import { ConflictError } from '@/modules/@shared/application/errors/conflict.error';
import { ValidationError } from '@/modules/@shared/application/errors/validation.error';

/** Coordinates preflight and ordered publication; deliberately adds no rollback or retry. */
export class OnboardingCoordinator implements RegistrationOperation {
  constructor(
    private readonly identity: IdentityCredentialsFacade,
    private readonly people: OrganizationMembershipFacade,
    private readonly policies: PoliciesServiceInterface
  ) {}
  async execute(
    input: RegistrationInput,
    token?: TokenData
  ): Promise<OrganizationRegistrationResult> {
    const { email, password, role, cnpj } = input;
    toRoleType(role);
    if (!token && role !== RoleUsersEnum.MASTER)
      throw new ValidationError('Organization registration requires the master role');
    if (token?.masterId && role === RoleUsersEnum.MASTER)
      throw new ConflictError(
        'It is not allowed to register a master user on this route'
      );
    await this.policies.verifyPolicies(
      ModulesNameEnum.AUTHUSER,
      FunctionCalledEnum.CREATE,
      token,
      { targetRole: role }
    );
    const existing = await this.identity.verifyExisting({ email, password });
    const credential = existing
      ? undefined
      : await this.identity.prepareNew({ email, password });
    const membership = await this.people.prepare({
      email: existing?.email ?? email,
      role,
      organizationId: token?.masterId,
      cnpj,
    });
    const identity = credential ? await this.identity.publish(credential) : existing!;
    const organization = await this.people.publish(membership);
    return { email: identity.email, masterId: organization.organizationId };
  }
}
