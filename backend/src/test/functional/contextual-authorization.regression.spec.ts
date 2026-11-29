import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import { TenantService } from '@/modules/authentication-authorization-management/domain/service/tenant.service';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';
import Tenant from '@/modules/authentication-authorization-management/domain/entity/tenant.entity';
import { TenantUserRole } from '@/modules/authentication-authorization-management/domain/entity/tenant-user.entity';
import UpdateNote from '@/modules/evaluation-note-attendance-management/application/usecases/note/update.usecase';
import Note from '@/modules/evaluation-note-attendance-management/domain/entity/note.entity';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import { StatesEnum } from '@/modules/@shared/enums/enums';

describe('FEAT-002 REGRESSION', () => {
  it('AC-FR-002-03: pending membership cannot authenticate or appear as eligible', async () => {
    const t = new Tenant({ id: new Id().value, cnpj: '12345678000111' });
    t.setRoles(
      new Map([
        [
          'teacher@example.test',
          [
            new TenantUserRole({
              email: 'teacher@example.test',
              role: RoleUsersEnum.TEACHER,
              state: StatesEnum.PENDING,
            }),
          ],
        ],
      ])
    );
    const service = new TenantService(new MemoryTenantRepository([t]));
    await expect(
      service.verifyTenantRole(t.id, 'teacher@example.test', RoleUsersEnum.TEACHER)
    ).rejects.toThrow();
    expect(await service.getAvailableTenantsAndRoles('teacher@example.test')).toEqual([]);
  });
  it('AC-FR-003-02: correcting a grade requires UPDATE, not DELETE permission', async () => {
    const note = new Note({
      evaluation: new Id().value,
      student: new Id().value,
      note: 4,
    });
    const repository = {
      find: jest.fn().mockResolvedValue(note),
      update: jest.fn().mockResolvedValue(note),
    };
    const policy = {
      verifyPolicies: jest.fn(async (_module: string, action: string) => {
        if (action !== 'update') throw new Error('Permission denied');
      }),
    };
    const result = await new UpdateNote(
      repository as unknown as ConstructorParameters<typeof UpdateNote>[0],
      policy
    ).execute(
      { id: note.id.value, note: 5 },
      {
        email: 'teacher@example.test',
        role: RoleUsersEnum.TEACHER,
        masterId: new Id().value,
      }
    );
    expect(result.note).toBe(5);
  });
});

import Lesson from '@/modules/schedule-lesson-management/domain/entity/lesson.entity';
import FindLesson from '@/modules/schedule-lesson-management/application/usecases/lesson/find.usecase';
describe('FEAT-002 REGRESSION: contextual gate integration', () => {
  it('AC-FR-003-02/03: a resource denial must run before returning a lesson', async () => {
    const repository = {
      find: jest.fn().mockResolvedValue(
        new Lesson({
          name: 'Math',
          duration: 60,
          teacher: new Id().value,
          studentsList: [new Id().value],
          subject: new Id().value,
          days: ['mon'] as DayOfWeek[],
          times: ['15:00'] as Hour[],
          semester: 1,
        })
      ),
    };
    const policies = {
      verifyPolicies: jest.fn(),
      authorizeResource: jest.fn().mockRejectedValue(new Error('Resource not found')),
    };
    await expect(
      new FindLesson(
        repository as unknown as ConstructorParameters<typeof FindLesson>[0],
        policies
      ).execute(
        { id: new Id().value },
        {
          email: 'teacher@example.test',
          role: RoleUsersEnum.TEACHER,
          masterId: new Id().value,
        }
      )
    ).rejects.toThrow('Resource not found');
    expect(repository.find).not.toHaveBeenCalled();
  });
});
import UpdateEvaluation from '@/modules/evaluation-note-attendance-management/application/usecases/evaluation/update.usecase';
import UpdateSchedule from '@/modules/schedule-lesson-management/application/usecases/schedule/update.usecase';
describe('FEAT-002 REGRESSION: other update permissions', () => {
  for (const [name, UseCase] of [
    ['evaluation', UpdateEvaluation],
    ['schedule', UpdateSchedule],
  ] as const) {
    it(name + ' update checks UPDATE before accessing its resource', async () => {
      const repository = {
        find: jest.fn().mockRejectedValue(new Error('Authorized lookup')),
      };
      const policy = {
        verifyPolicies: jest.fn(async (_module: string, action: string) => {
          if (action !== 'update') throw new Error('Permission denied');
        }),
      };
      await expect(
        new UseCase(
          repository as unknown as ConstructorParameters<typeof UpdateEvaluation>[0] &
            ConstructorParameters<typeof UpdateSchedule>[0],
          policy
        ).execute(
          { id: new Id().value },
          {
            email: 'master@example.test',
            role: RoleUsersEnum.MASTER,
            masterId: new Id().value,
          }
        )
      ).rejects.toThrow('Authorized lookup');
    });
  }
});
