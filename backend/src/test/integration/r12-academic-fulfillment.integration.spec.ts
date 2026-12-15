import { randomUUID } from 'crypto';
import { MemoryAcademicReceiptRepository } from '@/modules/@shared/infraestructure/memory/operation-receipts.repository';
import { academicRoutineFixture } from './academic-routine.fixture';

process.env.JWT_SECRET = 'academic-fulfillment-test-secret';
process.env.ENVIRONMENT = 'development';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const api = '/api/v1';
const journeys = api + '/academic/journeys';
const recognitions = api + '/academic/recognitions';
const offerings = api + '/academic/offerings';
const reason = 'Conferência dos critérios históricos';
type Fixture = Awaited<ReturnType<typeof academicRoutineFixture>>;
type Obligation = {
  id: string;
  subjectId: string;
  ordinal: number;
  gradeCeiling: string;
};

async function obligations(f: Fixture, path: string): Promise<Obligation[]> {
  return (await f.get(path + '/obligations').expect(200)).body.data;
}

async function recognize(
  f: Fixture,
  path: string,
  obligation: Obligation,
  attendance?: string
) {
  const journey = (await f.get(path).expect(200)).body.data;
  return f
    .post(recognitions)
    .send({
      journeyId: journey.id,
      journeyVersion: journey.version,
      obligationId: obligation.id,
      destinationCeiling: obligation.gradeCeiling,
      source: { institution: 'Escola de origem', reference: 'Registro acadêmico' },
      originResult: 'Aprovação registrada',
      manualFinal: obligation.gradeCeiling,
      ...(attendance === undefined ? {} : { finalAttendancePercent: attendance }),
      reason,
    })
    .expect(201);
}

describe('R1.2 academic fulfillment through the HTTP composition', () => {
  it('PRD AC-R12-013-05 and AC-R12-016-03: reapplies historical minima and preserves conclusion history and receipts', async () => {
    const f = await academicRoutineFixture(createApplication, '10', '70', '75');
    const student = await f.person('Alice', 'student');
    const { data: journey } = (
      await f
        .post(journeys)
        .send({
          studentId: student.id,
          curriculumId: f.offer.curriculumId,
          enteredOn: '2026-01-01',
        })
        .expect(201)
    ).body;
    const path = journeys + '/' + journey.id;
    const [first, second] = await obligations(f, path);
    const read = (token = f.master) => f.get(path + '/fulfillment', token).expect(200);
    const history = () => f.get(path + '/conclusions').expect(200);
    const firstRecognition = await recognize(f, path, first, '80');
    const secondRecognition = await recognize(f, path, second);
    const revisionPath =
      recognitions + '/' + secondRecognition.body.data.id + '/revisions';
    const revise = (tag: string, finalAttendancePercent: string, key = randomUUID()) =>
      f
        .post(revisionPath, f.master, key)
        .set('If-Match', tag)
        .send({ finalAttendancePercent, reason });
    const confirm = (tag: string, state: string, key = randomUUID(), token = f.master) =>
      f
        .post(path + '/conclusions', token, key)
        .set('If-Match', tag)
        .send({ state, reason });
    const pending = await read();
    expect(pending.body.data).toMatchObject({
      status: 'pending',
      conclusionState: 'not_recorded',
    });
    const pendingRecognition = (
      await f.get(path + '/results').expect(200)
    ).body.data.find((row: { obligationId: string }) => row.obligationId === second.id);
    expect(pendingRecognition).toMatchObject({
      sourceKind: 'full_recognition',
      attendancePercent: null,
      attendanceStatus: 'pending',
      status: 'pending',
    });
    expect(pendingRecognition).not.toHaveProperty('attemptId');
    for (const state of ['valid', 'invalid']) {
      await confirm(pending.headers.etag, state)
        .expect(422)
        .expect(response =>
          expect(response.body.error.code).toBe('FULFILLMENT_STATE_MISMATCH')
        );
    }
    expect((await history()).body.data).toEqual([]);
    expect((await read()).headers.etag).toBe(pending.headers.etag);

    const revised = await revise(secondRecognition.headers.etag, '75').expect(201);
    expect((await history()).body.data).toEqual([]);
    const fulfilled = await read();
    expect(fulfilled.body.data).toMatchObject({
      status: 'fulfilled',
      conclusionState: 'not_recorded',
    });
    expect(fulfilled.headers.etag).toBe('"' + fulfilled.body.meta.version + '"');
    await f
      .get(path)
      .expect(200)
      .expect(res => expect(res.body.data.status).toBe('ongoing'));
    await f
      .get(offerings + '/' + f.offer.id)
      .expect(200)
      .expect(res => expect(res.body.data.state).toBe('open'));
    await f
      .get(path + '/fulfillment')
      .set('If-None-Match', fulfilled.headers.etag)
      .expect(200, fulfilled.body);
    for (const endpoint of [path + '/conclusions', revisionPath]) {
      const malformed = await f
        .post(endpoint)
        .type('json')
        .send('{"state":')
        .expect(400)
        .expect('Cache-Control', 'no-store');
      expect(malformed.body.error).toMatchObject({
        code: 'BAD_REQUEST',
        requestId: malformed.headers['x-request-id'],
      });
    }
    const malformedJourney = await f
      .get(journeys + '/%FF/obligations')
      .expect(400)
      .expect('Cache-Control', 'no-store');
    expect(malformedJourney.body.error).toMatchObject({
      code: 'BAD_REQUEST',
      requestId: malformedJourney.headers['x-request-id'],
    });
    const studentSnapshot = await read(student.token);
    expect(studentSnapshot.body).toEqual({
      data: {
        scope: 'own_journey',
        journeyId: journey.id,
        status: 'fulfilled',
        periods: fulfilled.body.data.periods,
      },
      meta: { projectionTag: expect.stringMatching(/^scope-[0-9a-f]{64}$/) },
    });
    await confirm(fulfilled.headers.etag, 'valid', randomUUID(), f.teacher.token).expect(
      403
    );
    await confirm(studentSnapshot.headers.etag, 'valid').expect(400);
    const staleKey = randomUUID();
    await revise(revised.headers.etag, '80').expect(201);
    const currentProjection = await read();
    const currentEvents = await history();
    await confirm(fulfilled.headers.etag, 'valid', staleKey)
      .expect(409)
      .expect(res => expect(res.body.error.code).toBe('VERSION_CONFLICT'));
    await f
      .get(api + '/operation-receipts')
      .set('Idempotency-Key', staleKey)
      .query({
        method: 'POST',
        path: path + '/conclusions',
      })
      .expect(404);
    expect((await history()).body).toEqual(currentEvents.body);
    const current = await read();
    expect(current.headers.etag).toBe(currentProjection.headers.etag);
    expect(current.body).toEqual(currentProjection.body);
    expect(current.body.data.conclusionState).toBe('not_recorded');
    const confirmationKey = randomUUID();
    const event = await confirm(current.headers.etag, 'valid', confirmationKey).expect(
      201
    );
    expect(event.headers.etag).toBe('"' + event.body.meta.version + '"');
    expect(event.body.data).toMatchObject({
      reason,
      actorId: expect.any(String),
      recordedAt: '2026-07-31T12:00:00.000Z',
    });
    await confirm(current.headers.etag, 'valid', confirmationKey).expect(201, event.body);
    expect((await read()).headers.etag).toBe(event.headers.etag);
    await confirm(current.headers.etag, 'invalid', confirmationKey)
      .expect(409)
      .expect(res => expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED'));
    await f
      .get(event.headers['operation-receipt'])
      .expect(200)
      .expect(res => expect(res.body.data.result).toEqual(event.body.data));
    await f
      .get(api + '/operation-receipts')
      .set('Idempotency-Key', confirmationKey)
      .query({ method: 'POST', path: path + '/conclusions' })
      .expect(200)
      .expect(res => expect(res.body.data.result).toEqual(event.body.data));
    expect((await read(student.token)).headers.etag).toBe(studentSnapshot.headers.etag);

    const firstPath = recognitions + '/' + firstRecognition.body.data.id + '/revisions';
    const stillPasses = await f
      .post(firstPath)
      .set('If-Match', firstRecognition.headers.etag)
      .send({ manualFinal: '9', reason })
      .expect(201);
    expect((await read()).body.data.conclusionState).toBe('valid');
    const revisionKey = randomUUID();
    const lowerFrequency = () =>
      f
        .post(firstPath, f.master, revisionKey)
        .set('If-Match', stillPasses.headers.etag)
        .send({ finalAttendancePercent: '74.99', reason });
    const beforeFailure = await read();
    const receiptSave = MemoryAcademicReceiptRepository.prototype.save;
    const failure = jest
      .spyOn(MemoryAcademicReceiptRepository.prototype, 'save')
      .mockImplementationOnce(function (this: MemoryAcademicReceiptRepository, record) {
        receiptSave.call(this, record);
        throw new Error('Synthetic persistence failure');
      });
    try {
      await lowerFrequency().expect(500);
    } finally {
      failure.mockRestore();
    }
    expect((await read()).body).toEqual(beforeFailure.body);
    expect((await history()).body.data).toEqual([event.body.data]);
    await f
      .get(firstPath.replace(/\/revisions$/, ''))
      .expect(200)
      .expect(res => expect(res.body.data).toEqual(stillPasses.body.data));
    await f
      .get(api + '/operation-receipts')
      .set('Idempotency-Key', revisionKey)
      .query({ method: 'POST', path: firstPath })
      .expect(404);
    const lowered = await lowerFrequency().expect(201);
    const affected = await read();
    await lowerFrequency().expect(201, lowered.body);
    expect((await read()).headers.etag).toBe(affected.headers.etag);
    expect(affected.body.data).toMatchObject({
      status: 'unfulfilled',
      conclusionState: 'pending_verification',
    });
    expect((await history()).body.data).toEqual([
      event.body.data,
      expect.objectContaining({
        state: 'pending_verification',
        previousConclusionId: event.body.data.id,
      }),
    ]);
    await f
      .get(api + '/academic/occurrences')
      .expect(200, { data: [], page: { next: null } });
    await confirm(affected.headers.etag, 'invalid').expect(201);
    expect((await read()).body.data.conclusionState).toBe('invalid');
    await f.get(path + '/conclusions', student.token).expect(403);
    const stranger = await f.person('Beatriz', 'student');
    await f.get(path + '/fulfillment', stranger.token).expect(404);
    const worker = await f.person('Nelson', 'worker');
    await f.get(path, worker.token).expect(404);
    await f.get(path + '/obligations', worker.token).expect(404);
    await f.get(path + '/fulfillment', worker.token).expect(404);
    await f.get(path + '/conclusions', worker.token).expect(403);
  });

  it('PRD AC-R12-016-01: retains historical approval and scopes the teacher to the visible attempt and obligation', async () => {
    const f = await academicRoutineFixture(createApplication, '10', '70');
    const firstEvaluation = (
      await f
        .evaluation('Prova anterior', '10', '2026-06-01', '2026-06-01T10:00:00-03:00')
        .expect(201)
    ).body.data;
    const { student, journey, attempt, enrollIn } = await f.enroll('Clara');
    const path = journeys + '/' + journey.id;
    const fulfillment = path + '/fulfillment';
    const [first, second] = await obligations(f, path);
    const before = await f.get(fulfillment).expect(200);
    const unrelated = await f.person('Bruna', 'student');
    const { data: unrelatedJourney } = (
      await f
        .post(journeys)
        .send({
          studentId: unrelated.id,
          curriculumId: f.offer.curriculumId,
          enteredOn: '2026-01-01',
        })
        .expect(201)
    ).body;
    const unrelatedPath = journeys + '/' + unrelatedJourney.id + '/fulfillment';
    const unrelatedBefore = await f.get(unrelatedPath).expect(200);
    await f
      .post(api + '/grades')
      .send({
        evaluationId: firstEvaluation.id,
        studentId: student.id,
        attemptId: attempt.id,
        score: 8,
      })
      .expect(201);
    const commandPath = path + '/conclusions';
    await f
      .post(commandPath)
      .set('If-Match', before.headers.etag)
      .send({ state: 'valid', reason })
      .expect(409);
    const afterGrade = await f.get(fulfillment).expect(200);
    expect(afterGrade.headers.etag).toBe('"' + afterGrade.body.meta.version + '"');
    expect((await f.get(unrelatedPath).expect(200)).headers.etag).toBe(
      unrelatedBefore.headers.etag
    );
    f.advance('2026-06-01T17:00:00Z');
    await f.withdraw(attempt.id).expect(200);
    await f
      .post(commandPath)
      .set('If-Match', afterGrade.headers.etag)
      .send({ state: 'valid', reason })
      .expect(409);
    await f.get(fulfillment, f.teacher.token).expect(404);

    const repeatOffering = (
      await f
        .post(offerings)
        .send({ ...f.offerBody, cohort: 'Repetição' })
        .expect(201)
    ).body.data;
    await f.associate(repeatOffering.id);
    const currentJourney = (await f.get(path).expect(200)).body.data;
    await enrollIn(repeatOffering.id, currentJourney.version);
    const teacher = await f.get(fulfillment, f.teacher.token).expect(200);
    expect(teacher.body.data).toEqual({
      scope: 'authorized_obligations',
      journeyId: journey.id,
      periods: [
        {
          ordinal: 1,
          status: 'pending',
          obligationCount: 1,
          fulfilledCount: 0,
          obligations: [{ obligationId: first.id, status: 'pending' }],
        },
      ],
    });
    const visibleObligations = () =>
      f
        .get(path + '/obligations', f.teacher.token)
        .query({ 'page[size]': 1 })
        .expect(200);
    expect((await visibleObligations()).body).toEqual({
      data: [first],
      page: { next: null },
    });
    await recognize(f, path, second);
    expect((await f.get(fulfillment, f.teacher.token).expect(200)).headers.etag).toBe(
      teacher.headers.etag
    );
    expect((await visibleObligations()).body).toEqual({
      data: [first],
      page: { next: null },
    });
    const studentView = await f.get(fulfillment, student.token).expect(200);
    expect(studentView.body.data.status).toBe('fulfilled');
    expect(
      studentView.body.data.periods.map(
        (period: { obligations: unknown[] }) => period.obligations
      )
    ).toEqual([
      [{ obligationId: first.id, status: 'fulfilled' }],
      [{ obligationId: second.id, status: 'fulfilled' }],
    ]);
  });

  it('applies an attendance-only historical policy without requiring a grade', async () => {
    const f = await academicRoutineFixture(createApplication, '10', undefined, '75');
    const { student, journey } = await f.enroll('Irene');
    const path = journeys + '/' + journey.id;
    const [obligation] = await obligations(f, path);
    const lesson = (await f.get(f.lessonPath).expect(200)).body.data;
    const occurrence = await f
      .post(api + '/academic/occurrences', f.teacher.token)
      .send({
        lessonId: lesson.id,
        lessonVersion: lesson.version,
        meetingId: lesson.meetings[0].id,
        occurredOn: '2026-06-01',
        state: 'realized',
      })
      .expect(201);
    await f
      .post(api + '/attendance-occurrences', f.teacher.token)
      .send({
        lessonId: lesson.id,
        studentId: student.id,
        realizedOccurrenceId: occurrence.body.data.id,
        occurredOn: '2026-06-01',
        weekday: 'monday',
        startTime: '08:00',
        present: true,
      })
      .expect(201);
    const result = await f.get(path + '/results', student.token).expect(200);
    expect(result.body.data[0]).toMatchObject({
      gradePercent: null,
      attendancePercent: '100.00',
      status: 'approved',
    });
    const fulfillment = await f.get(path + '/fulfillment', student.token).expect(200);
    expect(fulfillment.body.data.periods[0].obligations).toEqual([
      { obligationId: obligation.id, status: 'fulfilled' },
    ]);
  });

  it('EDGE AC-R12-007-06: does not count an ended attempt without assessable required attendance', async () => {
    const f = await academicRoutineFixture(createApplication, '10', '70', '75');
    const evaluation = (
      await f
        .evaluation('Avaliação', '10', '2026-06-01', '2026-06-01T10:00:00-03:00')
        .expect(201)
    ).body.data;
    const { student, journey, attempt } = await f.enroll('Celia');
    const path = journeys + '/' + journey.id;
    const [first] = await obligations(f, path);
    await f
      .post(api + '/grades')
      .send({
        evaluationId: evaluation.id,
        studentId: student.id,
        attemptId: attempt.id,
        score: 9,
      })
      .expect(201);
    f.advance('2026-06-01T17:00:00Z');
    await f.withdraw(attempt.id).expect(200);
    const result = (await f.get(path + '/results').expect(200)).body.data[0];
    expect(result).toMatchObject({
      attendanceStatus: 'not_assessable',
      currentFinal: '9.00',
    });
    const fulfillment = await f.get(path + '/fulfillment').expect(200);
    expect(fulfillment.body.data.periods[0]).toMatchObject({
      status: 'pending',
      fulfilledCount: 0,
      obligations: [{ obligationId: first.id, status: 'pending' }],
    });
    f.advance('2026-06-02T17:00:00Z');
    const replacement = (
      await f
        .post(offerings)
        .send({ ...f.offerBody, cohort: 'Repetição com frequência' })
        .expect(201)
    ).body.data;
    const anotherTeacher = await f.person('Miguel', 'teacher');
    const lesson = (
      await f
        .post(api + '/lessons')
        .send({ ...f.lessonBody, name: 'Álgebra repetida', teacherId: anotherTeacher.id })
        .expect(201)
    ).body.data;
    await f
      .put(
        offerings + '/' + replacement.id + '/lessons/' + lesson.id,
        replacement.version
      )
      .send({
        lessonVersion: lesson.version,
        initialSchedule: {
          teacherId: anotherTeacher.id,
          durationMinutes: 60,
          meetings: [
            {
              weekday: 'monday',
              startMinute: 480,
              endMinute: 540,
              meetingId: lesson.meetings[0].id,
            },
          ],
        },
      })
      .expect(200);
    const linked = (await f.get(api + '/lessons/' + lesson.id).expect(200)).body.data;
    const currentJourney = (await f.get(path).expect(200)).body.data;
    const repeat = (
      await f
        .post(api + '/academic/attempts', student.token)
        .send({
          journeyId: journey.id,
          journeyVersion: currentJourney.version,
          lessonId: lesson.id,
          lessonVersion: linked.version,
          offeringId: replacement.id,
        })
        .expect(201)
    ).body.data;
    expect(repeat.obligationId).toBe(first.id);
    f.advance('2026-06-08T17:00:00Z');
    const newExam = (
      await f
        .post(api + '/evaluations', anotherTeacher.token)
        .send({
          lessonId: lesson.id,
          teacherId: anotherTeacher.id,
          type: 'Prova da repetição',
          assessedOn: '2026-06-08',
          applicationStatus: 'applied',
          appliedAt: '2026-06-08T10:00:00-03:00',
          maxScore: 10,
        })
        .expect(201)
    ).body.data;
    await f
      .post(api + '/grades')
      .send({
        evaluationId: newExam.id,
        studentId: student.id,
        attemptId: repeat.id,
        score: 8,
      })
      .expect(201);
    const scheduled = (await f.get(api + '/lessons/' + lesson.id).expect(200)).body.data;
    const occurrence = (
      await f
        .post(api + '/academic/occurrences', anotherTeacher.token)
        .send({
          lessonId: lesson.id,
          lessonVersion: scheduled.version,
          occurredOn: '2026-06-08',
          meetingId: scheduled.meetings[0].id,
          state: 'realized',
        })
        .expect(201)
    ).body.data;
    await f
      .post(api + '/attendance-occurrences', anotherTeacher.token)
      .send({
        lessonId: lesson.id,
        studentId: student.id,
        occurredOn: '2026-06-08',
        weekday: 'monday',
        startTime: '08:00',
        present: true,
        realizedOccurrenceId: occurrence.id,
      })
      .expect(201);
    const updated = (await f.get(path + '/fulfillment').expect(200)).body.data;
    expect(updated.periods[0]).toMatchObject({
      status: 'fulfilled',
      fulfilledCount: 1,
      obligations: [{ obligationId: first.id, status: 'fulfilled' }],
    });
    const historical = await f
      .get(path + '/results')
      .query({ attemptId: attempt.id })
      .expect(200);
    expect(historical.body.data).toEqual([result]);
    await f.get(path + '/fulfillment', f.teacher.token).expect(404);
    const visible = (await f.get(path + '/fulfillment', anotherTeacher.token).expect(200))
      .body.data;
    expect(visible.periods).toEqual([updated.periods[0]]);
  });

  it('PRD AC-R12-005-03: includes only obligations explicitly applied to the existing journey', async () => {
    const f = await academicRoutineFixture(createApplication, '10');
    const { journey, student } = await f.enroll('Marta');
    const path = journeys + '/' + journey.id;
    const original = await obligations(f, path);
    const newSubject = (
      await f
        .post(api + '/subjects')
        .send({
          name: 'Física',
          description: 'Outra disciplina',
          gradeCeiling: '10',
        })
        .expect(201)
    ).body.data;
    const curriculumPath = api + '/curricula/' + f.offer.curriculumId;
    const structure = (await f.get(curriculumPath + '/academic-structure').expect(200))
      .body.data;
    const added = { subjectId: newSubject.id, ordinal: 2 };
    const modified = await f
      .put(curriculumPath + '/academic-structure', structure.version)
      .send({
        shiftId: structure.shiftId,
        subjects: [
          ...original.map(({ subjectId, ordinal }) => ({ subjectId, ordinal })),
          added,
        ],
      })
      .expect(200);
    expect(await obligations(f, path)).toEqual(original);
    const current = (await f.get(path).expect(200)).body.data;
    const before = await f.get(path + '/fulfillment').expect(200);
    await f
      .post(curriculumPath + '/journey-additions')
      .set('If-Match', modified.headers.etag)
      .send({
        journeys: [{ resourceId: journey.id, version: current.version }],
        subjects: [added],
        reason,
      })
      .expect(201);
    const currentObligations = await obligations(f, path);
    const newObligation = currentObligations.find(
      row => row.subjectId === newSubject.id
    )!;
    const after = await f.get(path + '/fulfillment').expect(200);
    expect(after.headers.etag).not.toBe(before.headers.etag);
    expect(after.body.data.periods[1]).toMatchObject({
      ordinal: 2,
      obligationCount: 2,
      fulfilledCount: 0,
    });
    expect(after.body.data.periods[1].obligations).toContainEqual({
      obligationId: newObligation.id,
      status: 'pending',
    });

    const second = original[1];
    const secondOffering = (
      await f
        .post(offerings)
        .send({
          ...f.offerBody,
          ordinal: 2,
          cohort: 'Segundo período',
          startsOn: '2026-08-01',
          endsOn: '2026-12-31',
          calendar: { year: 2026, calendarPeriod: 2 },
        })
        .expect(201)
    ).body.data;
    const secondLesson = (
      await f
        .post(api + '/lessons')
        .send({
          ...f.lessonBody,
          name: 'Física aplicada',
          subjectId: second.subjectId,
          semester: 2,
          meetings: [{ weekday: 'tuesday', startTime: '08:00' }],
        })
        .expect(201)
    ).body.data;
    await f
      .put(
        offerings + '/' + secondOffering.id + '/lessons/' + secondLesson.id,
        secondOffering.version
      )
      .send({
        lessonVersion: secondLesson.version,
        initialSchedule: {
          teacherId: f.teacher.id,
          durationMinutes: 60,
          meetings: [
            {
              weekday: 'tuesday',
              startMinute: 480,
              endMinute: 540,
              meetingId: secondLesson.meetings[0].id,
            },
          ],
        },
      })
      .expect(200);
    const latestLesson = (await f.get(api + '/lessons/' + secondLesson.id).expect(200))
      .body.data;
    const latestJourney = (await f.get(path).expect(200)).body.data;
    await f
      .post(api + '/academic/attempts', student.token)
      .send({
        journeyId: journey.id,
        journeyVersion: latestJourney.version,
        lessonId: secondLesson.id,
        lessonVersion: latestLesson.version,
        offeringId: secondOffering.id,
      })
      .expect(201);

    const teacherPage = (after?: string) =>
      f
        .get(path + '/obligations', f.teacher.token)
        .query({ 'page[size]': 1, ...(after ? { 'page[after]': after } : {}) })
        .expect(200);
    const firstPage = await teacherPage();
    expect(firstPage.body.data).toEqual([original[0]]);
    expect(firstPage.body.page.next).toEqual(expect.any(String));
    const teacherBefore = await f.get(path + '/fulfillment', f.teacher.token).expect(200);
    await recognize(f, path, newObligation);
    expect((await teacherPage(firstPage.body.page.next)).body).toEqual({
      data: [second],
      page: { next: null },
    });
    expect(
      (await f.get(path + '/fulfillment', f.teacher.token).expect(200)).headers.etag
    ).toBe(teacherBefore.headers.etag);
  });
});
