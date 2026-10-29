import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import { ContextualAuthorizationService } from '@/modules/@shared/application/services/contextual-authorization.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import {
  ModulesNameEnum as M,
  FunctionCalledEnum as A,
} from '@/modules/@shared/enums/enums';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import Lesson from '@/modules/schedule-lesson-management/domain/entity/lesson.entity';
import MemoryLessonRepository from '@/modules/schedule-lesson-management/infrastructure/repositories/memory-repository/lesson.repository';
import FindLesson from '@/modules/schedule-lesson-management/application/usecases/lesson/find.usecase';
import FindAllLesson from '@/modules/schedule-lesson-management/application/usecases/lesson/find-all.usecase';
import { TokenData } from '@/modules/@shared/type/sharedTypes';

const teacherId = new Id().value,
  otherTeacher = new Id().value,
  studentId = new Id().value,
  otherStudent = new Id().value,
  tenant = new Id().value;
const lesson = (teacher: string, students = [studentId, otherStudent]) =>
  new Lesson({
    name: 'Math',
    duration: 60,
    teacher,
    studentsList: students,
    subject: new Id().value,
    days: ['mon'] as DayOfWeek[],
    times: ['15:00'] as Hour[],
    semester: 1,
  });
describe('FEAT-002 contextual resource integration', () => {
  let policy: PoliciesService,
    scope: ContextualAuthorizationService,
    repo: MemoryLessonRepository;
  const teacher: TokenData = {
    email: 'teacher@example.test',
    role: RoleUsersEnum.TEACHER,
    masterId: tenant,
  };
  const student: TokenData = {
    email: 'student@example.test',
    role: RoleUsersEnum.STUDENT,
    masterId: tenant,
  };
  beforeEach(() => {
    const database = new MemoryDatabase();
    const teacherPerson = new Id().value,
      studentPerson = new Id().value,
      otherTeacherPerson = new Id().value,
      otherStudentPerson = new Id().value;
    database.collection('tenants', () => new Map()).set(tenant, { id: tenant });
    database
      .collection('personIdentities', () => new Map())
      .set(teacher.email, teacherPerson);
    database
      .collection('personIdentities', () => new Map())
      .set(student.email, studentPerson);
    database
      .collection('personIdentities', () => new Map())
      .set('other-teacher@example.test', otherTeacherPerson);
    database
      .collection('personIdentities', () => new Map())
      .set('other-student@example.test', otherStudentPerson);
    database
      .collection('tenantMemberships', () => new Map())
      .set(
        tenant,
        new Map([
          [0, { email: teacher.email, role: teacher.role, state: 'active' }],
          [1, { email: student.email, role: student.role, state: 'active' }],
          [
            2,
            { email: 'other-teacher@example.test', role: teacher.role, state: 'active' },
          ],
          [
            3,
            { email: 'other-student@example.test', role: student.role, state: 'active' },
          ],
        ])
      );
    database
      .collection('teacherProfiles', () => new Map())
      .set(
        tenant,
        new Map([
          [teacherId, { id: teacherId, userId: teacherPerson, state: 'active' }],
          [
            otherTeacher,
            { id: otherTeacher, userId: otherTeacherPerson, state: 'active' },
          ],
        ])
      );
    database
      .collection('studentProfiles', () => new Map())
      .set(
        tenant,
        new Map([
          [studentId, { id: studentId, userId: studentPerson, state: 'active' }],
          [
            otherStudent,
            { id: otherStudent, userId: otherStudentPerson, state: 'active' },
          ],
        ])
      );
    scope = new ContextualAuthorizationService(
      new PeopleReferencesService(
        new MemoryPeopleReferencesRepository(database),
        new MemoryUnitOfWork(database)
      )
    );
    policy = new PoliciesService();
    policy.configureResources(scope);
    repo = new MemoryLessonRepository();
    scope.register('lesson', repo);
  });
  describe('PRD', () => {
    it('AC-FR-003-02/03: teacher cannot read another assignment in the same tenant', async () => {
      const other = lesson(otherTeacher);
      await repo.create(tenant, other);
      await expect(
        new FindLesson(repo, policy).execute({ id: other.id.value }, teacher)
      ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    });
    it('AC-FR-003-02/03: filter before pagination, including assignments beyond the first page', async () => {
      for (let i = 0; i < 12; i++) await repo.create(tenant, lesson(otherTeacher));
      const mine = lesson(teacherId);
      await repo.create(tenant, mine);
      const results = await new FindAllLesson(repo, policy).execute(
        { quantity: 1, offset: 0 },
        teacher
      );
      expect(results.map(x => x.id)).toEqual([mine.id.value]);
    });
    it('AC-FR-003-02/03: students only receive their participation, without classmates identities', async () => {
      const mine = lesson(teacherId),
        unrelated = lesson(teacherId, [otherStudent]);
      await repo.create(tenant, mine);
      await repo.create(tenant, unrelated);
      const results = await new FindAllLesson(repo, policy).execute({}, student);
      expect(results).toHaveLength(1);
      expect(results[0].studentsList).toEqual([studentId]);
      await expect(
        new FindLesson(repo, policy).execute({ id: unrelated.id.value }, student)
      ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    });
    it('AC-FR-003-03: foreign tenant is indistinguishable from absent ID', async () => {
      const foreign = lesson(teacherId);
      await repo.create(new Id().value, foreign);
      await expect(
        new FindLesson(repo, policy).execute({ id: foreign.id.value }, teacher)
      ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    });
  });
  describe('EDGE CASES', () => {
    it('cannot retarget another teacher assignment on update', async () => {
      const mine = lesson(teacherId);
      await repo.create(tenant, mine);
      scope.register('teacher', {
        find: async () => ({ id: { value: otherTeacher }, isActive: true }),
      } as any);
      await expect(
        scope.authorize(
          M.LESSON,
          A.UPDATE,
          { id: mine.id.value, teacher: otherTeacher },
          teacher
        )
      ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
      expect((await repo.find(tenant, mine.id.value))?.teacher).toBe(teacherId);
    });
    it('AC-FR-003-02/03: note ownership also checks the student within the same class', async () => {
      const mine = lesson(teacherId);
      await repo.create(tenant, mine);
      const evaluationId = new Id().value,
        noteId = new Id().value;
      scope.register('evaluation', {
        find: async () => ({ lesson: mine.id.value, isActive: true }),
      } as any);
      scope.register('note', {
        find: async () => ({
          evaluation: evaluationId,
          student: otherStudent,
          isActive: true,
        }),
      } as any);
      await expect(
        scope.authorize(M.NOTE, A.FIND, { id: noteId }, student)
      ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    });
    it('AC-FR-003-03: curriculum relations cannot reference a foreign subject', async () => {
      scope.register('curriculum', {
        find: async () => ({ id: { value: new Id().value }, isActive: true }),
      } as any);
      scope.register('subject', { find: async () => null } as any);
      await expect(
        scope.authorize(
          M.CURRICULUM,
          A.ADD,
          { id: new Id().value, newSubjectsList: [new Id().value] },
          { ...teacher, role: RoleUsersEnum.MASTER }
        )
      ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    });
    it('third party personal profiles remain forbidden for teachers', async () => {
      await expect(
        policy.verifyPolicies(M.STUDENT, A.FIND, teacher)
      ).rejects.toMatchObject({ kind: 'FORBIDDEN' });
    });
  });
});
