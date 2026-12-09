import { randomUUID } from 'crypto';
import type { createApplication } from '@/main/app';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import AuthUser from '@/modules/authentication-authorization-management/domain/entity/user.entity';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import { AdministratorMapper } from '@/modules/user-management/infrastructure/mapper/administrator.mapper';
import { TeacherMapper } from '@/modules/user-management/infrastructure/mapper/teacher.mapper';
import { UserMapper } from '@/modules/user-management/infrastructure/mapper/user.mapper';
import MemoryAdministratorRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/administrator.repository';
import MemoryTeacherRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/teacher.repository';
import MemoryUserRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/user.repository';

/** Seed a complete identity in the test database. Tests obtain sessions through HTTP. */
export async function seedAcademicRole(
  app: ReturnType<typeof createApplication>,
  organizationId: string,
  role: 'administrator' | 'teacher',
  email: string,
  password: string
) {
  const credential = new AuthUser({ email, password }, new AuthUserService());
  await credential.hashPassword();
  const userId = randomUUID();
  const profileId = randomUUID();
  const profile = {
    id: profileId,
    userId,
    state: 'active',
    graduation: 'Matemática',
    salary: { salary: 5000, currency: 'R$' as const },
  };
  await app.database.write(async () => {
    const tenant = await app.tenantRepository.find(organizationId);
    if (!tenant) throw new Error('Academic test school must exist before seeding a role');

    await app.authUserRepository.create(credential);
    await new MemoryUserRepository(undefined, app.database).create(
      UserMapper.toInstance({
        id: userId,
        email,
        name: { fullName: 'Ana Martins', shortName: 'Ana Martins' },
        address: {
          street: 'Rua Escola',
          avenue: 'Centro',
          city: 'São Paulo',
          zip: '01001000',
          number: 12,
          state: 'SP',
        },
        birthday: new Date('1990-01-30T00:00:00Z'),
      })
    );
    if (role === 'teacher') {
      await new MemoryTeacherRepository(undefined, app.database).create(
        organizationId,
        TeacherMapper.toInstance({ ...profile, academicDegrees: 'Mestrado' })
      );
    } else {
      await new MemoryAdministratorRepository(undefined, app.database).create(
        organizationId,
        AdministratorMapper.toInstance(profile)
      );
    }
    tenant.addTenantUserRole(
      email,
      role === 'teacher' ? RoleUsersEnum.TEACHER : RoleUsersEnum.ADMINISTRATOR
    );
    await app.tenantRepository.update(organizationId, tenant);
  });
  return profileId;
}
