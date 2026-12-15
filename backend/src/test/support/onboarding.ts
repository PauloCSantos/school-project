import type { Test } from 'supertest';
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

/** Establishes the older installation's roles without bypassing the HTTP boundary. */
export async function provisionLegacyRole(
  api: { post(path: string): Test },
  access: string,
  value: object,
  key: string
) {
  const input = value as {
    mode: unknown;
    role: string;
    credential: { email: string; initialPassword?: string };
    person?: object;
    profile?: Record<string, unknown> & {
      salary?: { amount: number; currency?: string };
    };
  };
  const { academicTitle, salary, ...profile } = input.profile ?? {};
  const response = await api
    .post('/user-' + input.role)
    .set('Authorization', 'Bearer ' + access)
    .set('Idempotency-Key', key)
    .send({
      creationMode: input.mode,
      ...input.credential,
      ...input.person,
      ...profile,
      ...(academicTitle !== undefined ? { academicDegrees: academicTitle } : {}),
      ...(salary ? { salary: { salary: salary.amount, currency: salary.currency } } : {}),
    });
  if (response.status !== 200 && response.status !== 201) return response;
  const { id: _legacyProfileId, ...registration } = response.body;
  return {
    status: response.status,
    headers: response.headers,
    body: { data: registration },
  };
}
