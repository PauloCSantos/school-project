import { composeRegistration } from '@/test/support/onboarding';
import { AuthUserServiceInterface } from '@/modules/authentication-authorization-management/domain/service/interface/user-entity-service.interface';
import { IdentityCredentials } from '@/modules/authentication-authorization-management/application/services/identity-credentials.facade';
import type { PreparedCredential } from '@/modules/authentication-authorization-management/application/public';
import { OrganizationMemberships } from '@/modules/user-management/application/services/organization-registration.facade';
import type { PreparedMembership } from '@/modules/user-management/application/public';
import { TenantService } from '@/modules/user-management/application/services/tenant.service';
import MemoryAuthUserRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/user.repository';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';

const input = {
  email: 'test@domain.com',
  password: 'Pass123!',
  role: RoleUsersEnum.MASTER,
  cnpj: '12345678000195',
};
function fixture() {
  // Only password hashing, an external cryptographic boundary, is simulated.
  const passwords: jest.Mocked<AuthUserServiceInterface> = {
    generateHash: jest.fn(async value => `hashed_${value}`),
    comparePassword: jest.fn(async (plain, hash) => `hashed_${plain}` === hash),
  };
  const users = new MemoryAuthUserRepository(passwords);
  const organizations = new MemoryTenantRepository();
  const assignments = new TenantService(organizations);
  const policies = new PoliciesService();
  return {
    passwords,
    users,
    organizations,
    assignments,
    policies,
    operation: composeRegistration(
      users,
      organizations,
      passwords,
      assignments,
      policies
    ),
  };
}

describe('PRD — onboarding application composition', () => {
  it('uses the same coordinator through the compatibility entry and publishes credential before organization', async () => {
    const f = fixture();
    const publication: string[] = [];
    const createUser = f.users.create.bind(f.users);
    const createOrganization = f.organizations.create.bind(f.organizations);
    jest.spyOn(f.users, 'create').mockImplementation(async user => {
      publication.push('credential');
      return createUser(user);
    });
    jest.spyOn(f.organizations, 'create').mockImplementation(async organization => {
      publication.push('organization');
      return createOrganization(organization);
    });
    const result = await f.operation.execute(input);
    expect(result).toEqual({ email: input.email, masterId: expect.any(String) });
    expect(publication).toEqual(['credential', 'organization']);
    expect(f.passwords.generateHash).toHaveBeenCalledWith(input.password);
  });
});
describe('EDGE CASES — unpublished capabilities and failures', () => {
  it('propagates denied policy before preparing or publishing credentials', async () => {
    const f = fixture();
    jest
      .spyOn(f.policies, 'verifyPolicies')
      .mockRejectedValueOnce(new Error('policy unavailable'));
    await expect(f.operation.execute(input)).rejects.toThrow('policy unavailable');
    expect(f.passwords.generateHash).not.toHaveBeenCalled();
    expect(await f.users.find(input.email)).toBeNull();
  });
  it('propagates a failed password hash without publishing either resource', async () => {
    const f = fixture();
    f.passwords.generateHash.mockRejectedValueOnce(new Error('hash unavailable'));
    await expect(f.operation.execute(input)).rejects.toThrow('hash unavailable');
    expect(await f.users.find(input.email)).toBeNull();
    expect(await f.organizations.findByEmail(input.email)).toEqual([]);
  });
  it('does not add rollback after an unexpected organization publication failure', async () => {
    const f = fixture();
    jest
      .spyOn(f.organizations, 'create')
      .mockRejectedValueOnce(new Error('repository unavailable'));
    await expect(f.operation.execute(input)).rejects.toThrow('repository unavailable');
    expect(await f.users.find(input.email)).not.toBeNull();
    expect(await f.organizations.findByEmail(input.email)).toEqual([]);
  });
  it('retains credentials only inside the producer and rejects forged or reused preparation capabilities', async () => {
    const f = fixture();
    const credentials = new IdentityCredentials(f.users, f.passwords);
    const prepared = await credentials.prepareNew(input);
    expect(Object.keys(prepared)).toEqual([]);
    expect(await f.users.find(input.email)).toBeNull();
    await expect(credentials.publish({} as PreparedCredential)).rejects.toThrow(
      'Internal server error'
    );
    await expect(credentials.publish(prepared)).resolves.toEqual({ email: input.email });
    await expect(credentials.publish(prepared)).rejects.toThrow('Internal server error');
    const memberships = new OrganizationMemberships(f.organizations, f.assignments);
    const member = await memberships.prepare(input);
    expect(Object.keys(member)).toEqual([]);
    expect(await f.organizations.findByEmail(input.email)).toEqual([]);
    await expect(memberships.publish({} as PreparedMembership)).rejects.toThrow(
      'Internal server error'
    );
    await memberships.publish(member);
    await expect(memberships.publish(member)).rejects.toThrow('Internal server error');
  });
});
describe('REGRESSION — known refusal before ordered publication', () => {
  it('checks canonical CNPJ before publishing a new credential even without an HTTP rollback wrapper', async () => {
    const f = fixture();
    await f.operation.execute(input);
    const other = 'other@domain.com';
    await expect(
      f.operation.execute({ ...input, email: other, cnpj: '12.345.678/0001-95' })
    ).rejects.toThrow('CNPJ already in use');
    expect(await f.users.find(other)).toBeNull();
    expect(await f.organizations.findByEmail(other)).toEqual([]);
    expect(await f.organizations.findByEmail(input.email)).toHaveLength(1);
  });
});
