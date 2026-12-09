import { randomUUID } from 'crypto';
import type { createApplication } from '@/main/app';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import AuthUser from '@/modules/authentication-authorization-management/domain/entity/user.entity';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import { AdministratorMapper } from '@/modules/user-management/infrastructure/mapper/administrator.mapper';
import { StudentMapper } from '@/modules/user-management/infrastructure/mapper/student.mapper';
import { TeacherMapper } from '@/modules/user-management/infrastructure/mapper/teacher.mapper';
import { UserMapper } from '@/modules/user-management/infrastructure/mapper/user.mapper';
import { WorkerMapper } from '@/modules/user-management/infrastructure/mapper/worker.mapper';
import MemoryAdministratorRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/administrator.repository';
import MemoryStudentRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/student.repository';
import MemoryTeacherRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/teacher.repository';
import MemoryUserRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/user.repository';
import MemoryWorkerRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/worker.repository';

/** Seed a complete identity in the test database. Tests obtain sessions through HTTP. */
export async function seedAcademicRole(
  app: ReturnType<typeof createApplication>,
  organizationId: string,
  role: 'administrator' | 'teacher' | 'student' | 'worker',
  email: string,
  password: string,
  name = 'Ana Martins'
) {
  const identity = email.toLowerCase();
  const credential = new AuthUser({ email: identity, password }, new AuthUserService());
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
        email: identity,
        name: { fullName: name, shortName: name },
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
    if (role === 'student') {
      await new MemoryStudentRepository(undefined, app.database).create(
        organizationId,
        StudentMapper.toInstance({
          id: profileId,
          userId,
          state: 'active',
          paymentYear: 1200,
        })
      );
      tenant.addTenantUserRole(identity, RoleUsersEnum.STUDENT);
    } else if (role === 'worker') {
      await new MemoryWorkerRepository(undefined, app.database).create(
        organizationId,
        WorkerMapper.toInstance({
          id: profileId,
          userId,
          state: 'active',
          salary: profile.salary,
        })
      );
      tenant.addTenantUserRole(identity, RoleUsersEnum.WORKER);
    } else if (role === 'teacher') {
      await new MemoryTeacherRepository(undefined, app.database).create(
        organizationId,
        TeacherMapper.toInstance({ ...profile, academicDegrees: 'Mestrado' })
      );
      tenant.addTenantUserRole(identity, RoleUsersEnum.TEACHER);
    } else {
      await new MemoryAdministratorRepository(undefined, app.database).create(
        organizationId,
        AdministratorMapper.toInstance(profile)
      );
      tenant.addTenantUserRole(identity, RoleUsersEnum.ADMINISTRATOR);
    }
    await app.tenantRepository.update(organizationId, tenant);
  });
  return profileId;
}
