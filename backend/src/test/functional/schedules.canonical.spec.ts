import { seedAcademicRole } from '../support/academic-identity';
import request from 'supertest';
import { randomUUID } from 'crypto';
import type { createApplication as Factory } from '@/main/app';
process.env.JWT_SECRET = 'lessons-test-secret';
process.env.ENVIRONMENT = 'development';
const { createApplication } = jest.requireActual<{ createApplication: typeof Factory }>(
  '@/main/app'
);
const password = 'Password123!';
const person = {
  name: { firstName: 'Ana', lastName: 'Martins' },
  address: {
    street: 'Rua Escola',
    avenue: 'Centro',
    city: 'São Paulo',
    zip: '01001000',
    number: 12,
    state: 'SP',
  },
  birthday: '1990-01-30',
};

describe('FEAT-006 canonical schedules through app.ts', () => {
  let a: ReturnType<typeof createApplication>,
    token: string,
    org: string,
    teacherId: string,
    otherTeacherId: string,
    studentId: string,
    subjectId: string,
    teacherToken: string,
    otherTeacherToken: string,
    studentToken: string;
  let now = '2026-06-30T23:59:59Z';
  let curriculumId: string;
  const server = () => a.http.getNativeServer();
  const get = (path: string, access = token) =>
    request(server())
      .get('/api/v1/' + path)
      .set('Authorization', 'Bearer ' + access);
  const post = (path: string, body: object, key: string = randomUUID(), access = token) =>
    request(server())
      .post('/api/v1/' + path)
      .set('Authorization', 'Bearer ' + access)
      .set('Idempotency-Key', key)
      .send(body);
  const patch = (id: string, body: object, version = 1, access = token) =>
    request(server())
      .patch('/api/v1/lessons/' + id)
      .set('Authorization', 'Bearer ' + access)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"' + version + '"')
      .send(body);
  const login = async (email: string, role: string, organizationId = org) =>
    (
      await request(server())
        .post('/api/v1/auth/sessions')
        .set('Origin', 'http://localhost:4200')
        .send({ email, password, role, organizationId })
    ).body.accessToken as string;
  const registration = (email: string, role: 'teacher' | 'student' | 'administrator') =>
    seedAcademicRole(a, org, role, email, password);
  const payload = () => ({
    name: 'Matemática',
    durationMinutes: 60,
    teacherId,
    subjectId,
    semester: 1,
    studentIds: [studentId],
    meetings: [
      { weekday: 'monday', startTime: '08:00' },
      { weekday: 'monday', startTime: '10:00' },
      { weekday: 'tuesday', startTime: '08:00' },
    ],
  });
  beforeEach(async () => {
    now = '2026-06-30T23:59:59Z';
    a = createApplication({ clock: () => new Date(now) });
    const r = await request(server()).post('/registerTenant').send({
      email: 'master@example.test',
      password,
      role: 'master',
      cnpj: '12345678000111',
    });
    expect(r.status).toBe(201);
    org = r.body.masterId;
    token = await login('master@example.test', 'master');
    teacherId = await registration('teacher@example.test', 'teacher');
    otherTeacherId = await registration('other@example.test', 'teacher');
    studentId = await registration('student@example.test', 'student');
    teacherToken = await login('teacher@example.test', 'teacher');
    otherTeacherToken = await login('other@example.test', 'teacher');
    studentToken = await login('student@example.test', 'student');
    const s = await post('subjects', { name: 'Matemática', description: 'Álgebra' });
    expect(s.status).toBe(201);
    subjectId = s.body.data.id;
    const c = await post('curricula', {
      name: 'Currículo',
      yearsToComplete: 3,
      subjectIds: [subjectId],
    });
    expect(c.status).toBe(201);
    curriculumId = c.body.data.id;
  });

  const grade = (extra: object = {}, access = token, key: string = randomUUID()) =>
    post('schedules', { studentId, curriculumId, ...extra }, key, access);
  const lesson = (extra: object = {}) =>
    post('lessons', { ...payload(), studentIds: [], ...extra });
  const association = (
    scheduleId: string,
    lessonId: string,
    version = 1,
    access = studentToken,
    method: 'put' | 'delete' = 'put'
  ) =>
    request(server())
      [method]('/api/v1/schedules/' + scheduleId + '/lessons/' + lessonId)
      .set('Authorization', 'Bearer ' + access)
      .set('If-Match', '"' + version + '"');
  const removeStudent = (lessonId: string, access: string, version: number) =>
    request(server())
      .delete('/api/v1/lessons/' + lessonId + '/students/' + studentId)
      .set('Authorization', 'Bearer ' + access)
      .set('If-Match', '"' + version + '"');
  const patchGrade = (id: string, body: object, version = 1, access = token) =>
    request(server())
      .patch('/api/v1/schedules/' + id)
      .set('Authorization', 'Bearer ' + access)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"' + version + '"')
      .send(body);
  // REGRESSION FR-015: HTTP composition with the shared database boundary.
  it('AC-FR-015-01/02/04/06: schedule create/detail/update identify the student and reject derived writes', async () => {
    const reference = { id: studentId, displayName: 'Ana Martins' };
    const created = await grade();
    expect(created.status).toBe(201);
    expect(created.body.data.student).toEqual(reference);
    const id = created.body.data.id;
    for (const access of [token, studentToken]) {
      const read = await get('schedules/' + id, access);
      expect(read.status).toBe(200);
      expect(read.body.data.student).toEqual(reference);
      expect(JSON.stringify(read.body)).not.toMatch(
        /email|birthday|salary|address|password/
      );
    }
    const changed = await patchGrade(id, { curriculumId });
    expect(changed.status).toBe(200);
    expect(changed.body.data.student).toEqual(reference);
    expect((await grade({ student: reference })).status).toBe(400);
    expect((await patchGrade(id, { curriculumId, student: reference })).status).toBe(400);
    expect((await get('schedules/' + id)).body).toEqual(created.body);
  });

  it('AC-FR-015-02/04/05: paged schedules/catalog retain exact homonym IDs, current/null/inactive names and no roster', async () => {
    const secondStudent = await registration('second-student@example.test', 'student');
    const first = await grade();
    const second = await grade({ studentId: secondStudent });
    const lessons = [];
    for (let i = 0; i < 3; i++) {
      const created = await lesson({ teacherId: i === 1 ? otherTeacherId : teacherId });
      expect(created.status).toBe(201);
      lessons.push(created.body.data);
    }
    const profiles = (await get('profiles/student')).body.data as Array<{
      id: string;
      personId: string;
    }>;
    const teachers = (await get('profiles/teacher')).body.data as Array<{
      id: string;
      personId: string;
    }>;
    const longName = 'Ana ' + 'Maria'.repeat(8) + ' Martins';
    await a.database.write(async () => {
      const people = a.database.collection(
        'people',
        () => new Map<string, { name?: { fullName?: string } }>()
      );
      people.get(profiles.find(p => p.id === studentId)!.personId)!.name = {
        fullName: longName,
      };
      people.get(teachers.find(p => p.id === teacherId)!.personId)!.name = undefined;
    });
    const memberships = (await get('memberships')).body.data as Array<{
      id: string;
      email: string;
      version: number;
    }>;
    const membership = memberships.find(m => m.email === 'second-student@example.test')!;
    expect(
      (
        await request(server())
          .patch('/api/v1/memberships/' + membership.id)
          .set('Authorization', 'Bearer ' + token)
          .set('Content-Type', 'application/merge-patch+json')
          .set('If-Match', '"' + membership.version + '"')
          .send({ state: 'inactive', reason: 'Revisão institucional' })
      ).status
    ).toBe(200);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await get(
        'schedules?page[size]=1' +
          (cursor ? '&page[after]=' + encodeURIComponent(cursor) : '')
      );
      expect(page.status).toBe(200);
      for (const row of page.body.data) {
        expect(row.student).toEqual({
          id: row.studentId,
          displayName: row.studentId === studentId ? longName : 'Ana Martins',
        });
        seen.push(row.id);
      }
      cursor = page.body.page.next;
    } while (cursor);
    expect(seen.sort()).toEqual([first.body.data.id, second.body.data.id].sort());
    const eligible: string[] = [];
    cursor = null;
    do {
      const page = await get(
        'schedules/' +
          first.body.data.id +
          '/eligible-lessons?page[size]=1' +
          (cursor ? '&page[after]=' + encodeURIComponent(cursor) : ''),
        studentToken
      );
      expect(page.body.error).toBeUndefined();
      expect(page.status).toBe(200);
      for (const row of page.body.data) {
        expect(row.teacher).toEqual({
          id: row.teacherId,
          displayName: row.teacherId === teacherId ? null : 'Ana Martins',
        });
        expect(Object.keys(row).sort()).toEqual(
          [
            'id',
            'name',
            'subjectId',
            'teacherId',
            'teacher',
            'semester',
            'durationMinutes',
            'meetings',
          ].sort()
        );
        eligible.push(row.id);
      }
      cursor = page.body.page.next;
    } while (cursor);
    expect(eligible.sort()).toEqual(lessons.map(l => l.id).sort());
    expect(
      (await get('schedules/' + first.body.data.id, studentToken)).body.data.student
        .displayName
    ).toBe(longName);
  });

  it('AC-FR-015-02/04/06: multipapel resolves profile identity within tenant; student reads only own labels', async () => {
    const linked = await post('people/registrations', {
      mode: 'complete',
      role: 'student',
      credential: { email: 'teacher@example.test' },
      person,
      profile: { paymentYear: 1200 },
    });
    expect(linked.status).toBe(201);
    const linkedId = linked.body.data.profileId;
    expect(linkedId).not.toBe(teacherId);
    const g = await grade({ studentId: linkedId });
    expect(g.status).toBe(201);
    expect(g.body.data.student).toEqual({ id: linkedId, displayName: 'Ana Martins' });
    const own = await grade();
    const l = await lesson({ studentIds: [studentId, linkedId] });
    expect((await association(own.body.data.id, l.body.data.id)).status).toBe(204);
    const view = await get('lessons/' + l.body.data.id, studentToken);
    expect(view.body.data.students).toEqual([
      { id: studentId, displayName: 'Ana Martins' },
    ]);
    expect((await get('schedules/' + g.body.data.id, studentToken)).status).toBe(404);
    const foreign = await request(server()).post('/registerTenant').send({
      email: 'foreign@example.test',
      password,
      role: 'master',
      cnpj: '12345678000122',
    });
    expect(foreign.status).toBe(201);
    const foreignToken = await login(
      'foreign@example.test',
      'master',
      foreign.body.masterId
    );
    expect((await get('schedules/' + g.body.data.id, foreignToken)).status).toBe(404);
    expect(
      (await get('schedules/' + own.body.data.id + '/eligible-lessons', foreignToken))
        .status
    ).toBe(404);
    expect((await get('schedules', foreignToken)).body.data).toEqual([]);
    await a.database.write(async () => {
      const foreignPerson = randomUUID();
      a.database
        .collection('people', () => new Map())
        .set(foreignPerson, {
          id: foreignPerson,
          email: 'foreign-person@example.test',
          name: { fullName: 'Nome externo' },
        });
      a.database
        .collection('studentProfiles', () => new Map())
        .set(foreign.body.masterId, new Map([[linkedId, { userId: foreignPerson }]]));
    });
    expect((await get('schedules/' + g.body.data.id)).body).toEqual(g.body);
  });

  it('AC-FR-008-01/02/04 D-037: student enrolls without previous participation, repeat is idempotent, versions change only for modifications', async () => {
    const l = await lesson();
    const g = await grade();
    expect(g.status).toBe(201);
    const id = g.body.data.id;
    expect(g.body.data.lessonIds).toEqual([]);
    expect(g.headers.etag).toBe('"1"');
    expect((await get('lessons/' + l.body.data.id, studentToken)).status).toBe(404);
    const eligible = await get('schedules/' + id + '/eligible-lessons', studentToken);
    expect(eligible.status).toBe(200);
    expect(eligible.body.data.map((e: { id: string }) => e.id)).toEqual([l.body.data.id]);
    expect(eligible.body.period).toEqual({ year: 2026, semester: 1 });
    expect(JSON.stringify(eligible.body)).not.toMatch(
      /studentIds|studentsList|email|password/
    );
    const key = randomUUID();
    await association(id, l.body.data.id)
      .set('Idempotency-Key', key)
      .expect(204)
      .expect(response => expect(response.headers['operation-receipt']).toBeUndefined());
    await get('operation-receipts', studentToken)
      .set('Idempotency-Key', key)
      .query({
        method: 'PUT',
        path: '/api/v1/schedules/' + id + '/lessons/' + l.body.data.id,
      })
      .expect(404)
      .expect(response => expect(response.body.error.code).toBe('RECEIPT_UNAVAILABLE'));
    const enrolled = await get('schedules/' + id, studentToken);
    expect(enrolled.body.data.lessonIds).toEqual([l.body.data.id]);
    expect(enrolled.body.meta.version).toBe(2);
    const registered = await get('lessons/' + l.body.data.id, studentToken);
    expect(registered.body.data.studentIds).toEqual([studentId]);
    expect(registered.body.meta.version).toBe(2);
    expect(registered.body.data.meetings).toEqual(l.body.data.meetings);
    expect((await association(id, l.body.data.id, 2)).status).toBe(204);
    expect((await get('schedules/' + id)).body).toEqual(enrolled.body);
    expect((await get('lessons/' + l.body.data.id, studentToken)).body).toEqual(
      registered.body
    );
    expect((await association(id, l.body.data.id, 1)).status).toBe(409);
    expect(
      (await get('schedules/' + id + '/eligible-lessons', studentToken)).body.data
    ).toEqual([]);
  });
  it('D-037: previous participation reused and manager association/removal preserves original participation semantics', async () => {
    const l = await lesson({ studentIds: [studentId] });
    const g = await grade(),
      id = g.body.data.id;
    expect((await association(id, l.body.data.id)).status).toBe(204);
    expect((await get('lessons/' + l.body.data.id)).body.meta.version).toBe(1);
    expect((await association(id, l.body.data.id, 2, token, 'delete')).status).toBe(204);
    expect((await get('schedules/' + id)).body.data.lessonIds).toEqual([]);
    expect((await get('lessons/' + l.body.data.id)).body.data.studentIds).toEqual([
      studentId,
    ]);
    expect((await association(id, l.body.data.id, 3, token, 'delete')).status).toBe(204);
    expect((await get('schedules/' + id)).body.meta.version).toBe(3);
  });
  it('FEAT-020 AC-002 removes only the legacy student participation from the lesson', async () => {
    const email = 'administrator@example.test';
    await registration(email, 'administrator');
    const administrator = await login(email, 'administrator');
    const target = (await lesson().expect(201)).body.data;
    const schedule = (await grade().expect(201)).body.data;
    const schedulePath = 'schedules/' + schedule.id;
    const lessonPath = 'lessons/' + target.id;
    await association(schedule.id, target.id).expect(204);
    const beforeLesson = await get(lessonPath, studentToken)
      .expect(200)
      .expect('ETag', '"2"');
    const beforeGrade = await get(schedulePath, studentToken)
      .expect(200)
      .expect('ETag', '"2"');
    expect(beforeLesson.body.data.studentIds).toEqual([studentId]);

    const foreignSchool = await request(server())
      .post('/registerTenant')
      .send({
        email: 'external@example.test',
        password,
        role: 'master',
        cnpj: '12345678000122',
      })
      .expect(201);
    const foreign = await login(
      'external@example.test',
      'master',
      foreignSchool.body.masterId
    );
    await removeStudent(target.id, teacherToken, 2).expect(403);
    await removeStudent(target.id, foreign, 2).expect(404);
    await get(lessonPath, studentToken).expect(200, beforeLesson.body);
    await removeStudent(target.id, administrator, 2).expect(204);
    await get(lessonPath, studentToken)
      .expect(404)
      .expect(response => expect(response.body.error.code).toBe('NOT_FOUND'));
    await get(lessonPath, teacherToken)
      .expect(200)
      .expect('ETag', '"3"')
      .expect(response =>
        expect(response.body.data).toMatchObject({
          id: target.id,
          state: 'active',
          studentIds: [],
          meetings: target.meetings,
        })
      );
    await get(schedulePath, studentToken)
      .expect(200, beforeGrade.body)
      .expect('ETag', '"2"');
    await get(schedulePath + '/eligible-lessons', studentToken)
      .expect(200)
      .expect(response => expect(response.body.data).toEqual([]));
    await get('memberships')
      .expect(200)
      .expect(response =>
        expect(response.body.data).toContainEqual(
          expect.objectContaining({
            email: 'student@example.test',
            role: 'student',
            state: 'active',
          })
        )
      );
  });
  it('AC-FR-008-02 D-036: rejects incompatible creation, add and curriculum change with all retained lessons unchanged', async () => {
    const s = await post('subjects', { name: 'Outra', description: 'Outra disciplina' });
    const c = await post('curricula', {
      name: 'Outro',
      yearsToComplete: 3,
      subjectIds: [s.body.data.id],
    });
    const incompatible = await lesson({ subjectId: s.body.data.id });
    expect((await grade({ lessonIds: [incompatible.body.data.id] })).status).toBe(422);
    expect((await get('schedules')).body.data).toEqual([]);
    const l = await lesson();
    const g = await grade({ lessonIds: [l.body.data.id] }),
      id = g.body.data.id;
    expect(g.status).toBe(201);
    expect((await association(id, incompatible.body.data.id, 1, token)).status).toBe(422);
    expect((await patchGrade(id, { curriculumId: c.body.data.id })).status).toBe(422);
    expect((await get('schedules/' + id)).body).toEqual(g.body);
    expect((await patchGrade(id, { curriculumId })).status).toBe(200);
    expect((await get('schedules/' + id)).body.meta.version).toBe(1);
  });
  it('AC-FR-008-02 D-037: catalog filters before pagination, excludes enrolled/inactive/other-semester/other-subject and binds cursors', async () => {
    const l1 = await lesson(),
      l2 = await lesson();
    await lesson({ semester: 2 });
    const inactive = await lesson();
    await request(server())
      .delete('/api/v1/lessons/' + inactive.body.data.id)
      .set('Authorization', 'Bearer ' + token)
      .set('If-Match', '"1"');
    const s = await post('subjects', { name: 'Fora', description: 'Fora' });
    await lesson({ subjectId: s.body.data.id });
    const firstGrade = (await grade().expect(201)).body.data;
    const otherCurriculum = (
      await post('curricula', {
        name: 'Currículo alternativo',
        yearsToComplete: 3,
        subjectIds: [subjectId],
      }).expect(201)
    ).body.data;
    const otherGrade = (await grade({ curriculumId: otherCurriculum.id }).expect(201))
      .body.data;
    const firstGradePage = await get('schedules', studentToken)
      .query({ 'page[size]': 1 })
      .expect(200);
    const nextGradePage = await get('schedules', studentToken)
      .query({ 'page[size]': 1, 'page[after]': firstGradePage.body.page.next })
      .expect(200);
    const id = nextGradePage.body.data[0].id;
    expect(new Set([firstGradePage.body.data[0].id, id])).toEqual(
      new Set([firstGrade.id, otherGrade.id])
    );
    const first = await get(
      'schedules/' + id + '/eligible-lessons?page[size]=1',
      studentToken
    );
    expect(first.status).toBe(200);
    expect(first.body.data).toHaveLength(1);
    const cursor = first.body.page.next;
    expect(cursor).toEqual(expect.any(String));
    const path =
      'schedules/' +
      id +
      '/eligible-lessons?page[size]=1&page[after]=' +
      encodeURIComponent(cursor);
    const second = await get(path, studentToken);
    expect(second.status).toBe(200);
    expect(second.body.data).toHaveLength(1);
    expect(second.body.page.next).toBeNull();
    expect(
      new Set([...first.body.data, ...second.body.data].map((e: { id: string }) => e.id))
    ).toEqual(new Set([l1.body.data.id, l2.body.data.id]));
    expect((await get(path, token)).status).toBe(400);
    expect(
      (
        await get(
          'schedules/' + id + '/eligible-lessons?page[after]=forged',
          studentToken
        )
      ).status
    ).toBe(400);
    expect(
      (await get('schedules/' + id + '/eligible-lessons?semester=1', studentToken)).status
    ).toBe(400);
    expect(
      (await get('schedules/' + id + '/eligible-lessons?page[size]=101', studentToken))
        .status
    ).toBe(400);
    const nextLesson = second.body.data[0].id;
    await get('lessons/' + nextLesson, studentToken)
      .expect(404)
      .expect(response => expect(response.body.error.code).toBe('NOT_FOUND'));
    await get('schedules/' + id, studentToken)
      .expect(200)
      .expect('ETag', '"1"')
      .expect(response => expect(response.body.data.lessonIds).toEqual([]));
    await association(id, nextLesson).expect(204);
    await get(path, studentToken)
      .expect(200)
      .expect(response => expect(response.body.data).toEqual([]));
    await get('schedules/' + id, studentToken)
      .expect(200)
      .expect('ETag', '"2"')
      .expect(response => expect(response.body.data.lessonIds).toEqual([nextLesson]));
    await get('lessons/' + nextLesson, studentToken)
      .expect(200)
      .expect(response => expect(response.body.data.studentIds).toEqual([studentId]));
  });
  it('D-037: deterministic UTC boundaries and semester changed after listing are revalidated at commit', async () => {
    const l = await lesson(),
      other = await lesson({ semester: 2 });
    const g = await grade(),
      id = g.body.data.id;
    expect(
      (await get('schedules/' + id + '/eligible-lessons', studentToken)).body.period
    ).toEqual({ year: 2026, semester: 1 });
    now = '2026-07-01T00:00:00Z';
    const july = await get('schedules/' + id + '/eligible-lessons', studentToken);
    expect(july.body.period).toEqual({ year: 2026, semester: 2 });
    expect(july.body.data.map((e: { id: string }) => e.id)).toEqual([other.body.data.id]);
    expect((await association(id, l.body.data.id)).status).toBe(422);
    expect((await get('schedules/' + id)).body.meta.version).toBe(1);
    now = '2026-12-31T23:59:59Z';
    expect(
      (await get('schedules/' + id + '/eligible-lessons', studentToken)).body.period
    ).toEqual({ year: 2026, semester: 2 });
    now = '2027-01-01T00:00:00Z';
    expect(
      (await get('schedules/' + id + '/eligible-lessons', studentToken)).body.period
    ).toEqual({ year: 2027, semester: 1 });
    expect((await association(id, other.body.data.id)).status).toBe(422);
  });
  it('AC-FR-008-01/03: role, own identity, same-tenant third party and foreign resources enforce secure scope', async () => {
    const l = await lesson(),
      g = await grade(),
      id = g.body.data.id;
    const another = await registration('second-student@example.test', 'student');
    const anotherGrade = await grade({ studentId: another });
    expect(
      (await get('schedules', studentToken)).body.data.map((e: { id: string }) => e.id)
    ).toEqual([id]);
    expect(
      (await get('schedules/' + anotherGrade.body.data.id, studentToken)).status
    ).toBe(404);
    await get(
      'schedules/' + anotherGrade.body.data.id + '/eligible-lessons',
      studentToken
    ).expect(404);
    expect((await association(anotherGrade.body.data.id, l.body.data.id)).status).toBe(
      404
    );
    expect(
      (await association(id, l.body.data.id, 1, studentToken, 'delete')).status
    ).toBe(403);
    expect((await patchGrade(id, { curriculumId }, 1, studentToken)).status).toBe(403);
    expect((await grade({}, studentToken)).status).toBe(403);
    expect(
      (await get('schedules/' + id + '/eligible-lessons', teacherToken)).status
    ).toBe(403);
    expect((await association(id, l.body.data.id, 1, teacherToken)).status).toBe(403);
    expect((await association(id, l.body.data.id)).status).toBe(204);
    expect((await get('schedules/' + id, teacherToken)).body.data.lessonIds).toEqual([
      l.body.data.id,
    ]);
    expect((await get('schedules/' + id, otherTeacherToken)).status).toBe(404);
    expect((await get('schedules', otherTeacherToken)).body.data).toEqual([]);
    const b = await request(server()).post('/registerTenant').send({
      email: 'external@example.test',
      password,
      role: 'master',
      cnpj: '12345678000122',
    });
    const external = await login('external@example.test', 'master', b.body.masterId);
    expect((await get('schedules/' + id, external)).status).toBe(404);
    expect((await association(id, l.body.data.id, 2, external)).status).toBe(404);
    expect((await grade({ studentId: randomUUID() })).status).toBe(404);
    expect((await association(id, randomUUID(), 2)).status).toBe(404);
    expect(
      (
        await request(server())
          .put('/api/v1/lessons/' + l.body.data.id + '/students/' + another)
          .set('Authorization', 'Bearer ' + studentToken)
          .set('If-Match', '"2"')
      ).status
    ).toBe(403);
  });
  it('D-037 NFR-003: rollback discards both associations after a failure in the candidate write', async () => {
    const l = await lesson(),
      g = await grade(),
      id = g.body.data.id;
    const original = a.lessonRepository.update.bind(a.lessonRepository);
    let candidateLessons: string[] | undefined;
    const spy = jest
      .spyOn(a.lessonRepository, 'update')
      .mockImplementationOnce(async (tenant, lessonId, value) => {
        const candidate = await a.scheduleRepository.find(tenant, id);
        candidateLessons = candidate?.lessonsList;
        await original(tenant, lessonId, value);
        throw Error('private write failure');
      });
    const failed = await association(id, l.body.data.id);
    expect(candidateLessons).toEqual([l.body.data.id]);
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain('private write');
    spy.mockRestore();
    expect((await get('schedules/' + id)).body).toEqual(g.body);
    expect((await get('lessons/' + l.body.data.id)).body).toEqual(l.body);
    expect((await association(id, l.body.data.id)).status).toBe(204);
  });
  it('D-037 NFR-003: simultaneous enrollments serialize and revalidate current version', async () => {
    const l = await lesson(),
      g = await grade(),
      id = g.body.data.id;
    const results = await Promise.all([
      association(id, l.body.data.id),
      association(id, l.body.data.id),
    ]);
    expect(results.map(r => r.status).sort()).toEqual([204, 409]);
    expect((await get('schedules/' + id)).body.data.lessonIds).toEqual([l.body.data.id]);
    expect((await get('lessons/' + l.body.data.id)).body.data.studentIds).toEqual([
      studentId,
    ]);
  });
  it('D-037 NFR-003: enrollment racing with transfer/inactivation uses the current candidate and preserves meetings', async () => {
    const l = await lesson(),
      g = await grade(),
      id = g.body.data.id;
    const results = await Promise.all([
      patch(l.body.data.id, { teacherId: otherTeacherId }),
      association(id, l.body.data.id),
    ]);
    expect(results.map(r => r.status).sort()).toEqual([200, 204]);
    const after = await get('lessons/' + l.body.data.id);
    expect(after.body.data.teacherId).toBe(otherTeacherId);
    expect(after.body.data.studentIds).toEqual([studentId]);
    expect(after.body.data.meetings).toEqual(l.body.data.meetings);
    const l2 = await lesson();
    const race = await Promise.all([
      request(server())
        .delete('/api/v1/lessons/' + l2.body.data.id)
        .set('Authorization', 'Bearer ' + token)
        .set('If-Match', '"1"'),
      association(id, l2.body.data.id, 2),
    ]);
    expect([204, 409]).toContain(race[0].status);
    expect([204, 404, 422]).toContain(race[1].status);
    const state = await get('schedules/' + id);
    const included = state.body.data.lessonIds.includes(l2.body.data.id);
    expect(
      (await get('lessons/' + l2.body.data.id)).body.data.studentIds.includes(studentId)
    ).toBe(included);
  });
  it('AC-FR-008 NFR-004: strict schema, optimistic match, safe errors, idempotent create and paged lists', async () => {
    for (const b of [
      { studentId: 'bad' },
      { curriculumId: null },
      { lessonIds: [randomUUID(), randomUUID(), 'bad'] },
      { lessonIds: 'bad' },
      { tenantId: org },
    ])
      expect((await grade(b)).status).toBe(400);
    const key = randomUUID();
    const g = await grade({}, token, key),
      id = g.body.data.id;
    expect((await grade({}, token, key)).body).toEqual(g.body);
    expect((await grade({ curriculumId: randomUUID() }, token, key)).status).toBe(409);
    expect((await patchGrade(id, {})).status).toBe(400);
    expect((await patchGrade(id, { studentId })).status).toBe(400);
    expect((await patchGrade(id, { curriculumId }, 99)).status).toBe(409);
    expect((await get('schedules/not-id')).status).toBe(400);
    expect((await get('schedules?page[after]=fake')).status).toBe(400);
    expect((await get('schedules', 'invalid')).status).toBe(401);
    expect((await grade()).status).toBe(201); // Multiple grade IDs are supported; no new uniqueness rule.

    const first = await get('schedules?page[size]=1');
    const next = await get(
      'schedules?page[size]=1&page[after]=' + encodeURIComponent(first.body.page.next)
    );
    expect(first.body.data).toHaveLength(1);
    expect(next.body.data).toHaveLength(1);
    expect(next.body.data[0].id).not.toBe(first.body.data[0].id);
    expect(next.body.page.next).toBeNull();
    const remove = (v: number, access = token) =>
      request(server())
        .delete('/api/v1/schedules/' + id)
        .set('Authorization', 'Bearer ' + access)
        .set('If-Match', '"' + v + '"');
    expect((await remove(1, studentToken)).status).toBe(403);
    expect((await remove(1)).status).toBe(204);
    expect((await remove(2)).status).toBe(204);
    expect((await get('schedules/' + id)).body.data.state).toBe('inactive');
    expect(
      (await get('schedules/' + id + '/eligible-lessons', studentToken)).status
    ).toBe(404);
  });
  it('D-036 REGRESSION: legacy create/add/curriculum PATCH validate the final combination before publication', async () => {
    const otherSubject = await post('subjects', {
      name: 'Outra disciplina',
      description: 'Outro programa',
    });
    const otherCurriculum = await post('curricula', {
      name: 'Outro currículo',
      yearsToComplete: 3,
      subjectIds: [otherSubject.body.data.id],
    });
    const l = await lesson(),
      incompatible = await lesson({ subjectId: otherSubject.body.data.id });
    const legacy = (method: 'post' | 'patch', path: string, body: object) =>
      request(server())
        [method](path)
        .set('Authorization', 'Bearer ' + token)
        .send(body);
    expect(
      (
        await legacy('post', '/schedule', {
          student: studentId,
          curriculum: curriculumId,
          lessonsList: [incompatible.body.data.id],
        })
      ).status
    ).toBe(422);
    const g = await legacy('post', '/schedule', {
      student: studentId,
      curriculum: curriculumId,
      lessonsList: [l.body.data.id],
    });
    expect(g.status).toBe(201);
    const id = g.body.id;
    const before = await get('schedules/' + id);
    expect(
      (
        await legacy('post', '/schedule/lesson/add', {
          id,
          newLessonsList: [incompatible.body.data.id],
        })
      ).status
    ).toBe(422);
    // Legacy PATCH keeps its compatibility payload but cannot retain out-of-curriculum lessons.
    expect(
      (
        await legacy('patch', '/schedule', {
          id,
          student: studentId,
          curriculum: otherCurriculum.body.data.id,
          lessonsList: [l.body.data.id],
        })
      ).status
    ).toBe(422);
    expect((await get('schedules/' + id)).body).toEqual(before.body);
  });
  it('D-037: inactive curriculum/subject prevents new enrollment and filters catalog before pagination', async () => {
    const l = await lesson(),
      g = await grade(),
      id = g.body.data.id;
    const deactivate = (path: string) =>
      request(server())
        .delete('/api/v1/' + path)
        .set('Authorization', 'Bearer ' + token)
        .set('If-Match', '"1"');
    expect((await deactivate('subjects/' + subjectId)).status).toBe(204);
    expect(
      (await get('schedules/' + id + '/eligible-lessons', studentToken)).body.data
    ).toEqual([]);
    expect((await association(id, l.body.data.id)).status).toBe(422);
    expect((await deactivate('curricula/' + curriculumId)).status).toBe(204);
    expect([404, 422]).toContain(
      (await get('schedules/' + id + '/eligible-lessons', studentToken)).status
    );
    expect([404, 422]).toContain((await association(id, l.body.data.id)).status);
    expect((await get('schedules/' + id)).body).toEqual(g.body);
  });
  it('AC-R12-007-01: options and writes reject overlap while consecutive classes fit', async () => {
    const first = await lesson({
      meetings: [{ weekday: 'monday', startTime: '08:00' }],
    }).expect(201);
    const overlap = await lesson({
      teacherId: otherTeacherId,
      meetings: [{ weekday: 'monday', startTime: '08:30' }],
    }).expect(201);
    const adjacent = await lesson({
      teacherId: otherTeacherId,
      meetings: [{ weekday: 'monday', startTime: '09:00' }],
    }).expect(201);
    const enrolled = await grade({ lessonIds: [first.body.data.id] }).expect(201);
    const id = enrolled.body.data.id;
    const opts = await get('schedules/' + id + '/eligible-lessons', studentToken).expect(
      200
    );
    expect(opts.body.data.map((row: { id: string }) => row.id)).toEqual([
      adjacent.body.data.id,
    ]);
    await association(id, overlap.body.data.id).expect(409);
    await association(id, adjacent.body.data.id).expect(204);
    await patch(first.body.data.id, { durationMinutes: 90 }).expect(409);
    await get('lessons/' + first.body.data.id)
      .expect(200)
      .expect(result => expect(result.body.data.durationMinutes).toBe(60));
  });

  it('REGRESSION AC-R12-007-05: changing a legacy semester cannot introduce a conflict in an existing grade', async () => {
    const first = await lesson({
      meetings: [{ weekday: 'monday', startTime: '08:00' }],
    }).expect(201);
    const second = await lesson({
      teacherId: otherTeacherId,
      semester: 2,
      meetings: [{ weekday: 'monday', startTime: '08:00' }],
    }).expect(201);
    const id = second.body.data.id;
    await grade({ lessonIds: [first.body.data.id, id] }).expect(201);
    await patch(id, { semester: 1 })
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('SCHEDULE_CONFLICT'));
    await get('lessons/' + id)
      .expect(200)
      .expect('ETag', '"1"')
      .expect(response => expect(response.body.data.semester).toBe(2));
  });

  it('AC-FR-008-03: teacher query projects only acting lessons and preserves student-only privacy', async () => {
    const own = await lesson(),
      other = await lesson({
        teacherId: otherTeacherId,
        meetings: [{ weekday: 'monday', startTime: '11:00' }],
      });
    const g = await grade({ lessonIds: [own.body.data.id, other.body.data.id] }),
      id = g.body.data.id;
    expect((await get('schedules/' + id, teacherToken)).body.data.lessonIds).toEqual([
      own.body.data.id,
    ]);
    expect((await get('schedules/' + id, otherTeacherToken)).body.data.lessonIds).toEqual(
      [other.body.data.id]
    );
    expect((await get('schedules/' + id, studentToken)).body.data.lessonIds).toEqual([
      own.body.data.id,
      other.body.data.id,
    ]);
  });
  it('NFR-004: malformed JSON/missing headers/illegal payload never mutates and errors have canonical envelope', async () => {
    const l = await lesson(),
      g = await grade(),
      id = g.body.data.id;
    const malformed = await request(server())
      .post('/api/v1/schedules')
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('BAD_REQUEST');
    expect(malformed.headers['cache-control']).toBe('no-store');
    const invalid = await association(id, l.body.data.id).send({
      studentId: otherTeacherId,
    });
    expect(invalid.status).toBe(400);
    const missing = await request(server())
      .put('/api/v1/schedules/' + id + '/lessons/' + l.body.data.id)
      .set('Authorization', 'Bearer ' + studentToken);
    expect(missing.status).toBe(400);
    expect(
      (
        await request(server())
          .patch('/api/v1/schedules/' + id)
          .set('Authorization', 'Bearer ' + token)
          .set('If-Match', '"1"')
          .send({ curriculumId })
      ).status
    ).toBe(400);
    expect((await grade({}, token, 'short')).status).toBe(400);
    expect((await get('schedules/' + id)).body).toEqual(g.body);
    expect((await get('lessons/' + l.body.data.id)).body).toEqual(l.body);
  });

  it('D-037 NFR-003: independent snapshot reader never observes enrollment between grade and participant writes', async () => {
    const l = await lesson(),
      g = await grade(),
      id = g.body.data.id;
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const original = a.lessonRepository.update.bind(a.lessonRepository);
    const spy = jest
      .spyOn(a.lessonRepository, 'update')
      .mockImplementationOnce(async (tenant, lessonId, entity) => {
        entered();
        await gate;
        return original(tenant, lessonId, entity);
      });
    const enrolling = association(id, l.body.data.id).then(r => r);
    try {
      await started;
      const during = await a.database.read(async () => ({
        schedule: await a.scheduleRepository.find(org, id),
        lesson: await a.lessonRepository.find(org, l.body.data.id),
      }));
      expect(during.schedule!.lessonsList).toEqual([]);
      expect(during.lesson!.studentsList).toEqual([]);
    } finally {
      release();
    }
    expect((await enrolling).status).toBe(204);
    spy.mockRestore();
    const after = await a.database.read(async () => ({
      schedule: await a.scheduleRepository.find(org, id),
      lesson: await a.lessonRepository.find(org, l.body.data.id),
    }));
    expect(after.schedule!.lessonsList).toEqual([l.body.data.id]);
    expect(after.lesson!.studentsList).toEqual([studentId]);
  });
  it('D-037: lesson subject change and membership revocation after catalog are revalidated without partial mutation', async () => {
    const l = await lesson(),
      g = await grade(),
      id = g.body.data.id;
    expect(
      (await get('schedules/' + id + '/eligible-lessons', studentToken)).body.data
    ).toHaveLength(1);
    const s = await post('subjects', { name: 'Fora do currículo', description: 'Fora' });
    expect((await patch(l.body.data.id, { subjectId: s.body.data.id })).status).toBe(200);
    expect((await association(id, l.body.data.id)).status).toBe(422);
    expect((await get('schedules/' + id)).body).toEqual(g.body);
    const memberships = (await get('memberships')).body.data as Array<{
      id: string;
      email: string;
      version: number;
    }>;
    const membership = memberships.find(m => m.email === 'student@example.test')!;
    expect(
      (
        await request(server())
          .patch('/api/v1/memberships/' + membership.id)
          .set('Authorization', 'Bearer ' + token)
          .set('Content-Type', 'application/merge-patch+json')
          .set('If-Match', '"' + membership.version + '"')
          .send({ state: 'inactive', reason: 'Revisão institucional' })
      ).status
    ).toBe(200);
    expect((await association(id, l.body.data.id)).status).toBe(401);
    expect((await get('schedules/' + id)).body).toEqual(g.body);
    expect((await get('lessons/' + l.body.data.id)).body.data.studentIds).toEqual([]);
  });
  it('F006-B1-R1 D-036 REGRESSION: student addition validates every retained lesson before either association is written', async () => {
    const retained = await lesson(),
      next = await lesson(),
      g = await grade(),
      id = g.body.data.id;
    expect((await association(id, retained.body.data.id)).status).toBe(204);
    const outside = await post('subjects', {
      name: 'Disciplina externa',
      description: 'Fora do currículo',
    });
    expect(
      (await patch(retained.body.data.id, { subjectId: outside.body.data.id }, 2)).status
    ).toBe(200);
    const beforeGrade = await get('schedules/' + id);
    const beforeRetained = await get('lessons/' + retained.body.data.id);
    const beforeNext = await get('lessons/' + next.body.data.id);
    const rejected = await association(id, next.body.data.id, 2);
    expect(rejected.status).toBe(422);
    expect((await get('schedules/' + id)).body).toEqual(beforeGrade.body);
    expect((await get('lessons/' + retained.body.data.id)).body).toEqual(
      beforeRetained.body
    );
    expect((await get('lessons/' + next.body.data.id)).body).toEqual(beforeNext.body);
    expect(beforeGrade.body.data.lessonIds).toEqual([retained.body.data.id]);
    expect(beforeNext.body.data.studentIds).toEqual([]);
  });
  it('REGRESSION AC-FR-008-02: manager cannot mutate or offer enrollment for an inactive student membership', async () => {
    const l = await lesson(),
      g = await grade(),
      id = g.body.data.id;
    const beforeLesson = await get('lessons/' + l.body.data.id);
    const memberships = (await get('memberships')).body.data as Array<{
      id: string;
      email: string;
      version: number;
    }>;
    const membership = memberships.find(m => m.email === 'student@example.test')!;
    expect(
      (
        await request(server())
          .patch('/api/v1/memberships/' + membership.id)
          .set('Authorization', 'Bearer ' + token)
          .set('Content-Type', 'application/merge-patch+json')
          .set('If-Match', '"' + membership.version + '"')
          .send({ state: 'inactive', reason: 'Revisão institucional' })
      ).status
    ).toBe(200);
    expect((await patchGrade(id, { curriculumId })).status).toBe(404);
    expect((await association(id, l.body.data.id, 1, token)).status).toBe(404);
    expect((await get('schedules/' + id + '/eligible-lessons')).status).toBe(404);
    expect((await get('schedules/' + id)).body).toEqual(g.body);
    expect((await get('lessons/' + l.body.data.id)).body).toEqual(beforeLesson.body);
  });

  it('REGRESSION removeLessonFromSchedule: removes inactive lessons and treats absent associations as no-op after matching version', async () => {
    const l = await lesson(),
      g = await grade({ lessonIds: [l.body.data.id] }),
      id = g.body.data.id;
    expect(
      (
        await request(server())
          .delete('/api/v1/lessons/' + l.body.data.id)
          .set('Authorization', 'Bearer ' + token)
          .set('If-Match', '"1"')
      ).status
    ).toBe(204);
    expect((await association(id, l.body.data.id, 1, token, 'delete')).status).toBe(204);
    const after = await get('schedules/' + id);
    expect(after.body.data.lessonIds).toEqual([]);
    expect(after.body.meta.version).toBe(2);
    const absent = randomUUID();
    expect((await association(id, absent, 2, token, 'delete')).status).toBe(204);
    expect((await get('schedules/' + id)).body).toEqual(after.body);
    expect((await association(id, absent, 1, token, 'delete')).status).toBe(409);
    expect((await get('lessons/' + l.body.data.id)).body.data.state).toBe('inactive');
  });
});
