import { provisionLegacyRole } from '../support/onboarding';
import request from 'supertest';
import { randomUUID } from 'crypto';
import type { createApplication as Factory } from '@/main/app';
import type { AcademicViewRow } from '@/modules/academic-view/application/academic-view.service';
process.env.JWT_SECRET = 'academic-view-test-secret';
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
const period = { dateFrom: '2026-10-01', dateTo: '2026-10-31' };

describe('FEAT-008 B1 academic view through the real app.ts composition', () => {
  let a: ReturnType<typeof createApplication>,
    token: string,
    org: string,
    teacherId: string,
    otherTeacherId: string,
    studentId: string,
    otherStudentId: string,
    subjectId: string,
    teacherToken: string,
    otherTeacherToken: string,
    studentToken: string;
  const server = () => a.http.getNativeServer();
  const post = (path: string, body: object, access = token) =>
    request(server())
      .post('/api/v1/' + path)
      .set('Authorization', 'Bearer ' + access)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const get = (query: Record<string, unknown> = {}, access = token) =>
    request(server())
      .get('/api/v1/academic-view')
      .set('Authorization', 'Bearer ' + access)
      .query({ ...period, ...query });
  const login = async (email: string, role: string, organizationId = org) => {
    const r = await request(server())
      .post('/api/v1/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({ email, password, role, organizationId });
    expect(r.status).toBe(201);
    return r.body.accessToken as string;
  };
  const register = async (email: string, role: string) => {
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
            : role === 'worker'
              ? { salary: { amount: 5000 } }
              : role === 'administrator'
                ? { graduation: 'Matemática', salary: { amount: 5000 } }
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
  const lesson = async (extra: object = {}) => {
    const r = await post('lessons', {
      name: 'Matemática',
      durationMinutes: 60,
      teacherId,
      subjectId,
      semester: 1,
      studentIds: [studentId],
      meetings: [{ weekday: 'monday', startTime: '08:00' }],
      ...extra,
    });
    expect(r.status).toBe(201);
    return r.body.data.id as string;
  };
  const evaluation = async (lessonId: string, extra: object = {}) => {
    const r = await post('evaluations', {
      lessonId,
      teacherId,
      type: 'Prova',
      maxScore: 10,
      ...extra,
    });
    expect(r.status).toBe(201);
    return r.body.data.id as string;
  };
  const patchLesson = (id: string, body: object) =>
    request(server())
      .patch('/api/v1/lessons/' + id)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"1"')
      .send(body);
  const rows = (r: request.Response) => r.body.data as AcademicViewRow[];
  // Inspect all persisted records and versions; an absent empty collection equals an empty map.
  const snapshot = () =>
    JSON.stringify(
      [...(Reflect.get(a.database, 'state') as Map<string, unknown>)]
        .filter(
          ([, value]) =>
            !(
              Object.prototype.toString.call(value) === '[object Map]' &&
              (value as Map<unknown, unknown>).size === 0
            )
        )
        .sort(([x], [y]) => String(x).localeCompare(String(y))),
      (_, value: unknown) =>
        Object.prototype.toString.call(value) === '[object Map]'
          ? [...(value as Map<unknown, unknown>)]
          : Object.prototype.toString.call(value) === '[object Set]'
            ? [...(value as Set<unknown>)]
            : value
    );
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
    teacherId = await register('teacher@example.test', 'teacher');
    otherTeacherId = await register('otherteacher@example.test', 'teacher');
    studentId = await register('student@example.test', 'student');
    otherStudentId = await register('otherstudent@example.test', 'student');
    teacherToken = await login('teacher@example.test', 'teacher');
    otherTeacherToken = await login('otherteacher@example.test', 'teacher');
    studentToken = await login('student@example.test', 'student');
    const s = await post('subjects', { name: 'Matemática', description: 'Álgebra' });
    expect(s.status).toBe(201);
    subjectId = s.body.data.id;
  });

  it('AC-FR-012-03 D-041/D-042: canonical row, current grade zero versus missing, inclusive attendance and no read mutation', async () => {
    const id = await lesson({ studentIds: [studentId, otherStudentId] });
    const e1 = await evaluation(id),
      e2 = await evaluation(id);
    expect((await post('grades', { evaluationId: e1, studentId, score: 0 })).status).toBe(
      201
    );
    for (const occurredOn of ['2026-09-28', '2026-10-05', '2026-10-12', '2026-11-02'])
      for (const attendee of [studentId, otherStudentId])
        expect(
          (
            await post('attendance-occurrences', {
              lessonId: id,
              occurredOn,
              weekday: 'monday',
              startTime: '08:00',
              studentId: attendee,
              present: occurredOn !== '2026-10-12',
            })
          ).status
        ).toBe(201);
    const before = snapshot();
    const result = await get(
      { dateFrom: '2026-10-05', dateTo: '2026-10-12' },
      studentToken
    );
    expect(result.status).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body.period).toEqual({
      dateFrom: '2026-10-05',
      dateTo: '2026-10-12',
      scope: 'attendance-only',
    });
    expect(rows(result)).toHaveLength(2);
    expect(rows(result).map(r => r.student?.id)).toEqual([studentId, studentId]);
    expect(rows(result).find(r => r.evaluation?.id === e1)?.grade?.score).toBe(0);
    expect(rows(result).find(r => r.evaluation?.id === e2)?.grade).toBeNull();
    for (const row of rows(result))
      expect(row.attendance).toEqual({ occurrenceCount: 2, presentCount: 1 });
    const day = { dateFrom: '2026-10-05', dateTo: '2026-10-05', 'page[size]': 1 };
    const single = await get(day, studentToken);
    expect(single.status).toBe(200);
    expect(rows(single)).toHaveLength(1);
    expect(single.body.page.next).toBeTruthy();
    const singleRest = await get(
      { ...day, 'page[after]': single.body.page.next },
      studentToken
    );
    expect(singleRest.status).toBe(200);
    expect(singleRest.body.page.next).toBeNull();
    const singleRows = [...rows(single), ...rows(singleRest)];
    expect(singleRows).toEqual(
      rows(result).map(row => ({
        ...row,
        attendance: { occurrenceCount: 1, presentCount: 1 },
      }))
    );
    const noOccurrence = await get(
      { dateFrom: '2000-01-01', dateTo: '2000-01-01' },
      studentToken
    );
    expect(rows(noOccurrence)).toHaveLength(2);
    expect(rows(noOccurrence).find(r => r.evaluation?.id === e1)?.grade?.score).toBe(0);
    expect(rows(noOccurrence)[0].attendance).toEqual({
      occurrenceCount: 0,
      presentCount: 0,
    });
    expect(JSON.stringify(result.body)).not.toMatch(
      /email|password|salary|paymentYear|userId|studentIds|studentsList|presentStudentIds/
    );
    expect(JSON.stringify(result.body)).not.toContain(otherStudentId);
    expect(Object.keys(rows(result)[0]).sort()).toEqual([
      'attendance',
      'evaluation',
      'grade',
      'lesson',
      'rowId',
      'student',
    ]);
    expect(snapshot()).toBe(before);
  });

  it('D-047 REGRESSION: individual tuples, explicit absence and unrecorded student preserve the lesson aggregate without exposing classmates', async () => {
    const id = await lesson({
      studentIds: [studentId, otherStudentId],
      meetings: [
        { weekday: 'monday', startTime: '08:00' },
        { weekday: 'monday', startTime: '10:00' },
      ],
    });
    await evaluation(id);
    await evaluation(id);
    const mark = async (
      attendee: string,
      occurredOn: string,
      startTime: string,
      present: boolean
    ) => {
      const result = await post('attendance-occurrences', {
        lessonId: id,
        studentId: attendee,
        occurredOn,
        weekday: 'monday',
        startTime,
        present,
      });
      expect(result.status).toBe(201);
      return result.body.data as { id: string; version: number };
    };
    await mark(otherStudentId, '2026-10-05', '08:00', true);
    const unrecorded = await get({ studentId }, studentToken);
    expect(rows(unrecorded)).toHaveLength(2);
    expect(
      rows(unrecorded).every(
        row => row.attendance.occurrenceCount === 1 && row.attendance.presentCount === 0
      )
    ).toBe(true);
    expect(JSON.stringify(unrecorded.body)).not.toContain(otherStudentId);
    const absence = await mark(studentId, '2026-10-12', '08:00', false);
    await mark(otherStudentId, '2026-10-12', '08:00', true);
    await mark(studentId, '2026-10-12', '10:00', true);
    const before = snapshot();
    for (const access of [token, teacherToken, studentToken]) {
      const result = await get({ studentId }, access);
      expect(result.status).toBe(200);
      expect(rows(result)).toHaveLength(2);
      for (const row of rows(result))
        expect(row.attendance).toEqual({ occurrenceCount: 3, presentCount: 1 });
    }
    expect(snapshot()).toBe(before);
    const first = await get({ studentId, 'page[size]': 1 }, studentToken);
    let version = absence.version;
    for (const present of [true, false]) {
      const changed = await request(server())
        .patch('/api/v1/attendance-occurrences/' + absence.id)
        .set('Authorization', 'Bearer ' + token)
        .set('Content-Type', 'application/merge-patch+json')
        .set('If-Match', '"' + version + '"')
        .send({ present });
      expect(changed.status).toBe(200);
      version = changed.body.data.version;
    }
    expect(
      (
        await get(
          { studentId, 'page[size]': 1, 'page[after]': first.body.page.next },
          studentToken
        )
      ).status
    ).toBe(409);
    expect(rows(await get({ studentId }, studentToken))[0].attendance).toEqual({
      occurrenceCount: 3,
      presentCount: 1,
    });
    for (const attendee of [studentId, otherStudentId]) {
      const current = await request(server())
        .get('/api/v1/lessons/' + id)
        .set('Authorization', 'Bearer ' + token);
      expect(current.status).toBe(200);
      const removed = await request(server())
        .delete('/api/v1/lessons/' + id + '/students/' + attendee)
        .set('Authorization', 'Bearer ' + token)
        .set('If-Match', '"' + current.body.data.version + '"');
      expect(removed.status).toBe(204);
    }
    const withoutStudents = await get();
    expect(rows(withoutStudents)).toHaveLength(2);
    for (const row of rows(withoutStudents)) {
      expect(row.student).toBeNull();
      expect(row.attendance).toEqual({ occurrenceCount: 3, presentCount: 0 });
    }
    expect(rows(await get({}, studentToken))).toEqual([]);
  });

  it('AC-FR-012-01/03: keeps lessons without students/evaluations/occurrences, no invented grade or presence', async () => {
    const noStudents = await lesson({ studentIds: [] }),
      noEvaluation = await lesson();
    await evaluation(noStudents);
    await evaluation(noStudents);
    const emptyLesson = await lesson({ studentIds: [] });
    const r = await get();
    expect(r.status).toBe(200);
    const emptyRows = rows(r).filter(row => row.lesson.id === noStudents);
    expect(emptyRows).toHaveLength(2);
    expect(emptyRows.every(row => row.attendance.occurrenceCount === 0)).toBe(true);
    expect(
      emptyRows.every(
        row =>
          row.student === null && row.grade === null && row.attendance.presentCount === 0
      )
    ).toBe(true);
    expect(rows(r).find(row => row.lesson.id === emptyLesson)?.evaluation).toBeNull();
    expect(rows(r).find(row => row.lesson.id === noEvaluation)?.grade).toBeNull();
    expect(rows(r).find(row => row.lesson.id === noEvaluation)?.evaluation).toBeNull();
    const student = await get({}, studentToken);
    expect(rows(student)).toHaveLength(1);
    expect(rows(student)[0].lesson.id).toBe(noEvaluation);
    expect(new Set(rows(r).map(row => row.rowId)).size).toBe(4);
  });

  it('AC-FR-012-01/02/03/04 BR-001/004/005/006: own identity and current teacher scope precede student filtering', async () => {
    const own = await lesson({ studentIds: [studentId, otherStudentId] });
    const other = await lesson({ teacherId: otherTeacherId });
    expect(rows(await get({}, teacherToken)).map(r => r.lesson.id)).toEqual([own, own]);
    expect(rows(await get({ studentId }, teacherToken)).map(r => r.lesson.id)).toEqual([
      own,
    ]);
    expect(
      rows(await get({ studentId }, otherTeacherToken)).map(r => r.lesson.id)
    ).toEqual([other]);
    expect(
      rows(await get({}, studentToken))
        .map(r => r.lesson.id)
        .sort()
    ).toEqual([own, other].sort());
    expect((await get({ studentId: otherStudentId }, studentToken)).status).toBe(404);
    expect((await get({ studentId: otherStudentId }, otherTeacherToken)).status).toBe(
      404
    );
    expect((await get({ studentId: randomUUID() })).status).toBe(404);
    expect((await get({ studentId: randomUUID() }, teacherToken)).status).toBe(404);
    expect(rows(await get({ studentId }, studentToken))).toHaveLength(2);
    await register('worker@example.test', 'worker');
    const worker = await login('worker@example.test', 'worker');
    const before = snapshot();
    expect((await get({}, worker)).status).toBe(403);
    expect(snapshot()).toBe(before);
    await register('administrator@example.test', 'administrator');
    const administrator = await login('administrator@example.test', 'administrator');
    expect(rows(await get({}, administrator))).toHaveLength(3);
  });

  it('AC-FR-012-01/04: two tenants, foreign student and external cursor never expose original context', async () => {
    await lesson();
    await lesson();
    const cursor = (await get({ 'page[size]': 1 })).body.page.next as string;
    const registered = await request(server()).post('/registerTenant').send({
      email: 'external@example.test',
      password,
      role: 'master',
      cnpj: '12345678000122',
    });
    const external = await login(
      'external@example.test',
      'master',
      registered.body.masterId
    );
    const r = await get({}, external);
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual([]);
    expect(r.body.page.next).toBeNull();
    expect((await get({ studentId }, external)).status).toBe(404);
    const refused = await get({ 'page[size]': 1, 'page[after]': cursor }, external);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).not.toContain(org);
  });

  it('AC-FR-012-02: complete 30 authorized combinations beyond ten records, filtered before pagination without duplication', async () => {
    for (let i = 0; i < 15; i++) {
      const id = await lesson();
      for (let j = 0; j < 2; j++) {
        const evaluationId = await evaluation(id);
        expect(
          (await post('grades', { evaluationId, studentId, score: i % 11 })).status
        ).toBe(201);
      }
      expect(
        (
          await post('attendance-occurrences', {
            lessonId: id,
            occurredOn: '2026-10-05',
            weekday: 'monday',
            startTime: '08:00',
            studentId,
            present: true,
          })
        ).status
      ).toBe(201);
    }
    for (let i = 0; i < 3; i++)
      await lesson({ teacherId: otherTeacherId, studentIds: [otherStudentId] });
    const first = await get({}, teacherToken);
    expect(first.status).toBe(200);
    expect(rows(first)).toHaveLength(25);
    expect(first.body.page.next).toEqual(expect.any(String));
    const second = await get({ 'page[after]': first.body.page.next }, teacherToken);
    expect(second.status).toBe(200);
    expect(rows(second)).toHaveLength(5);
    expect(second.body.page.next).toBeNull();
    const all = [...rows(first), ...rows(second)];
    expect(new Set(all.map(r => r.rowId)).size).toBe(30);
    expect(all.every(r => r.student?.id === studentId)).toBe(true);
    expect(
      all.every(
        r =>
          r.grade !== null &&
          r.attendance.occurrenceCount === 1 &&
          r.attendance.presentCount === 1
      )
    ).toBe(true);
    expect(
      rows(await get({ 'page[size]': 100 }, studentToken)).map(r => r.rowId)
    ).toEqual(all.map(r => r.rowId));
    expect(
      rows(await get({ 'page[size]': 100 }, teacherToken)).map(r => r.rowId)
    ).toEqual(all.map(r => r.rowId));
  });

  it('AC-FR-012-02/03/04: signed cursor bound to user, role, date, student and size; reject all textual adulteration', async () => {
    await lesson();
    await lesson();
    const first = await get({ 'page[size]': 1 }, teacherToken),
      cursor = first.body.page.next as string;
    for (const query of [
      { 'page[size]': 2 },
      { dateFrom: '2026-10-02' },
      { dateTo: '2026-10-30' },
      { studentId },
    ])
      expect(
        (await get({ 'page[size]': 1, 'page[after]': cursor, ...query }, teacherToken))
          .status
      ).toBe(400);
    for (const access of [token, studentToken, otherTeacherToken])
      expect((await get({ 'page[size]': 1, 'page[after]': cursor }, access)).status).toBe(
        400
      );
    const [payload, signature] = cursor.split('.');
    expect(Buffer.from(payload, 'base64url').toString()).not.toMatch(
      /email|example.test|teacher|master/
    );
    expect(Buffer.from(payload, 'base64url').toString()).not.toContain(org);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const alternative =
      signature.slice(0, -1) + alphabet[alphabet.indexOf(signature.at(-1)!) ^ 1];
    for (const altered of [
      'forged',
      cursor + '=',
      cursor + '!',
      cursor + '.',
      `${payload}=.${signature}`,
      `${payload}.${alternative}`,
      `${payload}.`,
      `${payload}.${signature}.extra`,
    ])
      expect(
        (await get({ 'page[size]': 1, 'page[after]': altered }, teacherToken)).status
      ).toBe(400);
    const next = await get({ 'page[size]': 1, 'page[after]': cursor }, teacherToken);
    expect(next.status).toBe(200);
    expect(next.body.page.next).toBeNull();
    expect(rows(next)[0].rowId).not.toBe(rows(first)[0].rowId);
  });

  it('AC-FR-012-02/04: relevant base changes and teacher transfer force restart, current authority reapplied', async () => {
    const one = await lesson(),
      two = await lesson();
    const first = await get({ 'page[size]': 1 }, teacherToken);
    expect((await patchLesson(one, { teacherId: otherTeacherId })).status).toBe(200);
    const next = await get(
      { 'page[size]': 1, 'page[after]': first.body.page.next },
      teacherToken
    );
    expect(next.status).toBe(409);
    expect(next.body.data).toBeUndefined();
    expect(rows(await get({}, teacherToken)).map(r => r.lesson.id)).toEqual([two]);
    expect(rows(await get({}, otherTeacherToken)).map(r => r.lesson.id)).toEqual([one]);
    await lesson();
    const beforeGrade = await get({ 'page[size]': 1 }, teacherToken);
    const e = await evaluation(two);
    expect(
      (
        await get(
          { 'page[size]': 1, 'page[after]': beforeGrade.body.page.next },
          teacherToken
        )
      ).status
    ).toBe(409);
    const beforeAttendance = await get({ 'page[size]': 1 }, teacherToken);
    expect((await post('grades', { evaluationId: e, studentId, score: 3 })).status).toBe(
      201
    );
    expect(
      (
        await get(
          { 'page[size]': 1, 'page[after]': beforeAttendance.body.page.next },
          teacherToken
        )
      ).status
    ).toBe(409);
    const beforeOccurrence = await get({ 'page[size]': 1 }, teacherToken);
    expect(
      (
        await post('attendance-occurrences', {
          lessonId: two,
          occurredOn: '2026-10-05',
          weekday: 'monday',
          startTime: '08:00',
          studentId,
          present: true,
        })
      ).status
    ).toBe(201);
    expect(
      (
        await get(
          { 'page[size]': 1, 'page[after]': beforeOccurrence.body.page.next },
          teacherToken
        )
      ).status
    ).toBe(409);
  });

  it('AC-FR-012-02/03/04: inactive/pending participation never grants projected access and revoked sessions fail', async () => {
    const id = await lesson({ studentIds: [studentId, otherStudentId] });
    const memberships = await request(server())
      .get('/api/v1/memberships')
      .set('Authorization', 'Bearer ' + token);
    const member = (
      memberships.body.data as { id: string; email: string; version: number }[]
    ).find(m => m.email === 'student@example.test')!;
    expect(
      (
        await request(server())
          .patch('/api/v1/memberships/' + member.id)
          .set('Authorization', 'Bearer ' + token)
          .set('Content-Type', 'application/merge-patch+json')
          .set('If-Match', '"' + member.version + '"')
          .send({ state: 'inactive', reason: 'Revisão institucional' })
      ).status
    ).toBe(200);
    expect((await get({}, studentToken)).status).toBe(401);
    expect((await get({ studentId })).status).toBe(404);
    const r = await get({}, teacherToken);
    expect(rows(r).map(row => row.student?.id)).toEqual([otherStudentId]);
    expect(rows(r)[0].lesson.id).toBe(id);
  });

  it('AC-FR-012-02/03/04: active profile with pending membership grants neither projection nor session access', async () => {
    await lesson({ studentIds: [studentId, otherStudentId] });
    await a.database.write(async () => {
      const tenant = (await a.tenantRepository.find(org))!;
      const membership = tenant.tenantUserRolesMap
        .get('student@example.test')!
        .find(m => m.role === 'student')!;
      membership.deactivate();
      membership.reactivate(true);
      expect(membership.isPending).toBe(true);
      await a.tenantRepository.update(org, tenant);
    });
    expect((await get({}, studentToken)).status).toBe(401);
    expect((await get({ studentId }, teacherToken)).status).toBe(404);
    expect(rows(await get({}, teacherToken)).map(row => row.student?.id)).toEqual([
      otherStudentId,
    ]);
  });

  it('AC-FR-012-01 NFR-003: response joins a single published root while academic writes wait for publication', async () => {
    const id = await lesson(),
      evaluationId = await evaluation(id);
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const original = a.evaluationRepository.findAll.bind(a.evaluationRepository);
    const spy = jest
      .spyOn(a.evaluationRepository, 'findAll')
      .mockImplementationOnce(async (...args) => {
        entered();
        await gate;
        return original(...args);
      });
    const reading = get().then(r => r);
    await started;
    const writing = a.database.write(async () => {
      const lesson = (await a.lessonRepository.find(org, id))!;
      lesson.name = 'Nome atualizado';
      await a.lessonRepository.update(org, id, lesson);
      const evaluation = (await a.evaluationRepository.find(org, evaluationId))!;
      evaluation.type = 'Avaliação atualizada';
      await a.evaluationRepository.update(org, evaluation);
    });
    release();
    const old = await reading;
    await writing;
    spy.mockRestore();
    expect(old.status).toBe(200);
    expect(rows(old)[0].lesson.name).toBe('Matemática');
    expect(rows(old)[0].evaluation?.type).toBe('Prova');
    const next = await get();
    expect(rows(next)[0].lesson.name).toBe('Nome atualizado');
    expect(rows(next)[0].evaluation?.type).toBe('Avaliação atualizada');
    expect(rows(next)[0].rowId).toBe(rows(old)[0].rowId);
  });

  it('AC-FR-012-01/04 EDGE CASES: validates mandatory civil dates, order, UUID, size and unknown/repeated fields without mutation', async () => {
    const before = snapshot();
    const malformed = [
      { dateFrom: undefined },
      { dateTo: undefined },
      { dateFrom: '2026-02-30' },
      { dateTo: '2026-13-01' },
      { dateFrom: '2026-1-01' },
      { dateFrom: ['2026-10-01', '2026-10-02'] },
      { studentId: 'invalid' },
      { 'page[size]': '0' },
      { 'page[size]': '101' },
      { 'page[size]': '1.5' },
      { period: 'current' },
      { tenantId: org },
    ];
    for (const query of malformed) {
      const r = await get(query);
      expect(r.status).toBe(400);
      expect(r.body.error.requestId).toEqual(expect.any(String));
    }
    expect((await get({ dateFrom: '2026-10-31', dateTo: '2026-10-01' })).status).toBe(
      422
    );
    expect((await get({}, 'invalid')).status).toBe(401);
    expect(
      (await request(server()).get('/api/v1/academic-view').query(period)).status
    ).toBe(401);
    const empty = await get();
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual([]);
    expect(empty.body.page.next).toBeNull();
    expect(snapshot()).toBe(before);
  });

  it('AC-FR-012-01/04 REGRESSION: gateway failure is safe 500 distinct from empty and preserves records', async () => {
    await lesson();
    const before = snapshot();
    const spy = jest
      .spyOn(a.lessonRepository, 'findAll')
      .mockRejectedValueOnce(new Error('private-secret-storage-error'));
    const r = await get();
    expect(r.status).toBe(500);
    expect(r.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(r.body)).not.toContain('private-secret');
    expect(r.body.data).toBeUndefined();
    spy.mockRestore();
    expect(snapshot()).toBe(before);
    expect((await get()).status).toBe(200);
  });
});
