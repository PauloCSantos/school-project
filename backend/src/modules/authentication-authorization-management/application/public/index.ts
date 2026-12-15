import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import type CreateAuthUser from '../usecases/authUser/create-user.usecase';

/** Public onboarding input has no trusted session context and always requests master. */
export type PublicOrganizationRegistration = {
  email: string;
  password: string;
  role: RoleUsersEnum.MASTER;
  cnpj: string;
};
export type OrganizationRegistrationResult = { email: string; masterId: string };
export interface OrganizationRegistrationFacade {
  register(
    input: PublicOrganizationRegistration
  ): Promise<OrganizationRegistrationResult>;
}
/** Transitional adapter: delegates the approved order/guarantees to the existing operation. */
export class ExistingOrganizationRegistrationFacade
  implements OrganizationRegistrationFacade
{
  constructor(private readonly operation: Pick<CreateAuthUser, 'execute'>) {}
  register(
    input: PublicOrganizationRegistration
  ): Promise<OrganizationRegistrationResult> {
    return this.operation.execute(input);
  }
}

/** Opaque prepared capability: consumers cannot inspect a password, hash or entity. */
declare const preparedCredential: unique symbol;
export type PreparedCredential = { readonly [preparedCredential]: true };
export type CredentialReference = { email: string };
/** Producer is supplied by Identity's B1; no credential secret is returned cross-context. */
export interface IdentityCredentialsFacade {
  verifyExisting(input: {
    email: string;
    password: string;
  }): Promise<CredentialReference | null>;
  prepareNew(input: { email: string; password: string }): Promise<PreparedCredential>;
  publish(prepared: PreparedCredential): Promise<CredentialReference>;
}

export interface RegistrationOperation {
  execute(
    input: import('../dto/user-usecase.dto').CreateAuthUserInputDto,
    token?: import('@/modules/@shared/type/sharedTypes').TokenData
  ): Promise<OrganizationRegistrationResult>;
}

export type { CreateAuthUserInputDto as RegistrationInput } from '../dto/user-usecase.dto';

/** Maintenance commands used by neutral coordinators, never exposing credentials. */
export interface IdentityMaintenanceFacade extends IdentityCredentialsFacade {
  lookup(email: string): Promise<CredentialReference | null>;
  rename(previousEmail: string, nextEmail: string): Promise<CredentialReference>;
  changeOwnPassword(
    actor: { email: string },
    email: string,
    password: string
  ): Promise<void>;
}

export interface AssistedCredentialVerification {
  assistedIdentity(email: string): Promise<string | null>;
  verifyAssistedIdentity(email: string, password: string): Promise<string | null>;
}

export type AssistedConfirmationResult = {
  data: { membershipId: string; eligible: true };
};

export interface AssistedFirstAccessOperations {
  start(
    client: string
  ): Promise<{ data: { attemptId: string; attemptProof: string; expiresAt: string } }>;
  review(
    client: string,
    id: string,
    proof: string,
    value: unknown
  ): Promise<{
    data:
      | { action: 'authenticate-account' }
      | {
          submitted: import('@/modules/user-management/application/public').AssistedProfileInput;
          reviewProof: string;
          accountAction: 'define-password' | 'reuse-account';
        };
  }>;
  confirm(
    client: string,
    id: string,
    proof: string,
    value: unknown,
    key: string,
    replayOnly: boolean
  ): Promise<AssistedConfirmationResult>;
}
