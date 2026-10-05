import Id from '@/modules/@shared/domain/value-object/id.value-object';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import Tenant from '@/modules/authentication-authorization-management/domain/entity/tenant.entity';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';

const digits = '12345678000190';
const masked = '12.345.678/0001-90';
const another = '98765432000110';
const tenant = (cnpj: string, email = 'master@example.com') => {
  const instance = new Tenant({ id: new Id().value, cnpj });
  instance.addTenantUserRole(email, RoleUsersEnum.MASTER);
  return instance;
};

describe('REGRESSION — FR-015: canonical CNPJ uniqueness', () => {
  it.each([
    [digits, masked],
    [masked, digits],
  ])(
    'AC-FR-015-02/03: rejects equivalent CNPJ %s then %s for another email',
    async (first, second) => {
      const repository = new MemoryTenantRepository();
      const original = tenant(first);
      const duplicate = tenant(second, 'other@example.com');
      await repository.create(original);
      await expect(repository.create(duplicate)).rejects.toThrow('CNPJ already in use');
      expect(await repository.find(duplicate.id)).toBeNull();
      expect(await repository.findByEmail('other@example.com')).toEqual([]);
      expect((await repository.find(original.id))?.cnpj).toBe(first);
    }
  );

  it('AC-FR-015-02: indexes seeded organizations', async () => {
    const original = tenant(masked);
    const repository = new MemoryTenantRepository([original]);
    await expect(repository.create(tenant(digits))).rejects.toThrow(
      'CNPJ already in use'
    );
    expect(await repository.find(original.id)).not.toBeNull();
  });

  it('AC-FR-015-02: rejects duplicate canonical CNPJ in seed data', () => {
    expect(() => new MemoryTenantRepository([tenant(digits), tenant(masked)])).toThrow(
      'CNPJ already in use'
    );
  });

  it('AC-FR-015-02: rejects conflicting update and preserves CNPJ and memberships', async () => {
    const first = tenant(digits);
    const second = tenant(another, 'other@example.com');
    const repository = new MemoryTenantRepository([first, second]);
    second.cnpj = masked;
    second.addTenantUserRole('new@example.com', RoleUsersEnum.STUDENT);
    await expect(repository.update(second.id, second)).rejects.toThrow(
      'CNPJ already in use'
    );
    expect((await repository.find(second.id))?.cnpj).toBe(another);
    expect(await repository.findByEmail('new@example.com')).toEqual([]);
  });

  it('AC-FR-015-02: updating CNPJ reserves the new value and releases the old one', async () => {
    const original = tenant(digits);
    const repository = new MemoryTenantRepository();
    await repository.create(original);
    original.cnpj = another;
    await repository.update(original.id, original);
    await expect(repository.create(tenant('98.765.432/0001-10'))).rejects.toThrow(
      'CNPJ already in use'
    );
    const replacement = tenant(masked);
    await repository.create(replacement);
    expect((await repository.find(replacement.id))?.cnpj).toBe(masked);
  });
});

describe('EDGE CASES — FR-015: same organization and concurrency', () => {
  it('allows updating formatting on the same organization without releasing its CNPJ', async () => {
    const original = tenant(digits);
    const repository = new MemoryTenantRepository([original]);
    original.cnpj = masked;
    await repository.update(original.id, original);
    await expect(repository.create(tenant(digits))).rejects.toThrow(
      'CNPJ already in use'
    );
  });

  it('keeps CNPJ reserved when existing delete only deactivates a membership', async () => {
    const original = tenant(digits);
    const repository = new MemoryTenantRepository([original]);
    original.tenantUserRolesMap.get('master@example.com')![0].deactivate();
    await repository.delete(original);
    await expect(repository.create(tenant(masked))).rejects.toThrow(
      'CNPJ already in use'
    );
  });

  it('AC-FR-016-09: only one concurrent creation succeeds', async () => {
    const repository = new MemoryTenantRepository();
    const results = await Promise.allSettled([
      repository.create(tenant(digits)),
      repository.create(tenant(masked)),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
  });
});
