import type { AcademicRoutineQueryFacade } from '@/modules/evaluation-note-attendance-management/application/academic-query.public';
import { AcademicRoutineService } from '@/modules/evaluation-note-attendance-management/application/services/academic-routine.facade';
import { AcademicRecordsService } from '@/modules/evaluation-note-attendance-management/application/services/academic-records.service';
import { EvaluationTransferFacade } from '@/modules/evaluation-note-attendance-management/application/services/evaluation-transfer.facade';
import Attendance, {
  AttendanceProps,
} from '@/modules/evaluation-note-attendance-management/domain/entity/attendance.entity';
import MemoryAttendanceRepository from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/attendance.repository';
import MemoryEvaluationRepository from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/evaluation.repository';
import MemoryNoteRepository from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/note.repository';
import { MemoryRecordsState } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/records-state.repository';
import { randomUUID } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { ContextualAuthorizationService } from '@/modules/@shared/application/services/contextual-authorization.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { RoleUsersEnum, ErrorKindEnum, StatesEnum } from '@/modules/@shared/enums/enums';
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

async function fixture(beforeRead?: () => Promise<void>) {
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
  const attendances = new MemoryAttendanceRepository(undefined, database);
  const evaluations = new MemoryEvaluationRepository(undefined, database);
  const notes = new MemoryNoteRepository(undefined, database);
  const records = new AcademicRecordsService(
    {
      read: work =>
        unit.read(async () => {
          await beforeRead?.();
          return work();
        }),
      write: work => unit.write(work),
    },
    evaluations,
    notes,
    attendances,
    facade,
    policies,
    people,
    new MemoryRecordsState(database)
  );
  const routine = new AcademicRoutineService(
    records,
    new EvaluationTransferFacade(evaluations, facade, unit, policies)
  );
  const query: AcademicRoutineQueryFacade = routine;
  const input = {
    lessonId: first.id.value,
    dateFrom: '2026-10-01',
    dateTo: '2026-10-31',
  };
  const add = async (overrides: Partial<AttendanceProps> = {}, organization = tenant) => {
    const row = new Attendance({
      lesson: first.id.value,
      student: identity.colleague,
      date: new Date('2026-10-19'),
      day: 'mon',
      hour: '08:00',
      present: false,
      ...overrides,
    });
    await unit.write(() => attendances.create(organization, row));
    return row;
  };
  return {
    facade,
    query,
    routine,
    input,
    add,
    actor,
    identity,
    first,
    second,
    otherTenant,
    unit,
    lessons,
    tenant,
    attendances,
  };
}

describe('Academic attendance occurrence query through the public routine facade', () => {
  it('PRD FR-012 D-047: counts a colleague occurrence for a student without a record while individual reads remain private', async () => {
    const { query, routine, input, add, actor, identity } = await fixture();
    const colleague = await add();
    expect(await query.countAttendanceOccurrences(actor('student'), input)).toBe(1);
    expect(await routine.listAttendance(actor('student'))).toEqual([]);
    const own = await add({ student: identity.student, present: true });
    expect(await query.countAttendanceOccurrences(actor('student'), input)).toBe(1);
    const individual = await routine.listAttendance(actor('student'));
    expect(individual.map(row => row.id)).toEqual([own.id.value]);
    expect(individual[0].studentId).toBe(identity.student);
    expect(individual.some(row => row.id === colleague.id.value)).toBe(false);
  });

  it('PRD: deduplicates students and counts distinct times, explicit absences and inclusive boundaries, excluding inactive/pending/other lessons', async () => {
    const { query, input, add, actor, identity, second } = await fixture();
    await add();
    await add({ student: identity.student, present: true });
    await add({ hour: '09:00', present: true });
    await add({ date: new Date(input.dateFrom) });
    await add({ date: new Date(input.dateTo) });
    await add({ date: new Date('2026-09-30') });
    await add({ date: new Date('2026-11-01') });
    await add({ hour: '10:00', state: StatesEnum.INACTIVE });
    await add({ hour: '11:00', state: StatesEnum.PENDING });
    await add({ lesson: second.id.value });
    for (const reader of ['master', 'administrator', 'teacher', 'student'] as const)
      expect(await query.countAttendanceOccurrences(actor(reader), input)).toBe(4);
    expect(
      await query.countAttendanceOccurrences(actor('student'), {
        ...input,
        dateFrom: '2026-10-19',
        dateTo: '2026-10-19',
      })
    ).toBe(2);
    expect(
      await query.countAttendanceOccurrences(actor('student'), {
        ...input,
        dateFrom: '2026-10-20',
        dateTo: '2026-10-20',
      })
    ).toBe(0);
  });

  it('EDGE CASES: scans more than a hundred individual records without an HTTP page limit', async () => {
    const { query, input, add, actor, identity } = await fixture();
    for (let index = 0; index < 105; index++) {
      const date = new Date(Date.UTC(2026, 0, index + 1));
      await add({ date });
      await add({ date, student: identity.student, present: true });
    }
    expect(
      await query.countAttendanceOccurrences(actor('student'), {
        ...input,
        dateFrom: '2026-01-01',
        dateTo: '2026-12-31',
      })
    ).toBe(105);
  });

  it('PRD BR-001/004: tenant and lesson scope remain safe and workers are forbidden', async () => {
    const { query, input, add, actor, otherTenant, second } = await fixture();
    await add({}, otherTenant);
    expect(await query.countAttendanceOccurrences(actor('master'), input)).toBe(0);
    for (const [token, id] of [
      [actor('master', otherTenant), input.lessonId],
      [actor('master'), randomUUID()],
      [actor('teacher'), second.id.value],
      [actor('student'), second.id.value],
    ] as const)
      await expect(
        query.countAttendanceOccurrences(token, { ...input, lessonId: id })
      ).rejects.toMatchObject({ kind: ErrorKindEnum.NOT_FOUND });
    await expect(
      query.countAttendanceOccurrences(actor('worker'), input)
    ).rejects.toMatchObject({ kind: ErrorKindEnum.FORBIDDEN });
  });

  it('PRD: teacher transfer and student removal revoke current authority over retained history', async () => {
    const { query, input, add, actor, unit, lessons, tenant, first, identity } =
      await fixture();
    await add();
    await unit.write(async () => {
      const lesson = (await lessons.find(tenant, first.id.value))!;
      lesson.teacher = identity.otherTeacher;
      lesson.removeStudent(identity.student);
      await lessons.update(tenant, first.id.value, lesson);
    });
    for (const reader of ['teacher', 'student'] as const)
      await expect(
        query.countAttendanceOccurrences(actor(reader), input)
      ).rejects.toMatchObject({ kind: ErrorKindEnum.NOT_FOUND });
    expect(await query.countAttendanceOccurrences(actor('otherTeacher'), input)).toBe(1);
    expect(await query.countAttendanceOccurrences(actor('colleague'), input)).toBe(1);
  });

  it.each([
    { lessonId: 'invalid' },
    { lessonId: undefined },
    { dateFrom: '2026-02-30' },
    { dateTo: '2026-13-01' },
    { dateFrom: '2026-1-01' },
    { dateTo: 'invalid' },
    { dateFrom: undefined },
    { dateTo: 12 },
    { studentId: randomUUID() },
  ])('EDGE CASES: invalid query %j returns 400 before authorization', async invalid => {
    const { query, input, actor } = await fixture();
    await expect(
      query.countAttendanceOccurrences(actor('worker'), {
        ...input,
        ...invalid,
      } as typeof input)
    ).rejects.toMatchObject({ kind: ErrorKindEnum.BAD_REQUEST });
  });

  it('EDGE CASES: reversed interval returns 422; real leap dates and empty sets are accepted', async () => {
    const { query, input, actor } = await fixture();
    await expect(
      query.countAttendanceOccurrences(actor('master'), {
        ...input,
        dateFrom: '2026-10-31',
        dateTo: '2026-10-01',
      })
    ).rejects.toMatchObject({ kind: ErrorKindEnum.VALIDATION });
    expect(
      await query.countAttendanceOccurrences(actor('student'), {
        ...input,
        dateFrom: '2024-02-29',
        dateTo: '2024-02-29',
      })
    ).toBe(0);
  });

  it('PRD ADR-0020/0021: authorization and attendance share one published snapshot during concurrent removal', async () => {
    let signal!: () => void, resume!: () => void;
    const started = new Promise<void>(resolve => {
      signal = resolve;
    });
    const release = new Promise<void>(resolve => {
      resume = resolve;
    });
    // Suspend the real unit-of-work boundary after its snapshot opens.
    const {
      query,
      input,
      add,
      actor,
      unit,
      lessons,
      tenant,
      first,
      identity,
      attendances,
    } = await fixture(async () => {
      signal();
      await release;
    });
    const attendance = await add();
    const reader = query.countAttendanceOccurrences(actor('student'), input);
    await started;
    await unit.write(async () => {
      const lesson = (await lessons.find(tenant, first.id.value))!;
      lesson.removeStudent(identity.student);
      await lessons.update(tenant, first.id.value, lesson);
      attendance.deactivate();
      await attendances.update(tenant, attendance);
    });
    resume();
    expect(await reader).toBe(1);
    await expect(
      query.countAttendanceOccurrences(actor('student'), input)
    ).rejects.toMatchObject({ kind: ErrorKindEnum.NOT_FOUND });
  });
});
