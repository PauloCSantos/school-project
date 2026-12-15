import { randomUUID } from 'crypto';
import { academicRoutineFixture } from './academic-routine.fixture';

process.env.JWT_SECRET = 'academic-attendance-test-secret';
process.env.ENVIRONMENT = 'development';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const occurrences = '/api/v1/academic/occurrences';
const marks = '/api/v1/attendance-occurrences';
const journeys = '/api/v1/academic/journeys';
type Fixture = Awaited<ReturnType<typeof academicRoutineFixture>>;
type Occurrence = {
  id: string;
  version: number;
  occurredOn: string;
  state: 'realized' | 'cancelled';
};

async function occurrenceBody(f: Fixture, occurredOn: string, state = 'realized') {
  const latest = (await f.get(f.lessonPath).expect(200)).body.data;
  return {
    lessonId: f.lesson.id as string,
    lessonVersion: latest.version as number,
    occurredOn,
    meetingId: latest.meetings[0].id as string,
    state,
  };
}

async function declare(f: Fixture, occurredOn: string, state = 'realized') {
  const request = await occurrenceBody(f, occurredOn, state);
  const response = await f.post(occurrences, f.teacher.token).send(request).expect(201);
  return response.body.data as Occurrence;
}

const mark = (
  f: Fixture,
  occurrence: Occurrence,
  studentId: string,
  present: boolean
) => ({
  lessonId: f.lesson.id as string,
  studentId,
  occurredOn: occurrence.occurredOn,
  weekday: 'monday',
  startTime: '08:00',
  present,
  realizedOccurrenceId: occurrence.id,
});
const item = (id: string) => occurrences + '/' + id;
const roster = (id: string) => item(id) + '/roster';
const result = async (f: Fixture, journeyId: string, attemptId: string) =>
  (await f.get(journeys + '/' + journeyId + '/results').expect(200)).body.data.find(
    (entry: { attemptId: string }) => entry.attemptId === attemptId
  );

describe('R1.2 attendance through academic HTTP composition', () => {
  it('PRD AC-R12-011-01/02/03/04 and AC-R12-010-04: distinguishes missing marks, cancellation and a complete list', async () => {
    const f = await academicRoutineFixture(createApplication, '10');
    const alice = await f.enroll('Alice');
    const bruno = await f.enroll('Bruno');
    const unrelatedTeacher = await f.person('Carla', 'teacher');
    const aliceResult = () => result(f, alice.journey.id, alice.attempt.id);
    const brunoResult = () => result(f, bruno.journey.id, bruno.attempt.id);
    expect(await aliceResult()).toMatchObject({
      attendanceStatus: 'pending',
      attendancePercent: null,
      realizedCount: 0,
    });

    const body = await occurrenceBody(f, '2026-06-01');
    await f.post(occurrences, alice.student.token).send(body).expect(403);
    await f.post(occurrences, unrelatedTeacher.token).send(body).expect(404);
    const key = randomUUID();
    const create = () => f.post(occurrences, f.teacher.token, key).send(body);
    const created = await create().expect(201).expect('ETag', '"1"');
    const first = created.body.data as Occurrence;
    await create().expect(201, created.body);
    await f
      .post(occurrences, f.teacher.token, key)
      .send({ ...body, occurredOn: '2026-06-08' })
      .expect(409);
    await f
      .get(created.headers['operation-receipt'], f.teacher.token)
      .expect(200)
      .expect(res => expect(res.body.data.result).toEqual(first));
    await f.get(item(first.id), f.teacher.token).expect(200).expect('ETag', '"1"');
    await f.get(roster(first.id), alice.student.token).expect(403);
    const firstPage = await f
      .get(roster(first.id), f.teacher.token)
      .query({ 'page[size]': 1 })
      .expect(200);
    const secondPage = await f
      .get(roster(first.id), f.teacher.token)
      .query({ 'page[size]': 1, 'page[after]': firstPage.body.page.next })
      .expect(200);
    expect([...firstPage.body.data, ...secondPage.body.data]).toEqual(
      expect.arrayContaining([
        { studentId: alice.student.id, attemptId: alice.attempt.id, status: 'pending' },
        { studentId: bruno.student.id, attemptId: bruno.attempt.id, status: 'pending' },
      ])
    );
    const secondBody = await occurrenceBody(f, '2026-06-08');
    const second = (await f.post(occurrences).send(secondBody).expect(201)).body
      .data as Occurrence;
    const third = await declare(f, '2026-06-15');
    const cancelled = await declare(f, '2026-06-22', 'cancelled');
    await f.get(marks).expect(200, { data: [], page: { next: null } });
    expect(await aliceResult()).toMatchObject({
      attendanceStatus: 'pending',
      attendancePercent: null,
      realizedCount: 3,
    });
    const { realizedOccurrenceId, ...withoutLink } = mark(
      f,
      first,
      alice.student.id,
      true
    );
    await f.post(marks, f.teacher.token).send(withoutLink).expect(422);
    await f
      .post(marks, f.teacher.token)
      .send({ ...withoutLink, realizedOccurrenceId, startTime: '09:00' })
      .expect(422);
    await f
      .post(marks, f.teacher.token)
      .send(mark(f, cancelled, alice.student.id, true))
      .expect(422);
    for (const [occurrence, present] of [
      [first, true],
      [second, true],
      [third, false],
    ] as const) {
      await f
        .post(marks, f.teacher.token)
        .send(mark(f, occurrence, alice.student.id, present))
        .expect(201);
    }
    await f
      .post(marks, f.teacher.token)
      .send(mark(f, first, bruno.student.id, true))
      .expect(201);
    await f
      .post(marks, f.teacher.token)
      .send(mark(f, second, bruno.student.id, false))
      .expect(201);
    await f
      .get(roster(first.id), f.teacher.token)
      .query({ 'page[size]': 1, 'page[after]': firstPage.body.page.next })
      .expect(409)
      .expect(res => expect(res.body.error.code).toBe('CURSOR_STALE'));
    expect(await aliceResult()).toMatchObject({
      attendanceStatus: 'calculated',
      attendancePercent: '66.67',
      realizedCount: 3,
      presentCount: 2,
    });
    const beforeCancellation = await brunoResult();
    expect(beforeCancellation).toMatchObject({
      attendanceStatus: 'pending',
      attendancePercent: null,
      realizedCount: 3,
    });
    const cancel = { state: 'cancelled', reason: 'Encontro cancelado' };
    const statePath = item(third.id) + '/state';
    await f.put(statePath, third.version).send({ state: cancel.state }).expect(400);
    await f
      .put(statePath, third.version)
      .auth(unrelatedTeacher.token, { type: 'bearer' })
      .send(cancel)
      .expect(404);
    await f
      .get(item(third.id))
      .expect(200)
      .expect(response => expect(response.body.data).toEqual(third));
    expect(await brunoResult()).toEqual(beforeCancellation);

    const changed = await f
      .put(statePath, third.version)
      .send(cancel)
      .expect(200)
      .expect('ETag', '"2"');
    expect(changed.body.data).toMatchObject({
      id: third.id,
      occurredOn: third.occurredOn,
      state: 'cancelled',
    });
    await f.get(changed.headers['operation-receipt']).expect(200);
    expect(await aliceResult()).toMatchObject({
      attendanceStatus: 'calculated',
      attendancePercent: '100.00',
      realizedCount: 2,
      presentCount: 2,
    });
    expect(await brunoResult()).toMatchObject({
      attendanceStatus: 'calculated',
      attendancePercent: '50.00',
      realizedCount: 2,
      presentCount: 1,
    });
  });

  it('preserves existing occurrences and attendance when a shared offering has closed', async () => {
    const f = await academicRoutineFixture(createApplication, '10');
    const offerings = '/api/v1/academic/offerings';
    const other = (
      await f
        .post(offerings)
        .send({ ...f.offerBody, cohort: 'Realização compartilhada' })
        .expect(201)
    ).body.data;
    await f.associate(other.id);
    await f
      .evaluation('Prova', '10', '2026-06-01', '2026-06-01T10:00:00-03:00')
      .expect(201);
    const { student, journey, attempt } = await f.enroll('Júlia');
    const occurrence = await declare(f, '2026-06-01');
    await f
      .post(marks, f.teacher.token)
      .send(mark(f, occurrence, student.id, true))
      .expect(201);
    const otherPath = offerings + '/' + other.id;
    const readiness = await f.get(otherPath + '/pending-summary').expect(200);
    expect(readiness.body.data).toMatchObject({ pendingCount: 0, canClose: true });
    await f
      .post(otherPath + '/close')
      .set('If-Match', readiness.headers.etag)
      .expect(200);
    const before = await result(f, journey.id, attempt.id);
    const newOccurrence = await occurrenceBody(f, '2026-06-08');
    await f
      .post(occurrences, f.teacher.token)
      .send(newOccurrence)
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('OFFERING_CONCLUDED'));
    await f
      .put(item(occurrence.id) + '/state', occurrence.version)
      .send({ state: 'cancelled', reason: 'Ajuste de calendário' })
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('OFFERING_CONCLUDED'));
    await f
      .get(item(occurrence.id))
      .expect(200)
      .expect(response => expect(response.body.data).toEqual(occurrence));
    expect(await result(f, journey.id, attempt.id)).toEqual(before);
  });

  it('EDGE CASES AC-R12-007-06: recomputes inclusive scope after withdrawal and retains existing future marks in history', async () => {
    const f = await academicRoutineFixture(createApplication, '10');
    const daniel = await f.enroll('Davi');
    const elisa = await f.enroll('Elisa');
    const first = await declare(f, '2026-06-01');
    const future = await declare(f, '2026-06-08');
    const submitted = await f
      .post(marks, f.teacher.token)
      .send(mark(f, future, daniel.student.id, true))
      .expect(201);
    const historical = submitted.body.data;
    const historicalPath = marks + '/' + historical.id;
    const entry = historicalPath + '/entries/' + daniel.student.id;
    f.advance('2026-06-01T16:00:00Z');
    await f.withdraw(daniel.attempt.id).expect(200);
    f.advance('2026-05-31T16:00:00Z');
    await f.withdraw(elisa.attempt.id).expect(200);

    const currentRoster = (await f.get(roster(first.id)).expect(200)).body.data;
    expect(currentRoster).toEqual([
      { studentId: daniel.student.id, attemptId: daniel.attempt.id, status: 'pending' },
    ]);
    expect((await f.get(roster(future.id)).expect(200)).body.data).toEqual([]);
    expect(await result(f, daniel.journey.id, daniel.attempt.id)).toMatchObject({
      attendanceStatus: 'pending',
      attendancePercent: null,
      realizedCount: 1,
    });
    expect(await result(f, elisa.journey.id, elisa.attempt.id)).toMatchObject({
      attendanceStatus: 'not_assessable',
      attendancePercent: null,
      realizedCount: 0,
      presentCount: 0,
    });
    await f
      .post(marks)
      .send(mark(f, future, elisa.student.id, true))
      .expect(404);
    await f
      .patch(historicalPath, historical.version)
      .send({ present: false })
      .expect(404);
    await f.put(entry, historical.version).expect(404);
    await f.remove(entry, historical.version).expect(404);
    await f.get(historicalPath).expect(200, submitted.body);
    await f
      .post(marks)
      .send(mark(f, first, daniel.student.id, true))
      .expect(201);
    expect(await result(f, daniel.journey.id, daniel.attempt.id)).toMatchObject({
      attendanceStatus: 'calculated',
      attendancePercent: '100.00',
      realizedCount: 1,
      presentCount: 1,
    });
  });

  it('REGRESSION: marks the saved meeting identity after its time leaves and returns to the agenda', async () => {
    const f = await academicRoutineFixture(createApplication, '10');
    const { student, journey, attempt } = await f.enroll('Helena');
    const date = '2026-06-01';
    const first = await declare(f, date);
    const agenda = f.lessonPath + '/academic-schedule';
    const changeAgenda = async (startMinute: number) => {
      const current = (await f.get(agenda).expect(200)).body.data;
      const offering = (
        await f.get('/api/v1/academic/offerings/' + f.offer.id).expect(200)
      ).body.data;
      await f
        .put(agenda, current.version)
        .send({
          teacherId: f.teacher.id,
          durationMinutes: 60,
          meetings: [{ weekday: 'monday', startMinute, endMinute: startMinute + 60 }],
          offeringVersions: [{ resourceId: offering.id, version: offering.version }],
        })
        .expect(200);
    };
    await changeAgenda(540);
    const oldResponse = await f
      .post(marks)
      .send(mark(f, first, student.id, true))
      .expect(201);
    await changeAgenda(480);
    const second = await declare(f, date);
    expect(second).toMatchObject({ occurredOn: first.occurredOn, startMinute: 480 });
    expect(second.id).not.toBe(first.id);
    const current = await f
      .post(marks)
      .send(mark(f, second, student.id, false))
      .expect(201);
    expect(current.body.data.id).not.toBe(oldResponse.body.data.id);
    const legacyKey = randomUUID();
    const legacy = (id: string) =>
      f.patch('/attendance', 1, legacyKey).send({ id, studentsPresent: [student.id] });
    const replayed = await legacy(oldResponse.body.data.id).expect(200);
    await legacy(oldResponse.body.data.id).expect(200, replayed.body);
    await legacy(current.body.data.id)
      .expect(409)
      .expect(res => expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED'));
    await f.get(marks + '/' + oldResponse.body.data.id).expect(200, oldResponse.body);
    expect(await result(f, journey.id, attempt.id)).toMatchObject({
      attendanceStatus: 'calculated',
      attendancePercent: '50.00',
      realizedCount: 2,
    });
  });

  it('REGRESSION: shortcuts require the mark version and a receipt, preserving an explicit absence', async () => {
    const f = await academicRoutineFixture(createApplication, '10', '80', '66.67');
    const evaluation = (
      await f.evaluation('Prova', '10', '2026-06-01', '2026-06-01T12:00:00Z').expect(201)
    ).body.data;
    const { student, journey, attempt } = await f.enroll('Fabio');
    const gradesPath = '/api/v1/grades';
    const grade = (
      await f
        .post(gradesPath)
        .send({
          evaluationId: evaluation.id,
          studentId: student.id,
          attemptId: attempt.id,
          score: 8,
        })
        .expect(201)
    ).body.data;
    const replacement = (
      await f
        .post('/api/v1/academic/policies')
        .send({
          requireGrade: true,
          minimumGradePercent: '90',
          requireAttendance: true,
          minimumAttendancePercent: '90',
          recoveryMode: 'none',
        })
        .expect(201)
    ).body.data;
    expect(replacement.id).not.toBe(f.policy.id);
    const occurrence = await declare(f, '2026-06-01');
    const otherDates = [await declare(f, '2026-06-08'), await declare(f, '2026-06-15')];
    await f
      .post(marks)
      .send(mark(f, otherDates[0], student.id, true))
      .expect(201);
    await f
      .post(marks)
      .send(mark(f, otherDates[1], student.id, false))
      .expect(201);
    const created = await f
      .post(marks)
      .send(mark(f, occurrence, student.id, false))
      .expect(201);
    const attendance = created.body.data;
    const path = marks + '/' + attendance.id;
    const entry = path + '/entries/' + student.id;
    await f
      .patch(path, attendance.version)
      .send({ startTime: '09:00' })
      .expect(422)
      .expect(res => expect(res.body.error.code).toBe('HISTORICAL_OCCURRENCE_IMMUTABLE'));
    await f.put(entry, attendance.version).unset('Idempotency-Key').expect(400);
    const key = randomUUID();
    const change = () => f.put(entry, attendance.version, key).expect(204);
    const changed = await change();
    expect(changed.headers['operation-receipt']).toBeDefined();
    expect((await change()).headers['operation-receipt']).toBe(
      changed.headers['operation-receipt']
    );
    const receipt = await f.get(changed.headers['operation-receipt']).expect(200);
    await f
      .get('/api/v1/operation-receipts')
      .set('Idempotency-Key', key)
      .query({ method: 'PUT', path: entry })
      .expect(200, receipt.body);
    await f.put(entry, attendance.version).expect(409);
    expect(await result(f, journey.id, attempt.id)).toMatchObject({
      attendanceStatus: 'calculated',
      attendancePercent: '66.67',
      gradePercent: '80.00',
      status: 'approved',
    });

    const gradePath = gradesPath + '/' + grade.id;
    const lowered = (
      await f
        .patch(gradePath, grade.version)
        .send({ attemptId: attempt.id, score: 7 })
        .expect(200)
    ).body.data;
    expect(await result(f, journey.id, attempt.id)).toMatchObject({
      attendanceStatus: 'calculated',
      attendancePercent: '66.67',
      gradePercent: '70.00',
      status: 'failed',
    });
    await f
      .patch(gradePath, lowered.version)
      .send({ attemptId: attempt.id, score: 8 })
      .expect(200);

    const absent = await f.remove(entry, attendance.version + 1).expect(204);
    await f.get(absent.headers['operation-receipt']).expect(200);
    await f
      .get(path)
      .expect(200)
      .expect(res => {
        expect(res.body.data).toMatchObject({
          id: attendance.id,
          present: false,
        });
      });
    expect(await result(f, journey.id, attempt.id)).toMatchObject({
      attendanceStatus: 'calculated',
      attendancePercent: '33.33',
      status: 'failed',
    });
  });
});
