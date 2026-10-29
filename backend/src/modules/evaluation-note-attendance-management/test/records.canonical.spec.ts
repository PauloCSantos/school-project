import request from 'supertest';
import { randomUUID } from 'crypto';
import type { createApplication as Factory } from '@/main/app';
process.env.JWT_SECRET = 'lessons-test-secret';
process.env.ENVIRONMENT = 'development';
const { createApplication } = require('@/main/app') as {
  createApplication: typeof Factory;
};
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

describe('FEAT-007 canonical records through app.ts', () => {
  let a: ReturnType<typeof createApplication>,
    token: string,
    org: string,
    teacherId: string,
    otherTeacherId: string,
    studentId: string,
    subjectId: string,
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
  const login = async (email: string, role: string, organizationId = org) =>
    (
      await request(server())
        .post('/api/v1/auth/sessions')
        .set('Origin', 'http://localhost:4200')
        .send({ email, password, role, organizationId })
    ).body.accessToken as string;
  const registration = async (email: string, role: string) => {
    const r = await post('people/registrations', {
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
    });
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
    otherTeacherToken = await login('other@example.test', 'teacher');
    studentToken = await login('student@example.test', 'student');
    const s = await post('subjects', { name: 'Matemática', description: 'Álgebra' });
    expect(s.status).toBe(201);
    subjectId = s.body.data.id;
  });
  // REGRESSION FR-015: authorized resource projections through the real HTTP composition.
  it('AC-FR-015-01/02/04/06: create/detail/list/update return exact read-only profile labels', async () => {
    const l = (await post('lessons', payload())).body.data;
    const eb = { lessonId: l.id, teacherId, type: 'Prova', maxScore: 20 };
    const evaluation = await post('evaluations', eb);
    const gb = { evaluationId: evaluation.body.data.id, studentId, score: 5 };
    const grade = await post('grades', gb);
    const ab = {
      lessonId: l.id,
      occurredOn: '2026-10-19',
      weekday: 'monday',
      startTime: '08:00',
      presentStudentIds: [studentId],
    };
    const attendance = await post('attendance-occurrences', ab);
    const cases = [
      {
        path: 'evaluations',
        created: evaluation,
        body: eb,
        field: 'teacher',
        expected: { id: teacherId, displayName: 'Ana Martins' },
        patch: { type: 'Quiz' },
      },
      {
        path: 'grades',
        created: grade,
        body: gb,
        field: 'student',
        expected: { id: studentId, displayName: 'Ana Martins' },
        patch: { score: 4 },
      },
      {
        path: 'attendance-occurrences',
        created: attendance,
        body: ab,
        field: 'presentStudents',
        expected: [{ id: studentId, displayName: 'Ana Martins' }],
        patch: { startTime: '10:00' },
      },
    ];
    const teacher = await login('teacher@example.test', 'teacher');
    for (const row of cases) {
      expect(row.created.status).toBe(201);
      expect(row.created.body.data[row.field]).toEqual(row.expected);
      const id = row.created.body.data.id;
      for (const access of [token, studentToken, teacher]) {
        const detail = await get(row.path + '/' + id, access);
        expect(detail.status).toBe(200);
        expect(detail.body.data[row.field]).toEqual(row.expected);
        const list = await get(row.path, access);
        expect(list.status).toBe(200);
        expect(list.body.data[0][row.field]).toEqual(row.expected);
        expect(JSON.stringify(detail.body)).not.toMatch(
          /email|address|salary|birthday|password/
        );
      }
      const updated = await edit(row.path + '/' + id, row.patch);
      expect(updated.status).toBe(200);
      expect(updated.body.data[row.field]).toEqual(row.expected);
      expect(updated.body.meta.version).toBe(2);
      expect(
        (await post(row.path, { ...row.body, [row.field]: row.expected })).status
      ).toBe(400);
      expect(
        (await edit(row.path + '/' + id, { ...row.patch, [row.field]: row.expected }, 2))
          .status
      ).toBe(400);
      expect((await get(row.path + '/' + id)).body).toEqual(updated.body);
      expect((await get(row.path + '/' + id, otherTeacherToken)).status).toBe(404);
    }
  });

  it('AC-FR-015-02/04/05/06: pages, homonyms, multipapel, current/null/inactive names and scoped attendance', async () => {
    const second = await registration('second@example.test', 'student');
    const linked = await post('people/registrations', {
      mode: 'complete',
      role: 'student',
      credential: { email: 'teacher@example.test' },
      person,
      profile: { paymentYear: 1200 },
    });
    expect(linked.status).toBe(201);
    const linkedId = linked.body.data.profileId as string;
    expect(linkedId).not.toBe(teacherId);
    const ids = [second, studentId, linkedId];
    const l = (await post('lessons', { ...payload(), studentIds: ids })).body.data;
    const e = (
      await post('evaluations', { lessonId: l.id, teacherId, type: 'P', maxScore: 5 })
    ).body.data;
    for (const id of ids)
      expect(
        (await post('grades', { evaluationId: e.id, studentId: id, score: 3 })).status
      ).toBe(201);
    const b = {
      lessonId: l.id,
      occurredOn: '2026-10-19',
      weekday: 'monday',
      startTime: '08:00',
      presentStudentIds: ids,
    };
    const attendance = await post('attendance-occurrences', b);
    expect(attendance.status).toBe(201);
    const initial = attendance.body.data;
    expect(initial.presentStudents).toEqual(
      ids.map(id => ({ id, displayName: 'Ana Martins' }))
    );
    const profiles = (await get('profiles/student')).body.data as Array<{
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
      people.get(profiles.find(p => p.id === linkedId)!.personId)!.name = undefined;
    });
    const memberships = (await get('memberships')).body.data as Array<{
      id: string;
      email: string;
      version: number;
    }>;
    const membership = memberships.find(m => m.email === 'second@example.test')!;
    expect(
      (
        await edit(
          'memberships/' + membership.id,
          { state: 'inactive', reason: 'Revisão' },
          membership.version
        )
      ).status
    ).toBe(200);
    const expected = (id: string) => ({
      id,
      displayName:
        id === studentId
          ? longName
          : id === linkedId || id === teacherId
            ? null
            : 'Ana Martins',
    });
    let cursor: string | null = null;
    const seen: string[] = [];
    do {
      const page = await get(
        'grades?page[size]=1' +
          (cursor ? '&page[after]=' + encodeURIComponent(cursor) : '')
      );
      expect(page.status).toBe(200);
      expect(page.body.data).toHaveLength(1);
      const row = page.body.data[0];
      expect(row.student).toEqual(expected(row.studentId));
      seen.push(row.studentId);
      cursor = page.body.page.next;
    } while (cursor);
    expect(seen.sort()).toEqual([...ids].sort());
    expect((await get('evaluations/' + e.id)).body.data.teacher).toEqual(
      expected(teacherId)
    );
    expect(
      (await get('attendance-occurrences/' + initial.id)).body.data.presentStudents
    ).toEqual(ids.map(expected));
    const own = await get('attendance-occurrences/' + initial.id, studentToken);
    expect(own.body).toEqual(expect.objectContaining({ data: expect.any(Object) }));
    expect(own.body.data.presentStudentIds).toEqual([studentId]);
    expect(own.body.data.presentStudents).toEqual([expected(studentId)]);
    expect(
      (await get('attendance-occurrences', studentToken)).body.data[0].presentStudents
    ).toEqual([expected(studentId)]);
    expect(
      (await get('grades', studentToken)).body.data.map(
        (g: { studentId: string }) => g.studentId
      )
    ).toEqual([studentId]);
    const empty = await post('attendance-occurrences', {
      ...b,
      startTime: '10:00',
      presentStudentIds: [],
    });
    expect(empty.body.data.presentStudents).toEqual([]);
    const foreign = await request(server()).post('/registerTenant').send({
      email: 'foreign@example.test',
      password,
      role: 'master',
      cnpj: '98765432000199',
    });
    const foreignToken = await login(
      'foreign@example.test',
      'master',
      foreign.body.masterId
    );
    for (const [path, id] of [
      ['evaluations', e.id],
      ['attendance-occurrences', initial.id],
    ]) {
      expect((await get(path + '/' + id, foreignToken)).status).toBe(404);
      expect((await get(path, foreignToken)).body.data).toEqual([]);
    }
    await a.database.write(async () => {
      const foreignPerson = randomUUID();
      a.database
        .collection('people', () => new Map())
        .set(foreignPerson, {
          id: foreignPerson,
          email: 'foreign-person@example.test',
          name: { fullName: 'Nome externo' },
        });
      for (const [role, id] of [
        ['teacher', teacherId],
        ['student', studentId],
      ])
        a.database
          .collection(role + 'Profiles', () => new Map())
          .set(foreign.body.masterId, new Map([[id, { userId: foreignPerson }]]));
    });
    expect((await get('evaluations/' + e.id)).body.data.teacher).toEqual(
      expected(teacherId)
    );
    expect(
      (await get('attendance-occurrences/' + initial.id, studentToken)).body
    ).toEqual(own.body);
  });

  it('D-028/030 REGRESSION: canonical evaluations accept max 20 and grade 0/20, refuse duplicate and invalid numeric payloads without mutation', async () => {
    const lesson = await post('lessons', payload());
    const base = { lessonId: lesson.body.data.id, teacherId, type: 'P', maxScore: 20 };
    const invalid = await post('evaluations', { ...base, teacherId: otherTeacherId });
    expect(invalid.status).toBe(422);
    const evaluation = await post('evaluations', base);
    expect(evaluation.status).toBe(201);
    const id = evaluation.body.data.id;
    const grade = await post('grades', { evaluationId: id, studentId, score: 0 });
    expect(grade.status).toBe(201);
    expect(
      (await post('grades', { evaluationId: id, studentId, score: 20 })).status
    ).toBe(409);
    for (const score of [-1, 21, '5', null, true])
      expect(
        (await post('grades', { evaluationId: id, studentId, score })).status
      ).toBeGreaterThanOrEqual(400);
    const corrected = await request(server())
      .patch('/api/v1/grades/' + grade.body.data.id)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"1"')
      .send({ score: 20, reason: 'Correção' });
    expect(corrected.status).toBe(200);
    expect(corrected.body.data).toMatchObject({ id: grade.body.data.id, score: 20 });
    expect((await get('grades/' + grade.body.data.id, studentToken)).status).toBe(200);
    expect(
      (
        await post(
          'grades',
          { evaluationId: id, studentId, score: 1 },
          randomUUID(),
          studentToken
        )
      ).status
    ).toBe(403);
    expect((await get('evaluations/' + id, otherTeacherToken)).status).toBe(404);
  });
  it('D-039/040 REGRESSION: future civil date, concurrent equivalent replay, divergence and final temporal patch preserve identity', async () => {
    const lesson = await post('lessons', payload());
    const b = {
      lessonId: lesson.body.data.id,
      occurredOn: '2026-10-19',
      weekday: 'monday',
      startTime: '08:00',
      presentStudentIds: [studentId],
    };
    const [one, two] = await Promise.all([
      post('attendance-occurrences', b),
      post('attendance-occurrences', b),
    ]);
    expect(one.status).toBe(201);
    expect(two.status).toBe(201);
    expect(one.body.data.id).toBe(two.body.data.id);
    expect(
      (await post('attendance-occurrences', { ...b, presentStudentIds: [] })).status
    ).toBe(409);
    for (const bad of [
      { occurredOn: '2026-02-30' },
      { weekday: 'tuesday' },
      { startTime: '09:00' },
    ])
      expect((await post('attendance-occurrences', { ...b, ...bad })).status).toBe(422);
    const corrected = await request(server())
      .patch('/api/v1/attendance-occurrences/' + one.body.data.id)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"1"')
      .send({ startTime: '10:00' });
    expect(corrected.status).toBe(200);
    expect(corrected.body.data).toMatchObject({
      id: one.body.data.id,
      presentStudentIds: [studentId],
      startTime: '10:00',
    });
    expect((await get('attendance-occurrences')).body.data).toHaveLength(1);
  });
  const edit = (path: string, body: object, version = 1, access = token) =>
    request(server())
      .patch('/api/v1/' + path)
      .set('Authorization', 'Bearer ' + access)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"' + version + '"')
      .send(body);
  const entry = (
    id: string,
    student: string,
    version: number,
    remove = false,
    access = token
  ) =>
    request(server())
      [remove ? 'delete' : 'put'](
        '/api/v1/attendance-occurrences/' + id + '/entries/' + student
      )
      .set('Authorization', 'Bearer ' + access)
      .set('If-Match', '"' + version + '"');
  it('AC-FR-009-01/02/03 D-030: final lesson/teacher pair, transfer, old/new authority and stale version preserve grades/identities', async () => {
    const l = (await post('lessons', payload())).body.data;
    const e = await post('evaluations', {
      lessonId: l.id,
      teacherId,
      type: 'Prova',
      maxScore: 5,
    });
    const id = e.body.data.id;
    const grade = (await post('grades', { evaluationId: id, studentId, score: 5 })).body
      .data;
    const other = (await post('lessons', { ...payload(), teacherId: otherTeacherId }))
      .body.data;
    expect((await edit('evaluations/' + id, { lessonId: other.id })).status).toBe(422);
    expect((await edit('evaluations/' + id, { teacherId: randomUUID() })).status).toBe(
      404
    );
    expect((await get('evaluations/' + id)).body.data).toMatchObject({
      lessonId: l.id,
      teacherId,
      maxScore: 5,
    });
    expect(
      (await edit('evaluations/' + id, { lessonId: other.id, teacherId: otherTeacherId }))
        .status
    ).toBe(200);
    const transferred = await edit('lessons/' + other.id, { teacherId });
    expect(transferred.status).toBe(200);
    expect((await get('evaluations/' + id)).body.data).toMatchObject({
      id,
      teacherId,
      version: 3,
    });
    expect((await get('grades/' + grade.id)).body.data).toMatchObject({
      id: grade.id,
      score: 5,
      evaluationId: id,
    });
    expect((await edit('evaluations/' + id, { maxScore: 10 }, 2)).status).toBe(409);
    expect((await edit('evaluations/' + id, { maxScore: 4 }, 3)).status).toBe(422);
    expect((await get('evaluations/' + id, otherTeacherToken)).status).toBe(404);
    const teacher = await login('teacher@example.test', 'teacher');
    expect((await get('evaluations/' + id, teacher)).status).toBe(200);
    expect(
      (await edit('evaluations/' + id, { type: 'Quiz' }, 3, studentToken)).status
    ).toBe(403);
  });
  it('AC-FR-010-01/03/04: enrollment, own grade privacy, cross tenant references and delete/recreate active uniqueness', async () => {
    const outsider = await registration('outsider@example.test', 'student');
    const outsiderToken = await login('outsider@example.test', 'student');
    const l = (await post('lessons', payload())).body.data;
    const e = (
      await post('evaluations', { lessonId: l.id, teacherId, type: 'Prova', maxScore: 5 })
    ).body.data;
    expect(
      (await post('grades', { evaluationId: e.id, studentId: outsider, score: 1 })).status
    ).toBe(404);
    const g = (await post('grades', { evaluationId: e.id, studentId, score: 5 })).body
      .data;
    expect((await get('grades/' + g.id, outsiderToken)).status).toBe(404);
    expect((await get('grades', outsiderToken)).body.data).toEqual([]);
    expect((await edit('grades/' + g.id, { studentId: outsider, score: 4 })).status).toBe(
      400
    );
    const b = await request(server()).post('/registerTenant').send({
      email: 'b@example.test',
      password,
      role: 'master',
      cnpj: '98765432000199',
    });
    const bt = await login('b@example.test', 'master', b.body.masterId);
    expect((await get('grades/' + g.id, bt)).status).toBe(404);
    expect(
      (
        await post(
          'grades',
          { evaluationId: e.id, studentId, score: 1 },
          randomUUID(),
          bt
        )
      ).status
    ).toBe(404);
    expect(
      (
        await request(server())
          .delete('/api/v1/grades/' + g.id)
          .set('Authorization', 'Bearer ' + token)
          .set('If-Match', '"1"')
      ).status
    ).toBe(204);
    expect(
      (await post('grades', { evaluationId: e.id, studentId, score: 0 })).status
    ).toBe(201);
  });
  it('D-040: set equivalence, omitted empty, same-key mismatch, collision/stale correction and historical entries', async () => {
    const second = await registration('second@example.test', 'student');
    const l = (await post('lessons', { ...payload(), studentIds: [studentId, second] }))
      .body.data;
    const b = {
      lessonId: l.id,
      occurredOn: '2026-10-19',
      weekday: 'monday',
      startTime: '08:00',
      presentStudentIds: [studentId, second],
    };
    const key = randomUUID();
    const one = await post('attendance-occurrences', b, key);
    expect(
      (
        await post('attendance-occurrences', {
          ...b,
          presentStudentIds: [second, studentId],
        })
      ).body.data.id
    ).toBe(one.body.data.id);
    expect(
      (
        await post(
          'attendance-occurrences',
          { ...b, presentStudentIds: [second, studentId] },
          key
        )
      ).status
    ).toBe(409);
    expect(
      (
        await post('attendance-occurrences', {
          ...b,
          presentStudentIds: [studentId, studentId],
        })
      ).status
    ).toBe(400);
    const empty = await post('attendance-occurrences', {
      ...b,
      startTime: '10:00',
      presentStudentIds: undefined,
    });
    expect(empty.status).toBe(201);
    expect(
      (
        await post('attendance-occurrences', {
          ...b,
          startTime: '10:00',
          presentStudentIds: [],
        })
      ).body.data.id
    ).toBe(empty.body.data.id);
    expect(
      (await edit('attendance-occurrences/' + one.body.data.id, { startTime: '10:00' }))
        .status
    ).toBe(409);
    expect(
      (
        await edit('attendance-occurrences/' + one.body.data.id, {
          occurredOn: '2026-10-20',
        })
      ).status
    ).toBe(422);
    expect(
      (
        await edit('attendance-occurrences/' + one.body.data.id, {
          occurredOn: '2026-10-20',
          weekday: 'tuesday',
        })
      ).status
    ).toBe(200);
    expect((await entry(one.body.data.id, studentId, 1, true)).status).toBe(409);
    const meeting = l.meetings.find((m: { weekday: string }) => m.weekday === 'tuesday');
    expect(
      (
        await request(server())
          .delete('/api/v1/lessons/' + l.id + '/meetings/' + meeting.id)
          .set('Authorization', 'Bearer ' + token)
          .set('If-Match', '"1"')
      ).status
    ).toBe(204);
    expect((await entry(one.body.data.id, studentId, 2, true)).status).toBe(204);
    expect((await entry(one.body.data.id, studentId, 3, true)).status).toBe(204);
    expect((await entry(one.body.data.id, studentId, 3)).status).toBe(204);
    const current = (await get('attendance-occurrences/' + one.body.data.id)).body;
    expect(current.data).toMatchObject({
      id: one.body.data.id,
      occurredOn: '2026-10-20',
      weekday: 'tuesday',
      presentStudentIds: [second, studentId],
    });
    expect(current.meta.version).toBe(4);
    const own = (await get('attendance-occurrences/' + one.body.data.id, studentToken))
      .body.data;
    expect(own.presentStudentIds).toEqual([studentId]);
    expect(
      (await entry(one.body.data.id, studentId, 4, false, studentToken)).status
    ).toBe(403);
  });
  it('D-039: same hour on distinct weekdays and two meetings same day; authority and failure rollback', async () => {
    const l = (await post('lessons', payload())).body.data;
    const b = {
      lessonId: l.id,
      occurredOn: '2026-10-19',
      weekday: 'monday',
      startTime: '08:00',
    };
    expect((await post('attendance-occurrences', b)).status).toBe(201);
    expect(
      (await post('attendance-occurrences', { ...b, startTime: '10:00' })).status
    ).toBe(201);
    expect(
      (
        await post('attendance-occurrences', {
          ...b,
          occurredOn: '2026-10-20',
          weekday: 'tuesday',
        })
      ).status
    ).toBe(201);
    expect(
      (await post('attendance-occurrences', b, randomUUID(), otherTeacherToken)).status
    ).toBe(404);
    const outsider = await registration('outsider@example.test', 'student');
    expect(
      (
        await post('attendance-occurrences', {
          ...b,
          occurredOn: '2026-10-26',
          presentStudentIds: [outsider],
        })
      ).status
    ).toBe(404);
    const before = (await get('attendance-occurrences')).body;
    const original = a.database.write.bind(a.database);
    const spy = jest.spyOn(a.database, 'write').mockImplementationOnce(work =>
      original(async () => {
        await work();
        throw new Error('synthetic rollback');
      })
    );
    expect(
      (await post('attendance-occurrences', { ...b, occurredOn: '2026-10-26' })).status
    ).toBe(500);
    spy.mockRestore();
    expect((await get('attendance-occurrences')).body).toEqual(before);
  });
  it('NFR-001/002 D-024: missing auth, malformed JSON, idempotency and cursor scope with > first page', async () => {
    expect((await request(server()).get('/api/v1/evaluations')).status).toBe(401);
    for (const path of ['evaluations', 'grades', 'attendance-occurrences']) {
      const malformed = await request(server())
        .post('/api/v1/' + path)
        .set('Authorization', 'Bearer ' + token)
        .set('Content-Type', 'application/json')
        .send('{');
      expect(malformed.status).toBe(400);
      expect(malformed.body.error.requestId).toBeDefined();
    }
    const l = (await post('lessons', payload())).body.data;
    const b = { lessonId: l.id, teacherId, type: 'P', maxScore: 5 };
    const key = randomUUID();
    const first = await post('evaluations', b, key);
    expect((await post('evaluations', b, key)).body).toEqual(first.body);
    expect((await post('evaluations', { ...b, maxScore: 20 }, key)).status).toBe(409);
    for (let i = 0; i < 11; i++) expect((await post('evaluations', b)).status).toBe(201);
    const page = await get('evaluations?page[size]=10');
    expect(page.body.data).toHaveLength(10);
    const after = await get(
      'evaluations?page[size]=10&page[after]=' + encodeURIComponent(page.body.page.next)
    );
    expect(after.body.data).toHaveLength(2);
    for (const row of [...page.body.data, ...after.body.data])
      expect(row.teacher).toEqual({ id: teacherId, displayName: 'Ana Martins' });
    expect(
      new Set([...page.body.data, ...after.body.data].map((e: { id: string }) => e.id))
        .size
    ).toBe(12);
    expect(
      (
        await get(
          'evaluations?lessonId=' +
            randomUUID() +
            '&page[after]=' +
            encodeURIComponent(page.body.page.next)
        )
      ).status
    ).toBe(400);
  });
});
