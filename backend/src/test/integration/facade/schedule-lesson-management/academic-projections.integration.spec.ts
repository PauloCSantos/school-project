import { randomUUID } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { ContextualAuthorizationService } from '@/modules/@shared/application/services/contextual-authorization.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { RoleUsersEnum, ErrorKindEnum } from '@/modules/@shared/enums/enums';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';
import type { AcademicStructureQueryFacade } from '@/modules/schedule-lesson-management/application/academic-query.public';
import type { AcademicStructureFacade } from '@/modules/schedule-lesson-management/application/public';
import { CanonicalLessonService } from '@/modules/schedule-lesson-management/application/usecases/lesson/canonical.service';
import { LessonStructureFacade } from '@/modules/schedule-lesson-management/application/usecases/lesson/structure.facade';
import UpdateLesson from '@/modules/schedule-lesson-management/application/usecases/lesson/update.usecase';
import Lesson from '@/modules/schedule-lesson-management/domain/entity/lesson.entity';
import MemoryLessonRepository from '@/modules/schedule-lesson-management/infrastructure/repositories/memory-repository/lesson.repository';

async function fixture() {
  const database = new MemoryDatabase();
  const unit = new MemoryUnitOfWork(database);
  const lessons = new MemoryLessonRepository(undefined, database);
  const tenant = randomUUID(),
    otherTenant = randomUUID();
  const identity = {
    master: randomUUID(),
    administrator: randomUUID(),
    teacher: randomUUID(),
    otherTeacher: randomUUID(),
    student: randomUUID(),
    colleague: randomUUID(),
    worker: randomUUID(),
  };
  const roles = {
    master: RoleUsersEnum.MASTER,
    administrator: RoleUsersEnum.ADMINISTRATOR,
    teacher: RoleUsersEnum.TEACHER,
    otherTeacher: RoleUsersEnum.TEACHER,
    student: RoleUsersEnum.STUDENT,
    colleague: RoleUsersEnum.STUDENT,
    worker: RoleUsersEnum.WORKER,
  };
  const actor = (key: keyof typeof identity, masterId = tenant): TokenData => ({
    masterId,
    email: key.toLowerCase() + '@example.test',
    role: roles[key],
  });
  await unit.write(async () => {
    const tenants = database.collection('tenants', () => new Map());
    const identities = database.collection('personIdentities', () => new Map());
    const memberships = database.collection('tenantMemberships', () => new Map());
    for (const organization of [tenant, otherTenant]) {
      tenants.set(organization, { id: organization });
      memberships.set(
        organization,
        new Map(
          Object.keys(identity).map((key, index) => [
            index,
            { ...actor(key as keyof typeof identity), state: 'active' },
          ])
        )
      );
      for (const key of Object.keys(identity) as (keyof typeof identity)[]) {
        identities.set(actor(key).email, identity[key]);
        const profiles = database.collection(roles[key] + 'Profiles', () => new Map());
        if (!profiles.has(organization)) profiles.set(organization, new Map());
        profiles.get(organization).set(identity[key], {
          id: identity[key],
          userId: identity[key],
          state: 'active',
        });
      }
    }
  });
  const people = new PeopleReferencesService(
    new MemoryPeopleReferencesRepository(database),
    unit
  );
  const authorization = new ContextualAuthorizationService(people);
  authorization.register('lesson', lessons);
  const policies = new PoliciesService();
  policies.configureResources(authorization);
  const canonical = new CanonicalLessonService(unit, lessons, policies, lessons, people);
  const facade: AcademicStructureFacade & AcademicStructureQueryFacade =
    new LessonStructureFacade(canonical, new UpdateLesson(lessons, policies), unit);
  const first = new Lesson({
    name: 'Álgebra I',
    duration: 60,
    teacher: identity.teacher,
    subject: randomUUID(),
    semester: 1,
    studentsList: [identity.student, identity.colleague],
    meetings: [{ id: randomUUID(), weekday: 'monday', startTime: '08:00' }],
    days: [],
    times: [],
  });
  const second = new Lesson({
    name: 'Geometria II',
    duration: 60,
    teacher: identity.otherTeacher,
    subject: randomUUID(),
    semester: 2,
    studentsList: [identity.colleague],
    days: [],
    times: [],
  });
  await unit.write(async () => {
    await lessons.create(tenant, first);
    await lessons.create(tenant, second);
  });
  return { facade, actor, identity, first, second, otherTenant, unit, lessons, tenant };
}

describe('Academic lesson projections through the public structure facade', () => {
  it('PRD ADR-0021: academic projection traverses all canonical pages', async () => {
    const { facade, actor, identity, first, unit, lessons, tenant } = await fixture();
    await unit.write(async () => {
      for (let index = 0; index < 101; index++) {
        await lessons.create(
          tenant,
          new Lesson({
            name: 'Additional lesson ' + index,
            duration: 60,
            teacher: identity.teacher,
            subject: first.subject,
            semester: index % 2 === 0 ? 1 : 2,
            studentsList: [],
            days: [],
            times: [],
          })
        );
      }
    });
    const rows = await facade.listAcademicLessons(actor('master'));
    expect(rows).toHaveLength(103);
    expect(new Set(rows.map(row => row.id)).size).toBe(103);
    expect(
      rows.every(row => typeof row.name === 'string' && [1, 2].includes(row.semester))
    ).toBe(true);
  });

  it('PRD FR-012: institutional reads preserve canonical names and both semesters without exposing entity fields', async () => {
    const { facade, actor, first, second } = await fixture();
    for (const manager of ['master', 'administrator'] as const) {
      const all = await facade.listAcademicLessons(actor(manager));
      expect(all).toHaveLength(2);
      expect(all).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: first.id.value, name: 'Álgebra I', semester: 1 }),
          expect.objectContaining({
            id: second.id.value,
            name: 'Geometria II',
            semester: 2,
          }),
        ])
      );
      const detail = await facade.getAcademicLesson(actor(manager), first.id.value);
      expect(Object.keys(detail).sort()).toEqual([
        'id',
        'meetings',
        'name',
        'semester',
        'state',
        'studentIds',
        'teacherId',
        'version',
      ]);
      expect(detail).toEqual(all.find(row => row.id === first.id.value));
    }
  });

  it('PRD BR-004/005: teacher and student projections retain authorized lessons and student identity scope', async () => {
    const { facade, actor, identity, first, second } = await fixture();
    for (const reader of ['teacher', 'student'] as const) {
      const all = await facade.listAcademicLessons(actor(reader));
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({
        id: first.id.value,
        name: 'Álgebra I',
        semester: 1,
      });
      expect(await facade.getAcademicLesson(actor(reader), first.id.value)).toEqual(
        all[0]
      );
      await expect(
        facade.getAcademicLesson(actor(reader), second.id.value)
      ).rejects.toMatchObject({ kind: ErrorKindEnum.NOT_FOUND });
    }
    expect(
      (await facade.getAcademicLesson(actor('teacher'), first.id.value)).studentIds
    ).toEqual([identity.student, identity.colleague]);
    expect(
      (await facade.getAcademicLesson(actor('student'), first.id.value)).studentIds
    ).toEqual([identity.student]);
  });

  it('EDGE CASES BR-001/004: another tenant and a worker cannot read lesson projections', async () => {
    const { facade, actor, first, otherTenant } = await fixture();
    expect(await facade.listAcademicLessons(actor('master', otherTenant))).toEqual([]);
    await expect(
      facade.getAcademicLesson(actor('master', otherTenant), first.id.value)
    ).rejects.toMatchObject({ kind: ErrorKindEnum.NOT_FOUND });
    await expect(facade.listAcademicLessons(actor('worker'))).rejects.toMatchObject({
      kind: ErrorKindEnum.FORBIDDEN,
    });
    await expect(
      facade.getAcademicLesson(actor('worker'), first.id.value)
    ).rejects.toMatchObject({ kind: ErrorKindEnum.FORBIDDEN });
  });

  it('PRD ADR-0009: detached results and teacher changes preserve the same full public projection', async () => {
    const { facade, actor, identity, first } = await fixture();
    const reference = await facade.getAcademicLesson(actor('master'), first.id.value);
    reference.name = 'Consumer edit';
    reference.semester = 2;
    reference.studentIds.length = 0;
    reference.meetings[0].startTime = '10:00';
    const next = await facade.getAcademicLesson(actor('master'), first.id.value);
    expect(next).toMatchObject({
      name: 'Álgebra I',
      semester: 1,
      studentIds: [identity.student, identity.colleague],
      meetings: [{ startTime: '08:00' }],
      version: 1,
    });
    const changed = await facade.changeTeacher(actor('master'), {
      lessonId: first.id.value,
      teacherId: identity.otherTeacher,
      version: 1,
    });
    expect(changed).toMatchObject({ teacherId: identity.otherTeacher, version: 2 });
    const legacyKeys = ['id', 'meetings', 'state', 'studentIds', 'teacherId', 'version'];
    expect(Object.keys(changed).sort()).toEqual(legacyKeys);
    expect(changed).toEqual(await facade.getLesson(actor('master'), first.id.value));
    const legacyRows = await facade.listLessons(actor('master'));
    expect(Object.keys(legacyRows[0]).sort()).toEqual(legacyKeys);
    const academic = await facade.getAcademicLesson(actor('master'), first.id.value);
    expect(academic).toEqual({ ...changed, name: 'Álgebra I', semester: 1 });
  });
});
