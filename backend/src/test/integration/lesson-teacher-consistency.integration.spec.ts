import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { randomUUID } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { ContextualAuthorizationService } from '@/modules/@shared/application/services/contextual-authorization.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import Lesson from '@/modules/schedule-lesson-management/domain/entity/lesson.entity';
import Evaluation from '@/modules/evaluation-note-attendance-management/domain/entity/evaluation.entity';
import MemoryLessonRepository from '@/modules/schedule-lesson-management/infrastructure/repositories/memory-repository/lesson.repository';
import MemoryEvaluationRepository from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/evaluation.repository';
import { CanonicalLessonService } from '@/modules/schedule-lesson-management/application/usecases/lesson/canonical.service';
import { TeacherTransferCoordinator } from '@/application/coordination/teacher-transfer.coordinator';
import { LessonStructureFacade } from '@/modules/schedule-lesson-management/application/usecases/lesson/structure.facade';
import UpdateLesson from '@/modules/schedule-lesson-management/application/usecases/lesson/update.usecase';
import { EvaluationTransferFacade } from '@/modules/evaluation-note-attendance-management/application/services/evaluation-transfer.facade';
import CreateEvaluation from '@/modules/evaluation-note-attendance-management/application/usecases/evaluation/create.usecase';
import UpdateEvaluation from '@/modules/evaluation-note-attendance-management/application/usecases/evaluation/update.usecase';
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(r => {
    resolve = r;
  });
  return { promise, resolve };
};

describe('D-030 unit of publication and read isolation', () => {
  let database: MemoryDatabase,
    lessons: MemoryLessonRepository,
    evaluations: MemoryEvaluationRepository,
    service: TeacherTransferCoordinator,
    policies: PoliciesService,
    token: TokenData,
    lesson: Lesson,
    teacher: string,
    nextTeacher: string;
  beforeEach(async () => {
    database = new MemoryDatabase();
    lessons = new MemoryLessonRepository(undefined, database);
    evaluations = new MemoryEvaluationRepository(undefined, database);
    token = {
      email: 'master@example.test',
      role: RoleUsersEnum.MASTER,
      masterId: randomUUID(),
    };
    teacher = randomUUID();
    nextTeacher = randomUUID();
    database
      .collection('tenants', () => new Map())
      .set(token.masterId, { id: token.masterId });
    const masterPerson = randomUUID();
    database
      .collection('personIdentities', () => new Map())
      .set(token.email, masterPerson);
    database
      .collection('tenantMemberships', () => new Map())
      .set(
        token.masterId,
        new Map([
          [0, { email: token.email, role: 'master', state: 'active' }],
          [1, { email: 'teacher@example.test', role: 'teacher', state: 'active' }],
          [2, { email: 'next@example.test', role: 'teacher', state: 'active' }],
        ])
      );
    const identities = database.collection('personIdentities', () => new Map());
    identities.set('teacher@example.test', teacher);
    identities.set('next@example.test', nextTeacher);
    database
      .collection('teacherProfiles', () => new Map())
      .set(
        token.masterId,
        new Map(
          [teacher, nextTeacher].map(id => [id, { id, userId: id, state: 'active' }])
        )
      );
    const authorization = new ContextualAuthorizationService(
      new PeopleReferencesService(
        new MemoryPeopleReferencesRepository(database),
        new MemoryUnitOfWork(database)
      )
    );
    authorization.register('lesson', lessons);
    authorization.register('evaluation', evaluations);
    authorization.register('teacher', {
      find: async (_tenant: string, id: string) =>
        [teacher, nextTeacher].includes(id)
          ? { id: { value: id }, isActive: true }
          : null,
    });
    policies = new PoliciesService();
    policies.configureResources(authorization);
    const unitOfWork = new MemoryUnitOfWork(database);
    const people = new PeopleReferencesService(
      new MemoryPeopleReferencesRepository(database),
      unitOfWork
    );
    const canonical = new CanonicalLessonService(
      unitOfWork,
      lessons,
      policies,
      lessons,
      people
    );
    const structure = new LessonStructureFacade(
      canonical,
      new UpdateLesson(lessons, policies),
      unitOfWork
    );
    service = new TeacherTransferCoordinator(
      structure,
      new EvaluationTransferFacade(evaluations, structure, unitOfWork, policies),
      unitOfWork
    );
    lesson = new Lesson({
      name: 'Álgebra',
      duration: 60,
      teacher,
      subject: randomUUID(),
      semester: 1,
      studentsList: [],
      days: [],
      times: [],
    });
    await database.write(async () => {
      await lessons.create(token.masterId, lesson);
    });
  });
  it('ADR-0016: public structure reads the complete authorized set and returns detached references', async () => {
    const unit = new MemoryUnitOfWork(database);
    const people = new PeopleReferencesService(
      new MemoryPeopleReferencesRepository(database),
      unit
    );
    const canonical = new CanonicalLessonService(
      unit,
      lessons,
      policies,
      lessons,
      people
    );
    const structure = new LessonStructureFacade(
      canonical,
      new UpdateLesson(lessons, policies),
      unit
    );
    await unit.write(async () => {
      for (let i = 0; i < 101; i++)
        await lessons.create(
          token.masterId,
          new Lesson({
            name: 'Aula ' + i,
            duration: 60,
            teacher,
            subject: lesson.subject,
            semester: 1,
            studentsList: [],
            days: [],
            times: [],
          })
        );
    });
    const all = await structure.listLessons(token);
    expect(all).toHaveLength(102);
    expect(new Set(all.map(item => item.id)).size).toBe(102);
    const reference = await structure.getLesson(token, lesson.id.value);
    expect(Object.keys(reference).sort()).toEqual([
      'id',
      'meetings',
      'state',
      'studentIds',
      'teacherId',
      'version',
    ]);
    reference.studentIds.push(randomUUID());
    reference.meetings.push({ id: randomUUID(), weekday: 'monday', startTime: '08:00' });
    expect((await structure.getLesson(token, lesson.id.value)).studentIds).toEqual([]);
    expect((await structure.getLesson(token, lesson.id.value)).meetings).toEqual([]);
    await expect(
      structure.changeTeacher(token, {
        lessonId: lesson.id.value,
        teacherId: nextTeacher,
        version: 999,
      })
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect((await structure.getLesson(token, lesson.id.value)).teacherId).toBe(teacher);
  });
  it('D-024: shared PATCH keeps explicit pending compatibility without duplicating mutation rules', async () => {
    await database.write(async () => {
      lesson.reactivate(true);
      await lessons.update(token.masterId, lesson.id.value, lesson);
    });
    const result = await service.patch(
      token,
      lesson.id.value,
      { name: 'Canonical pending' },
      '"2"'
    );
    expect(result.data.state).toBe('pending');
    expect(result.meta.version).toBe(3);
    await new UpdateLesson(lessons, policies).execute(
      { id: lesson.id.value, name: 'Legacy confirmed' },
      token
    );
    expect((await lessons.find(token.masterId, lesson.id.value))!.state).toBe('active');
    expect(lessons.version(token.masterId, lesson.id.value)).toBe(4);
  });
  it.each([0, 1, 12])(
    'AC-FR-009-01: transfers %i evaluations including retained inactive, leaves other lesson/tenant unchanged',
    async count => {
      const own: Evaluation[] = [];
      const external = new Evaluation({
        lesson: lesson.id.value,
        teacher,
        type: 'Prova',
        value: 9,
      });
      const independent = new Evaluation({
        lesson: randomUUID(),
        teacher,
        type: 'Prova',
        value: 8,
      });
      await database.write(async () => {
        for (let i = 0; i < count; i++) {
          const e = new Evaluation({
            lesson: lesson.id.value,
            teacher,
            type: 'Prova',
            value: 10,
          });
          if (i === 0) e.deactivate();
          own.push(e);
          await evaluations.create(token.masterId, e);
        }
        await evaluations.create('other-tenant', external);
        await evaluations.create(token.masterId, independent);
      });
      await service.patch(token, lesson.id.value, { teacherId: nextTeacher }, '"1"');
      const after = await evaluations.findByLesson(token.masterId, lesson.id.value);
      expect(after.map(e => [e.id.value, e.teacher, e.state, e.value])).toEqual(
        own.map(e => [e.id.value, nextTeacher, e.state, e.value])
      );
      expect((await evaluations.find('other-tenant', external.id.value))!.teacher).toBe(
        teacher
      );
      expect(
        (await evaluations.find(token.masterId, independent.id.value))!.teacher
      ).toBe(teacher);
      expect((await lessons.find(token.masterId, lesson.id.value))!.teacher).toBe(
        nextTeacher
      );
    }
  );
  it('NFR-003: suspended writer and long reader never observe another operation candidate or split roots', async () => {
    const evaluation = new Evaluation({
      lesson: lesson.id.value,
      teacher,
      type: 'Prova',
      value: 10,
    });
    await database.write(async () => {
      await evaluations.create(token.masterId, evaluation);
    });
    const prepared = deferred(),
      continueWrite = deferred(),
      readerStarted = deferred(),
      continueRead = deferred();
    const reader = database.read(async () => {
      const l = await lessons.find(token.masterId, lesson.id.value);
      readerStarted.resolve();
      await continueRead.promise;
      const e = await evaluations.find(token.masterId, evaluation.id.value);
      return [l!.teacher, e!.teacher];
    });
    await readerStarted.promise;
    const original = evaluations.update.bind(evaluations);
    const spy = jest
      .spyOn(evaluations, 'update')
      .mockImplementationOnce(async (tenant, e) => {
        await original(tenant, e);
        prepared.resolve();
        await continueWrite.promise;
        return e;
      });
    const writer = service.patch(
      token,
      lesson.id.value,
      { teacherId: nextTeacher },
      '"1"'
    );
    await prepared.promise;
    expect(
      await database.read(async () => [
        (await lessons.find(token.masterId, lesson.id.value))!.teacher,
        (await evaluations.find(token.masterId, evaluation.id.value))!.teacher,
      ])
    ).toEqual([teacher, teacher]);
    continueWrite.resolve();
    await writer;
    spy.mockRestore();
    continueRead.resolve();
    expect(await reader).toEqual([teacher, teacher]);
    expect(
      await database.read(async () => [
        (await lessons.find(token.masterId, lesson.id.value))!.teacher,
        (await evaluations.find(token.masterId, evaluation.id.value))!.teacher,
      ])
    ).toEqual([nextTeacher, nextTeacher]);
  });
  it('D-030: queued evaluation creation revalidates after transfer and cannot publish stale teacher', async () => {
    const prepared = deferred(),
      release = deferred();
    const blocker = database.write(async () => {
      prepared.resolve();
      await release.promise;
    });
    await prepared.promise;
    const transfer = service.patch(
      token,
      lesson.id.value,
      { teacherId: nextTeacher },
      '"1"'
    );
    const create = new CreateEvaluation(evaluations, policies).execute(
      { lesson: lesson.id.value, teacher, type: 'Prova', value: 10 },
      token
    );
    const rejected = expect(create).rejects.toThrow('professor');
    release.resolve();
    await blocker;
    await transfer;
    await rejected;
    expect(await evaluations.findByLesson(token.masterId, lesson.id.value)).toEqual([]);
    expect((await lessons.find(token.masterId, lesson.id.value))!.teacher).toBe(
      nextTeacher
    );
  });
  it('D-030: creation queued first is included in subsequent transfer; edit revalidates final lesson/teacher combination', async () => {
    const created = await new CreateEvaluation(evaluations, policies).execute(
      { lesson: lesson.id.value, teacher, type: 'Prova', value: 10 },
      token
    );
    const prepared = deferred(),
      release = deferred();
    const blocker = database.write(async () => {
      prepared.resolve();
      await release.promise;
    });
    await prepared.promise;
    const transfer = service.patch(
      token,
      lesson.id.value,
      { teacherId: nextTeacher },
      '"1"'
    );
    const edit = new UpdateEvaluation(evaluations, policies).execute(
      { id: created.id, teacher, value: 8 },
      token
    );
    const rejected = expect(edit).rejects.toThrow('professor');
    release.resolve();
    await blocker;
    await transfer;
    await rejected;
    expect((await evaluations.find(token.masterId, created.id))!.value).toBe(10);
    expect((await evaluations.find(token.masterId, created.id))!.teacher).toBe(
      nextTeacher
    );
    await new UpdateEvaluation(evaluations, policies).execute(
      { id: created.id, value: 8 },
      token
    );
    const other = new Lesson({
      name: 'Outra turma',
      duration: 60,
      teacher,
      subject: randomUUID(),
      semester: 1,
      studentsList: [],
      days: [],
      times: [],
    });
    await database.write(async () => {
      await lessons.create(token.masterId, other);
    });
    await expect(
      new UpdateEvaluation(evaluations, policies).execute(
        { id: created.id, lesson: other.id.value },
        token
      )
    ).rejects.toThrow('professor');
    expect((await evaluations.find(token.masterId, created.id))!.lesson).toBe(
      lesson.id.value
    );
  });
  it('NFR-003: failed transfer drops evaluation/lesson/version writes and successful retry remains possible', async () => {
    const e = new Evaluation({
      lesson: lesson.id.value,
      teacher,
      type: 'Prova',
      value: 10,
    });
    await database.write(async () => {
      await evaluations.create(token.masterId, e);
    });
    const original = lessons.update.bind(lessons);
    const spy = jest.spyOn(lessons, 'update').mockImplementationOnce(async (...args) => {
      await original(...args);
      throw Error('failure after prepared lesson');
    });
    await expect(
      service.patch(token, lesson.id.value, { teacherId: nextTeacher }, '"1"')
    ).rejects.toThrow('failure');
    spy.mockRestore();
    expect((await lessons.find(token.masterId, lesson.id.value))!.teacher).toBe(teacher);
    expect((await evaluations.find(token.masterId, e.id.value))!.teacher).toBe(teacher);
    expect(lessons.version(token.masterId, lesson.id.value)).toBe(1);
    expect(evaluations.version(token.masterId, e.id.value)).toBe(1);
    await service.patch(token, lesson.id.value, { teacherId: nextTeacher }, '"1"');
    expect(evaluations.version(token.masterId, e.id.value)).toBe(2);
  });
});
