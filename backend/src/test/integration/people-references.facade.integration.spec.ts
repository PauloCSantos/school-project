import { randomUUID } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import {
  RoleUsersEnum as Role,
  StatesEnum as State,
} from '@/modules/@shared/enums/enums';
import type { RoleUsers, States, TokenData } from '@/modules/@shared/type/sharedTypes';
import Tenant from '@/modules/authentication-authorization-management/domain/entity/tenant.entity';
import { TenantUserRole } from '@/modules/authentication-authorization-management/domain/entity/tenant-user.entity';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';
import MemoryUserRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/user.repository';
import MemoryTeacherRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/teacher.repository';
import { UserMapper } from '@/modules/user-management/infrastructure/mapper/user.mapper';
import { TeacherMapper } from '@/modules/user-management/infrastructure/mapper/teacher.mapper';
import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';

const masterEmail = 'master@synthetic.test';
const teacherEmail = 'teacher@synthetic.test';
const otherEmail = 'other@synthetic.test';
const cnpjs = ['11222333000181', '11444777000161'];
async function fixture() {
  const database = new MemoryDatabase();
  const unit = new MemoryUnitOfWork(database);
  const tenants = new MemoryTenantRepository([], database);
  const users = new MemoryUserRepository([], database);
  const teachers = new MemoryTeacherRepository([], database);
  const facade = new PeopleReferencesService(
    new MemoryPeopleReferencesRepository(database),
    unit
  );
  const organizationId = randomUUID();
  const otherOrganizationId = randomUUID();
  const teacherId = randomUUID();
  const otherId = randomUUID();
  const profileId = randomUUID();
  const otherProfileId = randomUUID();
  const context: TokenData = {
    email: masterEmail,
    masterId: organizationId,
    role: Role.MASTER,
  };
  async function organization(
    id: string,
    cnpj: string,
    entries: Array<{ email: string; role: RoleUsers; state: States }>
  ) {
    const tenant = new Tenant({ id, cnpj });
    const members = new Map<string, TenantUserRole[]>();
    for (const entry of entries)
      members.set(entry.email, [
        ...(members.get(entry.email) ?? []),
        new TenantUserRole(entry),
      ]);
    tenant.setRoles(members);
    if (await tenants.find(id)) await tenants.update(id, tenant);
    else await tenants.create(tenant);
  }
  async function person(id: string, email: string) {
    await users.create(
      UserMapper.toInstance({
        id,
        email,
        name: { fullName: 'Synthetic Person', shortName: 'Synthetic Person' },
        address: {
          street: 'Test Street',
          city: 'Test City',
          zip: '12345678',
          number: 1,
          avenue: 'Test Avenue',
          state: 'SP',
        },
        birthday: new Date('2000-01-01T00:00:00.000Z'),
      })
    );
  }
  async function profile(org: string, id: string, userId: string, state = 'active') {
    const teacher = TeacherMapper.toInstance({
      id,
      userId,
      state,
      salary: { salary: 100, currency: 'R$' },
      graduation: 'Synthetic',
      academicDegrees: 'Synthetic',
    });
    if (await teachers.find(org, id)) await teachers.update(org, teacher);
    else await teachers.create(org, teacher);
  }
  await unit.write(async () => {
    await person(teacherId, teacherEmail);
    await person(otherId, otherEmail);
    await organization(organizationId, cnpjs[0], [
      { email: masterEmail, role: Role.MASTER, state: State.ACTIVE },
      { email: teacherEmail, role: Role.TEACHER, state: State.ACTIVE },
      { email: teacherEmail, role: Role.WORKER, state: State.PENDING },
      { email: teacherEmail, role: Role.STUDENT, state: State.INACTIVE },
    ]);
    await organization(otherOrganizationId, cnpjs[1], [
      { email: teacherEmail, role: Role.TEACHER, state: State.INACTIVE },
      { email: otherEmail, role: Role.TEACHER, state: State.ACTIVE },
    ]);
    await profile(organizationId, profileId, teacherId);
    await profile(otherOrganizationId, otherProfileId, otherId);
  });
  return {
    database,
    unit,
    facade,
    users,
    tenants,
    organization,
    profile,
    organizationId,
    otherOrganizationId,
    teacherId,
    otherId,
    profileId,
    otherProfileId,
    context,
  };
}

describe('PeopleReferencesFacade integration', () => {
  describe('PRD — FR-002/003 and ADR-0014/0015', () => {
    it('returns every organization/role and its own state without credentials or profiles', async () => {
      const f = await fixture();
      const options = await f.facade.membershipOptions({
        email: ' TEACHER@synthetic.test ',
      });
      expect(options).toHaveLength(4);
      expect(f.users.reservedId(teacherEmail)).toBe(f.teacherId);
      expect(options).toEqual(
        expect.arrayContaining([
          {
            organizationId: f.organizationId,
            personId: f.teacherId,
            role: Role.TEACHER,
            state: 'active',
            eligible: true,
          },
          {
            organizationId: f.organizationId,
            personId: f.teacherId,
            role: Role.WORKER,
            state: 'pending',
            eligible: false,
          },
          {
            organizationId: f.organizationId,
            personId: f.teacherId,
            role: Role.STUDENT,
            state: 'inactive',
            eligible: false,
          },
          {
            organizationId: f.otherOrganizationId,
            personId: f.teacherId,
            role: Role.TEACHER,
            state: 'inactive',
            eligible: false,
          },
        ])
      );
      for (const option of options) {
        expect(Object.keys(option).sort()).toEqual([
          'eligible',
          'organizationId',
          'personId',
          'role',
          'state',
        ]);
        expect(Object.getPrototypeOf(option)).toBe(Object.prototype);
      }
      expect(
        await f.facade.membershipOptions({ email: 'unknown@synthetic.test' })
      ).toEqual([]);
      expect(f.users.reservedId('unknown@synthetic.test')).toBeUndefined();
    });
    it('reserves initial master identity once and shares it with People repositories', async () => {
      const f = await fixture();
      const [first, concurrent] = await Promise.all([
        f.facade.membershipOptions({ email: masterEmail }),
        f.facade.membershipOptions({ email: masterEmail }),
      ]);
      expect(first).toEqual(concurrent);
      expect(first[0]).toMatchObject({ role: 'master', eligible: true, state: 'active' });
      expect(f.users.reservedId(masterEmail)).toBe(first[0].personId);
      expect(await f.users.find(first[0].personId)).toBeNull();
      expect(
        await f.unit.read(() => f.facade.membershipOptions({ email: masterEmail }))
      ).toEqual(first);
      expect(await f.facade.displayReferences(f.context, [first[0].personId])).toEqual([
        { id: first[0].personId, displayName: null },
      ]);
    });
    it('resolves active participant and own acting profile with minimal detached DTOs', async () => {
      const f = await fixture();
      const expected = {
        personId: f.teacherId,
        profileId: f.profileId,
        role: Role.TEACHER,
        state: 'active',
      };
      const participant = await f.facade.participant(
        f.context,
        f.profileId,
        Role.TEACHER
      );
      expect(participant).toEqual(expected);
      participant.personId = 'changed-by-consumer';
      expect(
        await f.facade.ownParticipant({
          ...f.context,
          email: teacherEmail,
          role: Role.TEACHER,
        })
      ).toEqual(expected);
      expect(
        await f.facade.displayReferences(f.context, [f.teacherId, f.teacherId])
      ).toEqual([
        { id: f.teacherId, displayName: 'Synthetic Person' },
        { id: f.teacherId, displayName: 'Synthetic Person' },
      ]);
    });
  });
  describe('PRD — FR-015 academic relationship labels', () => {
    it('projects only supplied profile IDs in order, preserves historical labels and leaves directories restricted', async () => {
      const f = await fixture();
      await f.unit.write(() =>
        f.profile(f.organizationId, f.profileId, f.teacherId, 'inactive')
      );
      const actor = { ...f.context, email: teacherEmail, role: Role.TEACHER };
      expect(
        await f.facade.authorizedProfileDisplays(actor, Role.TEACHER, [
          f.profileId,
          f.otherProfileId,
          f.profileId,
          f.teacherId,
        ])
      ).toEqual([
        { id: f.profileId, displayName: 'Synthetic Person' },
        { id: f.otherProfileId, displayName: null },
        { id: f.profileId, displayName: 'Synthetic Person' },
        { id: f.teacherId, displayName: null },
      ]);
      expect(
        await f.facade.authorizedProfileDisplays(actor, Role.STUDENT, [f.profileId])
      ).toEqual([{ id: f.profileId, displayName: null }]);
      await expect(f.facade.displayReferences(actor, [f.otherId])).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(
        f.facade.authorizedProfileDisplays(actor, Role.MASTER, [f.profileId])
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        f.facade.authorizedProfileDisplays(
          { ...actor, masterId: f.otherOrganizationId },
          Role.TEACHER,
          [f.otherProfileId]
        )
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    });
    it('deduplicates name resolution and propagates infrastructure failures rather than returning an invented null', async () => {
      const f = await fixture();
      const repository = new MemoryPeopleReferencesRepository(f.database);
      const facade = new PeopleReferencesService(repository, f.unit);
      const display = jest.spyOn(repository, 'displayName');
      expect(
        await facade.authorizedProfileDisplays(f.context, Role.TEACHER, [
          f.profileId,
          f.profileId,
        ])
      ).toHaveLength(2);
      expect(display).toHaveBeenCalledTimes(1);
      display.mockRejectedValueOnce(new Error('synthetic storage unavailable'));
      await expect(
        facade.authorizedProfileDisplays(f.context, Role.TEACHER, [f.profileId])
      ).rejects.toThrow('synthetic storage unavailable');
    });
  });
  describe('EDGE CASES — BR-001/003 and consistent publication', () => {
    it('hides foreign/missing/inactive profiles and rejects ineligible actors and participants', async () => {
      const f = await fixture();
      for (const id of [f.otherProfileId, randomUUID()])
        await expect(
          f.facade.participant(f.context, id, Role.TEACHER)
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      for (const state of ['pending', 'inactive']) {
        await f.unit.write(() =>
          f.profile(f.organizationId, f.profileId, f.teacherId, state)
        );
        await expect(
          f.facade.participant(f.context, f.profileId, Role.TEACHER)
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
      await expect(
        f.facade.ownParticipant({ ...f.context, email: teacherEmail, role: Role.WORKER })
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
      await expect(
        f.facade.displayReferences({ ...f.context, masterId: f.otherOrganizationId }, [])
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
      await f.unit.write(async () => {
        await f.profile(f.organizationId, f.profileId, f.teacherId);
        await f.organization(f.organizationId, cnpjs[0], [
          { email: masterEmail, role: Role.MASTER, state: State.ACTIVE },
          { email: teacherEmail, role: Role.TEACHER, state: State.INACTIVE },
        ]);
      });
      await expect(
        f.facade.participant(f.context, f.profileId, Role.TEACHER)
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
    it('authorizes all projections before returning names and protects master profiles', async () => {
      const f = await fixture();
      const [master] = await f.facade.membershipOptions({ email: masterEmail });
      const actor = { ...f.context, email: teacherEmail, role: Role.TEACHER };
      expect(await f.facade.displayReferences(actor, [f.teacherId])).toHaveLength(1);
      for (const ids of [[f.otherId], [f.teacherId, f.otherId], [master.personId]])
        await expect(f.facade.displayReferences(actor, ids)).rejects.toMatchObject({
          code: 'NOT_FOUND',
        });
      await f.unit.write(() =>
        f.organization(f.organizationId, cnpjs[0], [
          { email: masterEmail, role: Role.MASTER, state: State.ACTIVE },
          { email: teacherEmail, role: Role.ADMINISTRATOR, state: State.ACTIVE },
          { email: otherEmail, role: Role.WORKER, state: State.PENDING },
        ])
      );
      const administrator = {
        ...f.context,
        email: teacherEmail,
        role: Role.ADMINISTRATOR,
      };
      expect(await f.facade.displayReferences(administrator, [f.otherId])).toHaveLength(
        1
      );
      await expect(
        f.facade.displayReferences(administrator, [master.personId])
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        f.facade.participant(administrator, randomUUID(), Role.MASTER)
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
    it('retains one snapshot across nested facade calls and observes later publication afterwards', async () => {
      const f = await fixture();
      let entered!: () => void;
      let resume!: () => void;
      const reading = new Promise<void>(resolve => {
        entered = resolve;
      });
      const published = new Promise<void>(resolve => {
        resume = resolve;
      });
      const result = f.unit.read(async () => {
        const before = await f.facade.participant(f.context, f.profileId, Role.TEACHER);
        entered();
        await published;
        expect(await f.facade.participant(f.context, f.profileId, Role.TEACHER)).toEqual(
          before
        );
      });
      await reading;
      await f.unit.write(() =>
        f.profile(f.organizationId, f.profileId, f.teacherId, 'inactive')
      );
      resume();
      await result;
      await expect(
        f.facade.participant(f.context, f.profileId, Role.TEACHER)
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
    it('participates in existing write and discards a reserved identity on outer failure', async () => {
      const f = await fixture();
      await expect(
        f.unit.write(async () => {
          const options = await f.facade.membershipOptions({ email: masterEmail });
          expect(f.users.reservedId(masterEmail)).toBe(options[0].personId);
          throw new Error('synthetic failure');
        })
      ).rejects.toThrow('synthetic failure');
      expect(f.users.reservedId(masterEmail)).toBeUndefined();
      expect(await f.facade.membershipOptions({ email: masterEmail })).toHaveLength(1);
    });
  });
});
