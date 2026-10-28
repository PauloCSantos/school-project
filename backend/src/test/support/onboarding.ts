import CreateAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/create-user.usecase';
import AuthUserGateway from '@/modules/authentication-authorization-management/application/gateway/user.gateway';
import { AuthUserServiceInterface } from '@/modules/authentication-authorization-management/domain/service/interface/user-entity-service.interface';
import { TenantServiceInterface } from '@/modules/authentication-authorization-management/domain/service/tenant.service';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { IdentityCredentials } from '@/modules/authentication-authorization-management/application/services/identity-credentials.facade';
import {
  OrganizationMemberships,
  RegistrationOrganizationsGateway,
} from '@/modules/user-management/application/services/organization-registration.facade';
import { OnboardingCoordinator } from '@/application/coordination/onboarding.coordinator';

export function composeRegistration(
  authUsers: AuthUserGateway,
  organizations: RegistrationOrganizationsGateway,
  passwords: AuthUserServiceInterface,
  assignments: TenantServiceInterface,
  policies: PoliciesServiceInterface
): CreateAuthUser {
  return new CreateAuthUser(
    new OnboardingCoordinator(
      new IdentityCredentials(authUsers, passwords),
      new OrganizationMemberships(organizations, assignments),
      policies
    )
  );
}
