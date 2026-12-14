import { randomUUID } from 'crypto';
import { MemoryAcademicReceiptRepository } from '@/modules/@shared/infraestructure/memory/operation-receipts.repository';
import { academicClosureFixture } from './academic-routine.fixture';

process.env.JWT_SECRET = 'academic-closure-test-secret';
process.env.ENVIRONMENT = 'development';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

describe('R1.2 closure through the composed HTTP API', () => {
  it('PRD AC-R12-005-01/04 and AC-R12-014-01/04: closes only the selected offering and protects shared records', async () => {
    const f = await academicClosureFixture(createApplication);
    const { data: evaluation } = (
      await f.evaluation('Prova', '10', '2026-06-01').expect(201)
    ).body;
    const enrollment = await f.enroll('Ana');
    const other = (
      await f
        .post('/api/v1/academic/offerings')
        .send({ ...f.offerBody, cohort: 'B' })
        .expect(201)
    ).body.data;
    await f.associate(other.id);
    const occurrence = await f.declare('2026-06-01');
    const mark = (await f.mark(occurrence, enrollment.student.id, false).expect(201)).body
      .data;
    await f.grade(evaluation.id, enrollment, 0).expect(201);
    const before = await f.summary();
    expect(before.body.data).toEqual({
      offeringId: f.offer.id,
      pendingCount: 0,
      canClose: true,
    });
    await f.close(before.headers.etag, undefined, f.teacher.token).expect(403);

    const failSave = jest
      .spyOn(MemoryAcademicReceiptRepository.prototype, 'save')
      .mockImplementationOnce(() => {
        throw new Error('Synthetic receipt failure');
      });
    try {
      await f.close(before.headers.etag).expect(500);
    } finally {
      failSave.mockRestore();
    }
    expect((await f.summary()).body).toEqual(before.body);
    expect((await f.offering()).body.data.state).toBe('open');
    const key = randomUUID();
    const closed = await f.close(before.headers.etag, key).expect(200);
    expect(closed.body.data).toMatchObject({
      state: 'concluded',
      closedAt: expect.any(String),
    });
    expect(closed.body.data).not.toHaveProperty('snapshots');
    expect(closed.headers.etag).toBe('"' + closed.body.meta.version + '"');
    await f.close(before.headers.etag, key).expect(200, closed.body);
    await f
      .get(closed.headers['operation-receipt'])
      .expect(200)
      .expect(response => expect(response.body.data.result).toEqual(closed.body.data));
    await f.close(before.headers.etag).expect(409);
    const unchanged = await f.get('/api/v1/academic/offerings/' + other.id).expect(200);
    expect(unchanged.body.data.state).toBe('open');
    expect((await f.summary()).body.data.canClose).toBe(false);

    await f.evaluation('Bloqueada', '1', '2026-06-08').expect(409);
    await f
      .patch(f.attendance + '/' + mark.id, mark.version)
      .send({ present: true })
      .expect(409);
    expect(
      (await f.results(enrollment.journey.id, enrollment.student.token)).body.data[0]
    ).toMatchObject({
      status: 'failed',
      currentFinal: '0.00',
      attendancePercent: '0.00',
    });
  });

  it('REGRESSION: resolves the selected historical attempt and isolates result cursors', async () => {
    const f = await academicClosureFixture(createApplication);
    const api = '/api/v1/academic';
    const exam = (await f.evaluation('Prova', '10', '2026-06-01', '2026-06-01T12:00:00Z').expect(201)).body.data;
    const enrollment = await f.enroll('Ana');
    const { attempt, journey, student } = enrollment;
    const path = api + '/journeys/' + journey.id;
    const resultPath = path + '/results';
    const repeatOffering = (await f.post(api + '/offerings')
      .send({ ...f.offerBody, cohort: 'Repetição' }).expect(201)).body.data;
    const repeatLesson = (await f.post('/api/v1/lessons').send({
      ...f.lessonBody,
      name: 'Álgebra em outra turma',
      meetings: [{ weekday: 'tuesday', startTime: '08:00' }],
    }).expect(201)).body.data;
    await f.put(api + '/offerings/' + repeatOffering.id + '/lessons/' + repeatLesson.id, repeatOffering.version)
      .send({
        lessonVersion: repeatLesson.version,
        initialSchedule: {
          teacherId: f.teacher.id,
          durationMinutes: 60,
          meetings: [{ weekday: 'tuesday', startMinute: 480, endMinute: 540, meetingId: repeatLesson.meetings[0].id }],
        },
      }).expect(200);
    const repeatExam = (await f.post('/api/v1/evaluations', f.teacher.token).send({
      lessonId: repeatLesson.id,
      teacherId: f.teacher.id,
      type: 'Prova da repetição',
      assessedOn: '2026-06-09',
      applicationStatus: 'planned',
      maxScore: 10,
    }).expect(201)).body.data;

    await f.grade(exam.id, enrollment, 4).expect(201);
    f.advance('2026-06-01T17:00:00Z');
    await f.withdraw(attempt.id).expect(200);
    await f.close((await f.summary()).headers.etag).expect(200);

    const current = (await f.get(path).expect(200)).body.data;
    const enrollInRepeat = async (journeyId: string, journeyVersion: number, token: string) => {
      const lesson = (await f.get('/api/v1/lessons/' + repeatLesson.id).expect(200)).body.data;
      return (await f.post(api + '/attempts', token).send({
        journeyId,
        journeyVersion,
        lessonId: lesson.id,
        lessonVersion: lesson.version,
        offeringId: repeatOffering.id,
      }).expect(201)).body.data;
    };
    const repeat = await enrollInRepeat(journey.id, current.version, student.token);
    await f.grade(repeatExam.id, { ...enrollment, attempt: repeat }, 8).expect(201);

    const { data: obligations } = (await f.get(path + '/obligations').expect(200)).body;
    const second = obligations.find((row: { ordinal: number }) => row.ordinal === 2);
    const updated = (await f.get(path).expect(200)).body.data;
    await f.post(api + '/recognitions').send({
      journeyId: journey.id,
      journeyVersion: updated.version,
      obligationId: second.id,
      source: { institution: 'Escola de Origem', reference: 'Histórico 42' },
      assessments: [{ label: 'Prova', score: '7', maximum: '10' }],
      manualFinal: '7',
      destinationCeiling: second.gradeCeiling,
      reason: 'Equivalência integral aprovada',
    }).expect(201);

    const { data: latest } = (await f.get(resultPath).expect(200)).body;
    expect(latest).toEqual(expect.arrayContaining([
      expect.objectContaining({ attemptId: repeat.id, currentFinal: '8.00' }),
      expect.objectContaining({ obligationId: second.id, sourceKind: 'full_recognition' }),
    ]));
    expect(latest).toHaveLength(2);
    for (const token of [f.master, student.token]) {
      const selected = await f.get(resultPath, token).query({ attemptId: attempt.id }).expect(200);
      expect(selected.body.data).toEqual([expect.objectContaining({
        attemptId: attempt.id,
        currentFinal: '4.00',
        attendanceStatus: 'not_assessable',
      })]);
      for (const field of ['reason', 'actorId', 'recordedAt', 'reversesId'])
        expect(selected.body.data[0]).not.toHaveProperty(field);
    }
    await f.get(resultPath, f.teacher.token).query({ attemptId: attempt.id }).expect(404);
    await f.get(resultPath, f.teacher.token).query({ attemptId: repeat.id }).expect(200);
    const unrelated = await f.person('Bruna', 'student');
    const otherJourney = (await f.post(api + '/journeys').send({
      studentId: unrelated.id,
      curriculumId: f.offer.curriculumId,
      enteredOn: '2026-01-01',
    }).expect(201)).body.data;
    const other = await enrollInRepeat(otherJourney.id, otherJourney.version, unrelated.token);
    await f.get(resultPath, unrelated.token).query({ attemptId: attempt.id }).expect(404);
    await f.get(resultPath).query({ attemptId: other.id }).expect(404);
    await f.get(resultPath).query({ attemptId: 'invalid' }).expect(400);
    await f.get(resultPath).query({ attemptId: [attempt.id, repeat.id] }).expect(400);

    const first = await f.get(resultPath).query({ 'page[size]': 1 }).expect(200);
    expect(first.body.page.next).toBeTruthy();
    await f.get(resultPath).query({
      attemptId: attempt.id,
      'page[size]': 1,
      'page[after]': first.body.page.next,
    }).expect(400);
  });

  it('PRD AC-R12-014-02: requires a real lesson for every subject of the offering', async () => {
    const f = await academicClosureFixture(createApplication);
    const separate = (
      await f
        .post('/api/v1/academic/offerings')
        .send({ ...f.offerBody, cohort: 'Sem aulas' })
        .expect(201)
    ).body.data;
    const path = '/api/v1/academic/offerings/' + separate.id;
    const summary = await f.get(path + '/pending-summary').expect(200);
    expect(summary.body.data).toEqual({
      offeringId: separate.id,
      pendingCount: 1,
      canClose: false,
    });
    const page = await f.get(path + '/pending').expect(200);
    expect(page.body.data).toEqual([
      expect.objectContaining({
        code: 'OFFERING_SUBJECT_UNOFFERED',
        resourceId: f.lessonBody.subjectId,
      }),
    ]);
    await f
      .post(path + '/close')
      .set('If-Match', summary.headers.etag)
      .send({})
      .expect(422);
    await f.get(path + '/pending', f.teacher.token).expect(404);
  });

  it('EDGE CASES AC-R12-007-06 and AC-R12-011-03/04: shares complete pending classification across summary, list and close', async () => {
    const f = await academicClosureFixture(createApplication, '75');
    const planned = (await f.evaluation('Aplicada', '5', '2026-06-01').expect(201)).body
      .data;
    const applicationPath = '/api/v1/evaluations/' + planned.id;
    const appliedKey = randomUUID();
    const application = await f
      .patch(applicationPath, planned.version, appliedKey)
      .send({
        applicationStatus: 'applied',
        assessedOn: '2026-06-01',
        appliedAt: '2026-06-01T12:00:00Z',
      })
      .expect(200);
    const applied = application.body.data;
    await f
      .get('/api/v1/operation-receipts')
      .set('Idempotency-Key', appliedKey)
      .query({ method: 'PATCH', path: applicationPath })
      .expect(200)
      .expect(response => expect(response.body.data.result).toEqual(applied));
    const { data: future } = (await f.evaluation('Futura', '5', '2026-06-08').expect(201))
      .body;
    const enrollment = await f.enroll('Bia');
    const read = () => f.get(f.path + '/pending').expect(200);
    await f.declare('2026-06-01', 'cancelled');
    const active = await f.summary();
    expect(active.body.data.pendingCount).toBe(3);
    expect((await read()).body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'NO_REALIZED_OCCURRENCES' }),
        expect.objectContaining({ code: 'GRADE_MISSING', resourceId: applied.id }),
        expect.objectContaining({ code: 'GRADE_MISSING', resourceId: future.id }),
      ])
    );
    await f
      .close(active.headers.etag)
      .expect(422)
      .expect(response => expect(response.body.error.details).toHaveLength(3));
    const first = await f
      .get(f.path + '/pending')
      .query({ 'page[size]': 1 })
      .expect(200);
    expect(first.body.page.next).toBeTruthy();

    f.advance('2026-06-01T17:00:00Z');
    await f.withdraw(enrollment.attempt.id).expect(200);
    const ended = await f.summary();
    expect(ended.body.data.pendingCount).toBe(1);
    expect((await read()).body.data).toEqual([
      expect.objectContaining({ code: 'GRADE_MISSING', resourceId: applied.id }),
    ]);
    expect(
      (await f.get(f.path + '/pending', f.teacher.token).expect(200)).body.data
    ).toEqual([]);
    await f
      .get(f.path + '/pending')
      .query({ 'page[size]': 1, 'page[after]': first.body.page.next })
      .expect(409);
    await f.close(ended.headers.etag).expect(422);
    await f.grade(applied.id, enrollment, 0).expect(201);
    const ready = await f.summary();
    expect(ready.body.data.pendingCount).toBe(0);
    await f.close(ready.headers.etag).expect(200);
    expect((await f.results(enrollment.journey.id)).body.data[0]).toMatchObject({
      attendanceStatus: 'not_assessable',
      attendancePercent: null,
      currentFinal: '0.00',
    });
  });

  it('paginates only the pending items of the responsible teacher in one offering', async () => {
    const f = await academicClosureFixture(createApplication);
    await f.evaluation('Prova sem nota', '10', '2026-06-01').expect(201);
    const enrolled = await f.enroll('Rosa');
    const otherTeacher = await f.person('Marta', 'teacher');
    const meeting = { weekday: 'monday', startTime: '10:00' };
    const otherLesson = (
      await f
        .post('/api/v1/lessons')
        .send({
          ...f.lessonBody,
          name: 'Outra aula',
          teacherId: otherTeacher.id,
          meetings: [meeting],
        })
        .expect(201)
    ).body.data;
    const current = (await f.offering()).body.data;
    await f
      .put(f.path + '/lessons/' + otherLesson.id, current.version)
      .send({
        lessonVersion: otherLesson.version,
        initialSchedule: {
          teacherId: otherTeacher.id,
          durationMinutes: 60,
          meetings: [
            {
              weekday: meeting.weekday,
              startMinute: 600,
              endMinute: 660,
              meetingId: otherLesson.meetings[0].id,
            },
          ],
        },
      })
      .expect(200);

    const pendingPath = f.path + '/pending';
    const scoped = await f.get(f.path + '/pending-summary', f.teacher.token).expect(200);
    expect(scoped.body.data).toEqual({
      offeringId: f.offer.id,
      pendingCount: 2,
      canClose: false,
    });
    const first = await f
      .get(pendingPath, f.teacher.token)
      .query({ 'page[size]': 1 })
      .expect(200);
    expect(first.body.page.next).toBeTruthy();
    const last = await f
      .get(pendingPath, f.teacher.token)
      .query({ 'page[size]': 1, 'page[after]': first.body.page.next })
      .expect(200);
    expect(last.body.page.next).toBeNull();
    const visible = [...first.body.data, ...last.body.data];
    expect(visible.map(item => item.code).sort()).toEqual([
      'GRADE_MISSING',
      'NO_REALIZED_OCCURRENCES',
    ]);
    expect(visible.every(item => item.studentId === enrolled.student.id)).toBe(true);
    const management = await f.get(pendingPath).expect(200);
    expect(management.body.data).toEqual(
      expect.arrayContaining([
        ...visible,
        expect.objectContaining({
          code: 'DISTRIBUTION_INCOMPLETE',
          resourceId: otherLesson.id,
        }),
      ])
    );
    await f.close(scoped.headers.etag, undefined, f.teacher.token).expect(403);
  });

  it('REGRESSION: requires a new evaluation only after an explicit selection update', async () => {
    const f = await academicClosureFixture(createApplication);
    const exam = (await f.evaluation('Prova', '9', '2026-06-01').expect(201)).body.data;
    const enrollment = await f.enroll('Seleção');
    const participation = '/api/v1/academic/attempts/' + enrollment.attempt.id + '/participation';
    const selection = {
      participationFrom: f.offer.startsOn,
      participationTo: f.offer.endsOn,
      coveredEvaluationIds: [],
      reason: 'Conferência administrativa da seleção',
    };
    const selected = await f.put(participation, enrollment.attempt.version)
      .send({ ...selection, localEvaluationIds: [exam.id] })
      .expect(200);
    const extra = (await f.evaluation('Extra', '1', '2026-06-08').expect(201)).body.data;
    const occurrence = await f.declare('2026-06-01');
    await f.mark(occurrence, enrollment.student.id, true).expect(201);
    await f.grade(exam.id, enrollment, 8).expect(201);
    const read = () => f.get(f.path + '/pending').expect(200);
    expect((await read()).body.data).toEqual([]);
    expect((await f.summary()).body.data.canClose).toBe(true);
    expect((await f.results(enrollment.journey.id)).body.data[0].currentFinal).toBe('8.00');
    await f.grade(extra.id, enrollment, 1).expect(422);

    await f.put(participation, selected.body.data.version)
      .send({ ...selection, localEvaluationIds: [exam.id, extra.id] })
      .expect(200);
    expect((await read()).body.data).toEqual([
      expect.objectContaining({ code: 'GRADE_MISSING', resourceId: extra.id }),
    ]);
    const summary = await f.summary();
    expect(summary.body.data.canClose).toBe(false);
    await f.close(summary.headers.etag).expect(422);
    await f.grade(extra.id, enrollment, 1).expect(201);
    await f.close((await f.summary()).headers.etag).expect(200);
  });

  it('PRD AC-R12-008-02 and AC-R12-009-04: refuses incomplete data and serializes grade changes against close', async () => {
    const f = await academicClosureFixture(createApplication);
    const { data: exam } = (await f.evaluation('Prova', '9', '2026-06-01').expect(201))
      .body;
    const enrollment = await f.enroll('Celia');
    const occurrence = await f.declare('2026-06-01');
    const first = await f.summary();
    expect(first.body.data.pendingCount).toBe(3);
    await f.close(first.headers.etag).expect(422);
    const firstItems = await f.get(f.path + '/pending').expect(200);
    expect(
      firstItems.body.data.map((item: { code: string }) => item.code).sort()
    ).toEqual(['ATTENDANCE_MISSING', 'DISTRIBUTION_INCOMPLETE', 'GRADE_MISSING']);
    const { data: extra } = (await f.evaluation('Extra', '1', '2026-06-08').expect(201))
      .body;
    expect((await f.summary()).body.data.pendingCount).toBe(3);
    await f.grade(extra.id, enrollment, 1).expect(201);
    await f.mark(occurrence, enrollment.student.id, true).expect(201);
    const { data: grade } = (await f.grade(exam.id, enrollment, 8).expect(201)).body;
    const ready = await f.summary();
    const [closure, change] = await Promise.all([
      f.close(ready.headers.etag),
      f
        .patch(f.grades + '/' + grade.id, grade.version)
        .send({ score: 7, attemptId: enrollment.attempt.id }),
    ]);
    expect([closure.status, change.status].sort()).toEqual([200, 409]);
    const current = await f.offering();
    if (current.body.data.state === 'open') {
      expect(change.status).toBe(200);
      await f.close(current.headers.etag).expect(200);
    }
    expect((await f.results(enrollment.journey.id)).body.data[0].currentFinal).toBe(
      change.status === 200 ? '8.00' : '9.00'
    );
  });
});
