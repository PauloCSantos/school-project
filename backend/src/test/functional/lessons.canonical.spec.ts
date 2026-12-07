import { provisionLegacyRole } from '../support/onboarding';
import request from 'supertest';
import { randomUUID } from 'crypto';
import type { createApplication as Factory } from '@/main/app';
process.env.JWT_SECRET = 'lessons-test-secret';
process.env.ENVIRONMENT = 'development';
let createApplication: typeof Factory;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});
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

describe('FEAT-005 canonical lessons through app.ts', () => {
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
  const registration = async (email: string, role: string) => {
    const r = await provisionLegacyRole(
      request(server()),
      token,
      {
        mode: 'complete',
        role,
        credential: { email, initialPassword: password },
        person,
        profile:
          role === 'student'
            ? { paymentYear: 1200 }
            : {
                graduation: 'Matemática',
                academicTitle: 'Mestrado',
                salary: { amount: 5000 },
              },
      },
      randomUUID()
    );
    expect(r.status).toBe(201);
    return r.body.data.profileId as string;
  };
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
    a = createApplication();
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
  });
  // REGRESSION FR-015: use the canonical HTTP composition, not a directory mock.
  it('AC-FR-015-01/02/04: create/detail/update project exact authorized profile names and refuse derived writes', async () => {
    const secondStudent = await registration('second-student@example.test', 'student');
    const created = await post('lessons', {
      ...payload(),
      studentIds: [secondStudent, studentId],
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    const references = [secondStudent, studentId].map(id => ({
      id,
      displayName: 'Ana Martins',
    }));
    expect(created.body.data.teacher).toEqual({
      id: teacherId,
      displayName: 'Ana Martins',
    });
    expect(created.body.data.students).toEqual(references);
    expect(created.body.data.name).toBe('Matemática');
    expect((await get('lessons/' + id)).body).toEqual(created.body);
    const teacherView = await get('lessons/' + id, teacherToken);
    expect(teacherView.body.data.students).toEqual(references);
    const studentView = await get('lessons/' + id, studentToken);
    expect(studentView.body.data.studentIds).toEqual([studentId]);
    expect(studentView.body.data.students).toEqual([
      { id: studentId, displayName: 'Ana Martins' },
    ]);
    expect(studentView.body.data.teacher).toEqual(created.body.data.teacher);
    expect((await get('lessons', otherTeacherToken)).body.data).toEqual([]);
    for (const access of [teacherToken, studentToken]) {
      const directory = await get('people', access);
      expect(directory.status).toBe(200);
      expect(directory.body.data).toHaveLength(1);
    }
    for (const derived of [
      { teacher: created.body.data.teacher },
      { students: references },
    ]) {
      expect((await post('lessons', { ...payload(), ...derived })).status).toBe(400);
      expect((await patch(id, derived)).status).toBe(400);
    }
    const changed = await patch(id, { teacherId: otherTeacherId });
    expect(changed.status).toBe(200);
    expect(changed.body.data.teacher).toEqual({
      id: otherTeacherId,
      displayName: 'Ana Martins',
    });
    expect(changed.body.data.students).toEqual(references);
    expect(JSON.stringify(changed.body)).not.toMatch(
      /email|birthday|salary|address|password/
    );
  });

  it('AC-FR-015-04/05: list pagination retains homonyms, current/long/null/inactive names and exact IDs', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const created = await post('lessons', { ...payload(), name: 'Aula ' + i });
      expect(created.status).toBe(201);
      ids.push(created.body.data.id);
    }
    const profiles = (await get('profiles/teacher')).body.data as Array<{
      id: string;
      personId: string;
    }>;
    const teacherPerson = profiles.find(p => p.id === teacherId)!.personId;
    const students = (await get('profiles/student')).body.data as Array<{
      id: string;
      personId: string;
    }>;
    const studentPerson = students.find(p => p.id === studentId)!.personId;
    // Controlled database boundary represents a retained relation with an unavailable name.
    const longName = 'Ána ' + 'Maria '.repeat(30) + '<Escola> & Martins';
    await a.database.write(async () => {
      const people = a.database.collection(
        'people',
        () => new Map<string, { name?: { fullName?: string } }>()
      );
      people.get(teacherPerson)!.name = { fullName: longName };
      people.get(studentPerson)!.name = undefined;
    });
    const memberships = (await get('memberships')).body.data as Array<{
      id: string;
      email: string;
      version: number;
    }>;
    const membership = memberships.find(m => m.email === 'teacher@example.test')!;
    const inactive = await request(server())
      .patch('/api/v1/memberships/' + membership.id)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"' + membership.version + '"')
      .send({ state: 'inactive', reason: 'Revisão institucional' });
    expect(inactive.status).toBe(200);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await get(
        'lessons?page[size]=1' +
          (cursor ? '&page[after]=' + encodeURIComponent(cursor) : '')
      );
      expect(page.status).toBe(200);
      for (const lesson of page.body.data) {
        expect(lesson.teacher).toEqual({ id: teacherId, displayName: longName });
        expect(lesson.students).toEqual([{ id: studentId, displayName: null }]);
        expect(lesson.studentIds).toEqual([studentId]);
        seen.push(lesson.id);
      }
      cursor = page.body.page.next;
    } while (cursor);
    expect(seen.sort()).toEqual(ids.sort());
    expect((await get('lessons/' + ids[0])).body.data.teacher.displayName).toBe(longName);
  });

  it('AC-FR-015-02/04: multipapel resolves through profile identity and foreign tenant names never leak', async () => {
    const linked = await post('people/registrations', {
      mode: 'complete',
      role: 'student',
      credential: { email: 'teacher@example.test' },
      person,
      profile: { paymentYear: 1200 },
    });
    expect(linked.status).toBe(201);
    const linkedStudent = linked.body.data.profileId;
    expect(linkedStudent).not.toBe(teacherId);
    const r = await post('lessons', {
      ...payload(),
      studentIds: [linkedStudent, studentId],
    });
    expect(r.status).toBe(201);
    expect(r.body.data.teacher).toEqual({ id: teacherId, displayName: 'Ana Martins' });
    expect(r.body.data.students).toEqual([
      { id: linkedStudent, displayName: 'Ana Martins' },
      { id: studentId, displayName: 'Ana Martins' },
    ]);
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
    expect((await get('lessons/' + r.body.data.id, foreignToken)).status).toBe(404);
    expect((await get('lessons', foreignToken)).body.data).toEqual([]);
    // Same profile UUID in another tenant must not change local identity resolution.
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
        .collection('teacherProfiles', () => new Map())
        .set(foreign.body.masterId, new Map([[teacherId, { userId: foreignPerson }]]));
    });
    expect((await get('lessons/' + r.body.data.id)).body).toEqual(r.body);
  });

  it('AC-FR-007-01/03 D-035: explicit pairs survive create/read and removal targets one meetingId', async () => {
    const r = await post('lessons', payload());
    expect(r.status).toBe(201);
    expect(r.headers.etag).toBe('"1"');
    expect(r.body.data.meetings).toHaveLength(3);
    expect(
      r.body.data.meetings.map((m: { weekday: string; startTime: string }) => [
        m.weekday,
        m.startTime,
      ])
    ).toEqual([
      ['monday', '08:00'],
      ['monday', '10:00'],
      ['tuesday', '08:00'],
    ]);
    const id = r.body.data.id,
      m = r.body.data.meetings[0].id;
    const remove = () =>
      request(server())
        .delete('/api/v1/lessons/' + id + '/meetings/' + m)
        .set('Authorization', 'Bearer ' + token)
        .set('If-Match', '"2"');
    expect(
      (
        await request(server())
          .delete('/api/v1/lessons/' + id + '/meetings/' + m)
          .set('Authorization', 'Bearer ' + token)
          .set('If-Match', '"1"')
      ).status
    ).toBe(204);
    expect((await remove()).status).toBe(204);
    const after = await get('lessons/' + id);
    expect(after.body.data.meetings).toEqual(r.body.data.meetings.slice(1));
    expect(after.body.meta.version).toBe(2);
  });
  it('D-035: duplicate set/POST, invalid fields and stale versions do not mutate; replay conserves identity', async () => {
    const b = payload();
    expect(
      (await post('lessons', { ...b, meetings: [b.meetings[0], b.meetings[0]] })).status
    ).toBe(409);
    expect((await get('lessons')).body.data).toHaveLength(0);
    const key = randomUUID();
    const r = await post('lessons', b, key);
    const replay = await post('lessons', b, key);
    expect(replay.body).toEqual(r.body);
    expect((await post('lessons', { ...b, name: 'Outro' }, key)).status).toBe(409);
    const id = r.body.data.id;
    const meeting = (body: object, key = randomUUID(), version = 1) =>
      post('lessons/' + id + '/meetings', body, key).set('If-Match', '"' + version + '"');
    expect((await meeting(b.meetings[0])).status).toBe(409);
    for (const body of [
      { weekday: 'mon', startTime: '08:00' },
      { weekday: 'monday', startTime: '24:00' },
      { weekday: 'monday', startTime: '08:00', id: randomUUID() },
    ])
      expect((await meeting(body)).status).toBe(400);
    const mk = randomUUID(),
      valid = { weekday: 'friday', startTime: '12:00' };
    const added = await meeting(valid, mk);
    expect(added.status).toBe(201);
    expect((await meeting(valid, mk)).body).toEqual(added.body);
    expect((await meeting({ ...valid, startTime: '13:00' }, mk)).status).toBe(409);
    expect((await meeting({ weekday: 'sunday', startTime: '12:00' })).status).toBe(409);
    expect((await get('lessons/' + id)).body.data.meetings).toHaveLength(4);
  });
  it('D-035 NFR-003: concurrent duplicate requests yield one meeting and one conflict', async () => {
    const r = await post('lessons', { ...payload(), meetings: [] });
    const id = r.body.data.id;
    const results = await Promise.all(
      [1, 2].map(() =>
        post('lessons/' + id + '/meetings', {
          weekday: 'monday',
          startTime: '08:00',
        }).set('If-Match', '"1"')
      )
    );
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    expect((await get('lessons/' + id)).body.data.meetings).toHaveLength(1);
    const key = randomUUID();
    const replay = await Promise.all(
      [1, 2].map(() =>
        post(
          'lessons/' + id + '/meetings',
          { weekday: 'friday', startTime: '08:00' },
          key
        ).set('If-Match', '"2"')
      )
    );
    expect(replay.map(r => r.status)).toEqual([201, 201]);
    expect(replay[0].body).toEqual(replay[1].body);
    expect((await get('lessons/' + id)).body.data.meetings).toHaveLength(2);
  });
  it('AC-R12-007-01: rejects a meeting that crosses midnight but permits midnight as its end', async () => {
    const body = { ...payload(), meetings: [{ weekday: 'monday', startTime: '23:30' }] };
    await post('lessons', body)
      .expect(422)
      .expect(result => expect(result.body.error.code).toBe('INVALID_MEETING_INTERVAL'));
    await post('lessons', { ...body, durationMinutes: 30 }).expect(201);
  });

  it('REGRESSION: academic schedule refuses an unmapped duration outside its contract', async () => {
    const legacy = await request(server())
      .post('/lesson')
      .auth(token, { type: 'bearer' })
      .send({
        name: 'Aula legada',
        duration: 30.5,
        teacher: teacherId,
        subject: subjectId,
        semester: 1,
        studentsList: [],
        days: ['mon'],
        times: ['08:00'],
      })
      .expect(201);
    const path = 'lessons/' + legacy.body.id;
    await get(path)
      .expect(200)
      .expect(response => expect(response.body.data.durationMinutes).toBe(30.5));
    await get(path + '/academic-schedule')
      .expect(422)
      .expect(response =>
        expect(response.body.error.code).toBe('ACADEMIC_MAPPING_REQUIRED')
      );
  });

  it('AC-FR-007-02/04 and AC-R12-007-06: teacher may edit own lessons and meetings and only read the roster', async () => {
    const denied = await post(
      'lessons',
      { ...payload(), teacherId: otherTeacherId, studentIds: [] },
      randomUUID(),
      teacherToken
    );
    expect(denied.status).toBe(404);
    await post('lessons', payload(), randomUUID(), teacherToken).expect(403);
    expect((await get('lessons', teacherToken)).body.data).toEqual([]);
    const r = await post(
      'lessons',
      { ...payload(), studentIds: [] },
      randomUUID(),
      teacherToken
    );
    expect(r.status).toBe(201);
    const id = r.body.data.id;
    expect((await get('lessons/' + id, otherTeacherToken)).status).toBe(404);
    expect((await get('lessons', otherTeacherToken)).body.data).toEqual([]);
    expect((await patch(id, { name: 'Outra turma' }, 1, teacherToken)).status).toBe(200);
    expect((await patch(id, { teacherId: otherTeacherId }, 2, teacherToken)).status).toBe(
      404
    );
    expect(
      (
        await request(server())
          .delete('/api/v1/lessons/' + id)
          .set('Authorization', 'Bearer ' + teacherToken)
          .set('If-Match', '"2"')
      ).status
    ).toBe(403);
    expect((await patch(id, { name: 'Invasão' }, 2, studentToken)).status).toBe(403);
    expect((await get('lessons/' + id)).body.data.name).toBe('Outra turma');
    const association = (method: 'put' | 'delete', version: number, access: string) =>
      request(server())
        [method]('/api/v1/lessons/' + id + '/students/' + studentId)
        .set('Authorization', 'Bearer ' + access)
        .set('If-Match', '"' + version + '"');
    await association('put', 1, teacherToken).expect(403);
    await association('put', 2, token).expect(204);
    await association('delete', 2, teacherToken).expect(403);
    for (const [route, field] of [
      ['add', 'newStudentsList'],
      ['remove', 'studentsListToRemove'],
    ]) {
      await request(server())
        .post('/lesson/student/' + route)
        .auth(teacherToken, { type: 'bearer' })
        .send({ id, [field]: [studentId] })
        .expect(403);
    }
    expect((await get('lessons/' + id, teacherToken)).body.data.studentIds).toEqual([
      studentId,
    ]);
    expect((await get('lessons/' + id, studentToken)).body.data.studentIds).toEqual([
      studentId,
    ]);
    await association('delete', 3, token).expect(204);
    await association('delete', 4, token).expect(204);
    expect((await get('lessons/' + id, studentToken)).status).toBe(404);
    expect((await get('lessons/' + id)).body.data.studentIds).toEqual([]);
    expect(
      (
        await post(
          'lessons/' + id + '/meetings',
          { weekday: 'sunday', startTime: '08:00' },
          randomUUID(),
          teacherToken
        ).set('If-Match', '"4"')
      ).status
    ).toBe(201);
  });
  it('REGRESSION AC-FR-007-02: legacy deactivation rejects the lesson teacher without state/version changes', async () => {
    const created = await post(
      'lessons',
      { ...payload(), studentIds: [] },
      randomUUID(),
      teacherToken
    );
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    const before = (await get('lessons/' + id)).body;
    const denied = await request(server())
      .delete('/lesson/' + id)
      .set('Authorization', 'Bearer ' + teacherToken);
    expect(denied.status).toBe(403);
    expect((await get('lessons/' + id)).body).toEqual(before);
    expect(a.lessonRepository.version(org, id)).toBe(1);
  });
  it('AC-FR-007-04 NFR-002/003: missing/cross-tenant/ineligible refs fail before publication and preserve state', async () => {
    const r = await post('lessons', payload());
    const id = r.body.data.id;
    const b = await request(server()).post('/registerTenant').send({
      email: 'external@example.test',
      password,
      role: 'master',
      cnpj: '12345678000122',
    });
    const external = await login('external@example.test', 'master', b.body.masterId);
    expect((await get('lessons/' + id, external)).status).toBe(404);
    expect((await patch(id, { teacherId: randomUUID() })).status).toBe(404);
    expect(
      (await post('lessons', { ...payload(), studentIds: [studentId, randomUUID()] }))
        .status
    ).toBe(404);
    expect(
      (await post('lessons', { ...payload(), subjectId: randomUUID() })).status
    ).toBe(404);
    expect(
      (
        await post(
          'lessons/' + id + '/meetings',
          { weekday: 'monday', startTime: '12:00' },
          randomUUID(),
          external
        ).set('If-Match', '"1"')
      ).status
    ).toBe(404);
    expect((await get('lessons/' + id)).body).toEqual(r.body);
    expect((await get('lessons')).body.data).toHaveLength(1);
  });
  it('AC-FR-007 NFR-004: schema/header/session errors use safe envelopes and no mutation', async () => {
    for (const value of [
      { durationMinutes: 0 },
      { durationMinutes: 1441 },
      { durationMinutes: 1.5 },
      { semester: 3 },
      { name: '' },
      { name: 'x'.repeat(161) },
      { studentIds: [studentId, studentId] },
      { tenantId: org },
    ])
      expect((await post('lessons', { ...payload(), ...value })).status).toBe(400);
    expect((await post('lessons', payload(), 'short')).status).toBe(400);
    expect(
      (
        await request(server())
          .post('/api/v1/lessons')
          .set('Authorization', 'Bearer ' + token)
          .set('Content-Type', 'application/json')
          .send('{bad')
      ).body.error.code
    ).toBe('BAD_REQUEST');
    expect((await get('lessons', 'invalid')).status).toBe(401);
    const r = await post('lessons', payload());
    expect(r.status).toBe(201);
    const id = r.body.data.id;
    expect((await patch(id, { name: 'X' }, 99)).status).toBe(409);
    expect(
      (
        await request(server())
          .patch('/api/v1/lessons/' + id)
          .set('Authorization', 'Bearer ' + token)
          .set('If-Match', '"1"')
          .send({ name: 'X' })
      ).status
    ).toBe(400);
    expect(
      (
        await request(server())
          .patch('/api/v1/lessons/' + id)
          .set('Authorization', 'Bearer ' + token)
          .set('Content-Type', 'application/merge-patch+json')
          .send({ name: 'X' })
      ).status
    ).toBe(400);
    expect((await get('lessons/' + id)).body).toEqual(r.body);
    expect(JSON.stringify(r.body)).not.toMatch(/password|secret|email/);
  });
  it('AC-FR-007-02: cursor is opaque, tenant/actor/filter bound and pagination returns all resources', async () => {
    for (let i = 0; i < 3; i++)
      expect(
        (
          await post('lessons', {
            ...payload(),
            name: 'Turma ' + i,
            semester: i === 2 ? 2 : 1,
          })
        ).status
      ).toBe(201);
    const first = await get('lessons?page[size]=1&period=1');
    expect(first.body.data).toHaveLength(1);
    expect(first.body.page.next).toEqual(expect.any(String));
    const next = await get(
      'lessons?page[size]=1&period=1&page[after]=' +
        encodeURIComponent(first.body.page.next)
    );
    expect(next.body.data).toHaveLength(1);
    expect(next.body.data[0].id).not.toBe(first.body.data[0].id);
    expect(next.body.page.next).toBeNull();
    expect((await get('lessons?page[size]=101')).status).toBe(400);
    expect((await get('lessons?page[after]=forged')).status).toBe(400);
    expect(
      (
        await get(
          'lessons?period=2&page[after]=' + encodeURIComponent(first.body.page.next)
        )
      ).status
    ).toBe(400);
    expect(
      (
        await get(
          'lessons?period=1&page[after]=' + encodeURIComponent(first.body.page.next),
          teacherToken
        )
      ).status
    ).toBe(400);
  });
  it('AC-FR-009-01 D-030: transfers all 12 evaluations, retains IDs/state/academic records and moves authority', async () => {
    const r = await post('lessons', payload()),
      id = r.body.data.id;
    const independent = await post('lessons', { ...payload(), name: 'Outra aula' });
    const evaluationIds: string[] = [];
    for (let i = 0; i < 12; i++) {
      const e = await request(server())
        .post('/evaluation')
        .set('Authorization', 'Bearer ' + token)
        .send({ lesson: id, teacher: teacherId, type: 'Prova escrita', value: 10 });
      expect(e.status).toBe(201);
      evaluationIds.push(e.body.id);
    }
    const extra = await request(server())
      .post('/evaluation')
      .set('Authorization', 'Bearer ' + token)
      .send({
        lesson: independent.body.data.id,
        teacher: teacherId,
        type: 'Prova escrita',
        value: 9,
      });
    expect(extra.status).toBe(201);
    const note = await request(server())
      .post('/note')
      .set('Authorization', 'Bearer ' + token)
      .send({ evaluation: evaluationIds[0], student: studentId, note: 8 });
    expect(note.status).toBe(201);
    const attendance = await request(server())
      .post('/attendance')
      .set('Authorization', 'Bearer ' + token)
      .send({
        lesson: id,
        date: '2026-10-12',
        day: 'mon',
        hour: '08:00',
        studentsPresent: [studentId],
      });
    expect(attendance.status).toBe(201);
    const noteBefore = (
      await request(server())
        .get('/note/' + note.body.id)
        .set('Authorization', 'Bearer ' + token)
    ).body;
    const attendanceBefore = (
      await request(server())
        .get('/attendance/' + attendance.body.id)
        .set('Authorization', 'Bearer ' + token)
    ).body;
    const before = await a.evaluationRepository.findByLesson(org, id);
    const transferred = await patch(id, { teacherId: otherTeacherId });
    expect(transferred.status).toBe(200);
    const after = await a.evaluationRepository.findByLesson(org, id);
    expect(after).toHaveLength(12);
    expect(after.map(e => e.id.value)).toEqual(evaluationIds);
    expect(after.map(e => [e.teacher, e.type, e.value, e.state])).toEqual(
      before.map(e => [otherTeacherId, e.type, e.value, e.state])
    );
    expect(after.every(e => a.evaluationRepository.version(org, e.id.value) === 2)).toBe(
      true
    );
    expect((await a.evaluationRepository.find(org, extra.body.id))!.teacher).toBe(
      teacherId
    );
    expect(
      (
        await request(server())
          .get('/note/' + note.body.id)
          .set('Authorization', 'Bearer ' + token)
      ).body
    ).toEqual(noteBefore);
    expect(
      (
        await request(server())
          .get('/attendance/' + attendance.body.id)
          .set('Authorization', 'Bearer ' + token)
      ).body
    ).toEqual(attendanceBefore);
    expect((await get('lessons/' + id, teacherToken)).status).toBe(404);
    expect((await get('lessons/' + id, otherTeacherToken)).status).toBe(200);
    expect(
      (
        await request(server())
          .get('/evaluation/' + evaluationIds[0])
          .set('Authorization', 'Bearer ' + teacherToken)
      ).status
    ).toBe(404);
    const visible = await request(server())
      .get('/evaluation/' + evaluationIds[0])
      .set('Authorization', 'Bearer ' + otherTeacherToken);
    expect(visible.status).toBe(200);
    expect(visible.body.teacher).toBe(otherTeacherId);
    expect(visible.body.version).toBe(2);
    expect((await get('lessons/' + independent.body.data.id, teacherToken)).status).toBe(
      200
    );
    expect(
      (await get('lessons/' + independent.body.data.id, otherTeacherToken)).status
    ).toBe(404);
    const repeat = await patch(id, { teacherId: otherTeacherId }, 2);
    expect(repeat.status).toBe(200);
    expect(repeat.body.meta.version).toBe(2);
    expect(after.every(e => a.evaluationRepository.version(org, e.id.value) === 2)).toBe(
      true
    );
    expect((await patch(id, { teacherId }, 1)).status).toBe(409);
    expect((await get('lessons/' + id)).body.data.meetings).toEqual(r.body.data.meetings);
  });
  it('D-030 NFR-003: failure after an evaluation candidate write rolls back the entire transfer', async () => {
    const r = await post('lessons', payload()),
      id = r.body.data.id;
    for (let i = 0; i < 2; i++)
      expect(
        (
          await request(server())
            .post('/evaluation')
            .set('Authorization', 'Bearer ' + token)
            .send({ lesson: id, teacher: teacherId, type: 'Prova escrita', value: 10 })
        ).status
      ).toBe(201);
    const before = await a.evaluationRepository.findByLesson(org, id);
    const original = a.evaluationRepository.update.bind(a.evaluationRepository);
    const spy = jest
      .spyOn(a.evaluationRepository, 'update')
      .mockImplementationOnce(original)
      .mockImplementationOnce(async (tenant, e) => {
        await original(tenant, e);
        throw Error('private candidate failure');
      });
    const failed = await patch(id, { teacherId: otherTeacherId });
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain('private candidate');
    spy.mockRestore();
    expect((await get('lessons/' + id)).body).toEqual(r.body);
    expect(await a.evaluationRepository.findByLesson(org, id)).toEqual(before);
    expect(before.every(e => a.evaluationRepository.version(org, e.id.value) === 1)).toBe(
      true
    );
    expect((await patch(id, { teacherId: otherTeacherId })).status).toBe(200);
  });
  it('D-030: manager evaluation creation/retargeting cannot diverge from current lesson; race never commits a stale teacher', async () => {
    const r = await post('lessons', payload()),
      id = r.body.data.id;
    const create = (teacher = teacherId) =>
      request(server())
        .post('/evaluation')
        .set('Authorization', 'Bearer ' + token)
        .send({ lesson: id, teacher, type: 'Prova escrita', value: 10 });
    expect((await create(otherTeacherId)).status).toBe(422);
    expect(await a.evaluationRepository.findByLesson(org, id)).toEqual([]);
    const results = await Promise.all([
      patch(id, { teacherId: otherTeacherId }),
      create(),
    ]);
    expect(results[0].status).toBe(200);
    expect([201, 422]).toContain(results[1].status);
    const evaluations = await a.evaluationRepository.findByLesson(org, id);
    expect(evaluations.every(e => e.teacher === otherTeacherId)).toBe(true);
    const e = await create(otherTeacherId);
    expect(e.status).toBe(201);
    const edit = await request(server())
      .patch('/evaluation')
      .set('Authorization', 'Bearer ' + token)
      .send({
        id: e.body.id,
        lesson: id,
        teacher: teacherId,
        type: 'Prova escrita',
        value: 8,
      });
    expect(edit.status).toBe(422);
    expect((await a.evaluationRepository.find(org, e.body.id))!.teacher).toBe(
      otherTeacherId
    );
  });

  it('AC-FR-007-02/04: ineligible teacher is refused and manager deactivation is idempotent', async () => {
    const r = await post('lessons', payload()),
      id = r.body.data.id;
    const memberships = (await get('memberships')).body.data as Array<{
      id: string;
      email: string;
      version: number;
    }>;
    const membership = memberships.find(m => m.email === 'other@example.test')!;
    expect(membership).toBeDefined();
    const inactive = await request(server())
      .patch('/api/v1/memberships/' + membership.id)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"' + membership.version + '"')
      .send({ state: 'inactive', reason: 'Revisão institucional' });
    expect(inactive.status).toBe(200);
    expect((await patch(id, { teacherId: otherTeacherId })).status).toBe(404);
    expect((await get('lessons/' + id)).body).toEqual(r.body);
    const remove = (version: number) =>
      request(server())
        .delete('/api/v1/lessons/' + id)
        .set('Authorization', 'Bearer ' + token)
        .set('If-Match', '"' + version + '"');
    expect((await remove(1)).status).toBe(204);
    expect((await remove(2)).status).toBe(204);
    expect((await get('lessons/' + id)).body.data.state).toBe('inactive');
    expect((await get('lessons/not-a-uuid')).status).toBe(400);
  });
  it('D-030 REGRESSION: legacy adapter transfer coordinates evaluation without inventing meeting pairs', async () => {
    const body = {
      name: 'Aula legada',
      duration: 60,
      teacher: teacherId,
      subject: subjectId,
      semester: 1,
      studentsList: [studentId],
      days: ['mon', 'tue'],
      times: ['08:00', '10:00'],
    };
    const created = await request(server())
      .post('/lesson')
      .set('Authorization', 'Bearer ' + token)
      .send(body);
    expect(created.status).toBe(201);
    const id = created.body.id;
    const evaluation = await request(server())
      .post('/evaluation')
      .set('Authorization', 'Bearer ' + token)
      .send({ lesson: id, teacher: teacherId, type: 'Prova', value: 10 });
    expect(evaluation.status).toBe(201);
    const transfer = await request(server())
      .patch('/lesson')
      .set('Authorization', 'Bearer ' + token)
      .send({ id, teacher: otherTeacherId });
    expect(transfer.status).toBe(200);
    const after = await request(server())
      .get('/evaluation/' + evaluation.body.id)
      .set('Authorization', 'Bearer ' + token);
    expect(after.body.teacher).toBe(otherTeacherId);
    const legacy = await request(server())
      .get('/lesson/' + id)
      .set('Authorization', 'Bearer ' + token);
    expect(legacy.body.days).toEqual(body.days);
    expect(legacy.body.times).toEqual(body.times);
    const canonical = await get('lessons/' + id);
    expect(canonical.status).toBe(200);
    expect(canonical.body.data.meetings).toEqual([]);
  });

  it('REGRESSION birthday civil: canonical person resolves teacher identity through legacy lesson authorization', async () => {
    const created = await request(server())
      .post('/lesson')
      .set('Authorization', 'Bearer ' + token)
      .send({
        name: 'Aula legada',
        duration: 60,
        teacher: teacherId,
        subject: subjectId,
        semester: 1,
        studentsList: [studentId],
        days: ['mon'],
        times: ['08:00'],
      });
    expect(created.status).toBe(201);
    const response = await request(server())
      .get('/lessons?quantity=10&offset=0')
      .set('Authorization', 'Bearer ' + teacherToken);
    expect(response.status).toBe(200);
    expect(response.body.map((e: { id: string }) => e.id)).toEqual([created.body.id]);
  });
});
