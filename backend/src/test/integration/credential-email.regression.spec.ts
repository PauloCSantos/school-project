import MemoryAuthUserRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/user.repository';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import AuthUser from '@/modules/authentication-authorization-management/domain/entity/user.entity';
describe('FEAT-003 REGRESSION', () => {
  it('AC-FR-022-03: e-mail update moves the credential index without changing the password hash', async () => {
    const passwords = new AuthUserService();
    const repository = new MemoryAuthUserRepository(passwords);
    const user = new AuthUser(
      { email: 'before@example.test', password: 'Password123!' },
      passwords
    );
    await user.hashPassword();
    await repository.create(user);
    const hash = user.password;
    user.email = 'after@example.test';
    await repository.update(user, 'before@example.test');
    expect(await repository.find('before@example.test')).toBeNull();
    expect((await repository.find('after@example.test'))?.password).toBe(hash);
  });
});
