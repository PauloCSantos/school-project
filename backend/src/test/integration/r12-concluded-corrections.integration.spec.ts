import { randomUUID } from 'crypto';
import { seedAcademicRole } from '../support/academic-identity';
import { MemoryAcademicReceiptRepository } from '@/modules/@shared/infraestructure/memory/operation-receipts.repository';
import { academicClosureFixture, academicRoutineFixture } from './academic-routine.fixture';

process.env.JWT_SECRET = 'concluded-corrections-test-secret';
process.env.ENVIRONMENT = 'development';
let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});
const reason = 'Conferência do registro original';

describe('R1.2 corrections through the composed HTTP API', () => {
  it('B02-FR008/015: preserves the recorded recovery target after correcting a closed grade', async () => {
    const f = await academicRoutineFixture(createApplication, '10', '70', undefined, 'replace_lowest');
    const { data: first } = (await f.evaluation('Primeira prova', '6', '2026-06-01').expect(201)).body;
    const { data: second } = (await f.evaluation('Segunda prova', '4', '2026-06-01').expect(201)).body;
    const { student, attempt, journey } = await f.enroll('Alice');
    const api = '/api/v1';
    const grade = (evaluationId: string, score: number) =>
      f.post(api + '/grades').send({ evaluationId, studentId: student.id, attemptId: attempt.id, score }).expect(201);
    await grade(first.id, 3);
    const { data: correctedGrade } = (await grade(second.id, 3)).body;
    const attemptPath = api + '/academic/attempts/' + attempt.id;
    const { data: currentAttempt } = (await f.get(attemptPath).expect(200)).body;
    const recovery = await f.post(api + '/academic/recoveries', f.teacher.token).send({
      attemptId: attempt.id,
      attemptVersion: currentAttempt.version,
      maximum: '100',
      score: '80',
      evaluationVersions: [first, second].map(row => ({ resourceId: row.id, version: row.version })),
    }).expect(201);
    expect(recovery.body.data).toMatchObject({
      targetEvaluationId: first.id,
      currentFinal: '7.80',
    });
    const { data: lesson } = (await f.get(f.lessonPath).expect(200)).body;
    const { data: occurrence } = (await f.post(api + '/academic/occurrences', f.teacher.token).send({
      lessonId: lesson.id,
      lessonVersion: lesson.version,
      occurredOn: '2026-06-01',
      meetingId: lesson.meetings[0].id,
      state: 'realized',
    }).expect(201)).body;
    await f.post(api + '/attendance-occurrences').send({
      lessonId: lesson.id,
      studentId: student.id,
      occurredOn: '2026-06-01',
      weekday: 'monday',
      startTime: '08:00',
      present: true,
      realizedOccurrenceId: occurrence.id,
    }).expect(201);
    const offering = api + '/academic/offerings/' + f.offer.id;
    const summary = await f.get(offering + '/pending-summary').expect(200);
    const closed = await f.post(offering + '/close').set('If-Match', summary.headers.etag).send({}).expect(200);
    await f.post(offering + '/corrections').set('If-Match', closed.headers.etag).send({
      reason,
      target: { kind: 'grade', gradeId: correctedGrade.id, version: correctedGrade.version, score: '1' },
    }).expect(201);
    const { data: results } = (await f.get(api + '/academic/journeys/' + journey.id + '/results').expect(200)).body;
    expect(results).toEqual([expect.objectContaining({
      attemptId: attempt.id,
      regularFinal: '4.00',
      currentFinal: '5.80',
      recoveryScore: '80',
    })]);
    const { data: history } = (await f.get(attemptPath + '/recoveries').expect(200)).body;
    expect(history).toEqual([
      expect.objectContaining({
        id: recovery.body.data.id,
        targetEvaluationId: first.id,
      }),
    ]);
  });

  it.each([
    { side: 'before', restored: '40' },
    { side: 'after', restored: '50' },
  ])(
    'restores the $side value from the first correction and retains the audit trail',
    async ({ side, restored }) => {
      const f = await academicRoutineFixture(createApplication, '100', '70');
      const { student, journey, attempt } = await f.enroll('Lia');
      const examination = (
        await f
          .evaluation('Prova', '100', '2026-06-01', '2026-06-01T10:00:00-03:00')
          .expect(201)
      ).body.data;
      const grade = (
        await f
          .post('/api/v1/grades')
          .send({
            evaluationId: examination.id,
            studentId: student.id,
            attemptId: attempt.id,
            score: 40,
          })
          .expect(201)
      ).body.data;
      const lesson = (await f.get(f.lessonPath).expect(200)).body.data;
      const occurrence = (await f.post('/api/v1/academic/occurrences', f.teacher.token).send({
        lessonId: lesson.id, lessonVersion: lesson.version, occurredOn: '2026-06-01',
        meetingId: lesson.meetings[0].id, state: 'realized',
      }).expect(201)).body.data;
      await f.post('/api/v1/attendance-occurrences').send({
        lessonId: lesson.id, studentId: student.id, occurredOn: '2026-06-01',
        weekday: 'monday', startTime: '08:00', present: true, realizedOccurrenceId: occurrence.id,
      }).expect(201);
      const path = '/api/v1/academic/offerings/' + f.offer.id;
      const overview = await f.get(path + '/pending-summary').expect(200);
      const closed = await f
        .post(path + '/close')
        .set('If-Match', overview.headers.etag)
        .expect(200);
      const corrections = path + '/corrections';
      const reversals = path + '/reversals';
      const correct = (tag: string, version: number, score: string, token = f.master) =>
        f
          .post(corrections, token)
          .set('If-Match', tag)
          .send({ reason, target: { kind: 'grade', gradeId: grade.id, version, score } });
      const first = await correct(closed.headers.etag, grade.version, '50').expect(201);
      const second = await correct(
        first.headers.etag,
        first.body.data.newVersion,
        '60'
      ).expect(201);
      expect(first.body.data).toMatchObject({ before: '40', after: '50' });
      expect(second.body.data).toMatchObject({ before: '50', after: '60' });
      const reasonForReversal = 'Conferência da nota publicada';
      const reverseBody = {
        reason: reasonForReversal,
        historicalCorrectionId: first.body.data.id,
        targetVersion: second.body.data.newVersion,
        valueSide: side,
      };
      const reverse = (token: string, key = randomUUID()) =>
        f
          .post(reversals, token, key)
          .set('If-Match', second.headers.etag)
          .send(reverseBody);

      const resultPath = '/api/v1/academic/journeys/' + journey.id + '/results';
      const before = await f.get(resultPath).query({ attemptId: attempt.id }).expect(200);
      const beforeOffering = await f.get(path).expect(200);
      const beforeHistory = await f.get(corrections).expect(200);
      await f.get(corrections, f.teacher.token).expect(403);
      await correct(
        second.headers.etag,
        second.body.data.newVersion,
        '70',
        f.teacher.token
      ).expect(403);
      await reverse(f.teacher.token).expect(403);

      const adminEmail = 'gestora@grading.example.test';
      const password = 'Password123!';
      await seedAcademicRole(f.app, f.schoolId, 'administrator', adminEmail, password);
      const login = await f
        .post('/api/v1/auth/sessions')
        .set('Origin', 'http://localhost:4200')
        .send({
          email: adminEmail,
          password,
          organizationId: f.schoolId,
          role: 'administrator',
        })
        .expect(201);
      const admin = login.body.accessToken as string;
      await f.get(corrections, admin).expect(200, beforeHistory.body);
      await f.app.database.write(async () => {
        const tenant = (await f.app.tenantRepository.find(f.schoolId))!;
        tenant.tenantUserRolesMap.get(adminEmail)![0].deactivate();
        await f.app.tenantRepository.update(f.schoolId, tenant);
      });
      await f.get(corrections, admin).expect(401);
      await correct(second.headers.etag, second.body.data.newVersion, '70', admin).expect(
        401
      );
      await reverse(admin).expect(401);

      const otherSchool = await f.post('/registerTenant')
        .send({
          email: 'master@grading.example.test', password, role: 'master', cnpj: '12345678000122',
        })
        .expect(201);
      const switched = await f.post('/api/v1/auth/sessions')
        .set('Origin', 'http://localhost:4200')
        .send({
          email: 'master@grading.example.test', password,
          organizationId: otherSchool.body.masterId, role: 'master',
        })
        .expect(201);
      const otherContext = switched.body.accessToken as string;
      await f.get(corrections, otherContext).expect(404);
      await correct(second.headers.etag, second.body.data.newVersion, '70', otherContext)
        .expect(404);
      await reverse(otherContext).expect(404);

      await f.get(path).expect(200, beforeOffering.body);
      await f.get(corrections).expect(200, beforeHistory.body);
      await f.get(resultPath).query({ attemptId: attempt.id }).expect(200, before.body);

      const key = randomUUID();
      const reverted = await reverse(f.master, key).expect(201);
      expect(reverted.body.data).toMatchObject({
        reversesId: first.body.data.id,
        before: '60',
        after: restored,
        reason: reasonForReversal,
        actorId: expect.any(String),
      });
      await f
        .get('/api/v1/operation-receipts')
        .set('Idempotency-Key', key)
        .query({ method: 'POST', path: reversals })
        .expect(200)
        .expect(response =>
          expect(response.body.data.result).toEqual(reverted.body.data)
        );
      await f.get('/api/v1/operation-receipts', otherContext)
        .set('Idempotency-Key', key)
        .query({ method: 'POST', path: reversals })
        .expect(404);
      const historyAfterReversal = await f.get(corrections).expect(200);
      expect(historyAfterReversal.body.data).toEqual([
        first.body.data, second.body.data, reverted.body.data,
      ]);
      for (const token of [student.token, f.teacher.token]) {
        const read = await f.get(resultPath, token).query({ attemptId: attempt.id }).expect(200);
        expect(read.body.data).toEqual([expect.objectContaining({
          attemptId: attempt.id, currentFinal: restored + '.00',
        })]);
        for (const field of ['actorId', 'reason', 'recordedAt', 'reversesId']) {
          expect(read.body.data[0]).not.toHaveProperty(field);
        }
      }
      expect((await f.get(path).expect(200)).body.data.state).toBe('concluded');
      for (const receipt of [first, reverted]) {
        await f.get(receipt.headers['operation-receipt']).expect(200);
      }
      await f.app.database.write(async () => {
        f.app.database.collection<Map<string, Map<string, unknown>>>('note.records', () => new Map())
          .get(f.schoolId)!.delete(grade.id);
      });
      await f.get(path).expect(200);
      for (const receipt of [first, reverted]) {
        await f.get(receipt.headers['operation-receipt']).expect(404).expect(response => {
          expect(response.body.error.code).toBe('RECEIPT_UNAVAILABLE');
        });
      }
      await f.get('/api/v1/operation-receipts').set('Idempotency-Key', key)
        .query({ method: 'POST', path: reversals }).expect(404);
    }
  );

  it('PRD AC-R12-015-01/04 and AC-R12-016-03: publishes versions, result, receipt, and validity atomically', async () => {
    const f = await academicClosureFixture(createApplication, '75');
    const { data: exam } = (await f.evaluation('Prova', '10', '2026-06-01').expect(201))
      .body;
    const alice = await f.enroll('Alice');
    const bob = await f.enroll('Bruno');
    const other = (
      await f
        .post('/api/v1/academic/offerings')
        .send({ ...f.offerBody, cohort: 'B' })
        .expect(201)
    ).body.data;
    await f.associate(other.id);
    const readOther = () => f.get('/api/v1/academic/offerings/' + other.id).expect(200);
    const occurrence = await f.declare('2026-06-01');
    const { data: mark } = (await f.mark(occurrence, alice.student.id, true).expect(201))
      .body;
    await f.mark(occurrence, bob.student.id, true).expect(201);
    const { data: grade } = (await f.grade(exam.id, alice, 9).expect(201)).body;
    await f.grade(exam.id, bob, 8).expect(201);
    const journey = '/api/v1/academic/journeys/' + alice.journey.id;
    const { data: obligations } = (await f.get(journey + '/obligations').expect(200))
      .body;
    const second = obligations.find((item: { ordinal: number }) => item.ordinal === 2);
    await f
      .post('/api/v1/academic/recognitions')
      .send({
        journeyId: alice.journey.id,
        journeyVersion: (await f.get(journey).expect(200)).body.data.version,
        obligationId: second.id,
        destinationCeiling: second.gradeCeiling,
        source: { institution: 'Escola de origem', reference: 'Registro acadêmico' },
        originResult: 'Aprovada',
        manualFinal: second.gradeCeiling,
        finalAttendancePercent: '90',
        reason,
      })
      .expect(201);
    const close = await f.close((await f.summary()).headers.etag).expect(200);
    const historyPath = f.path + '/corrections';
    const reversals = f.path + '/reversals';
    const history = () => f.get(historyPath).expect(200);
    const read = () => f.get(journey + '/fulfillment').expect(200);
    const confirm = (etag: string, key?: string, state = 'valid') =>
      f
        .post(journey + '/conclusions', f.master, key)
        .set('If-Match', etag)
        .send({ state, reason });
    const byGrade = (score: string, version: number) => ({
      reason,
      target: { kind: 'grade', gradeId: grade.id, version, score },
    });
    const write = (tag: string, body: unknown, key?: string, token = f.master) =>
      f
        .post(historyPath, token, key)
        .set('If-Match', tag)
        .send(body as object);
    await f.get(historyPath, f.teacher.token).expect(403);
    await f.get(historyPath, alice.student.token).expect(403);
    await write(
      close.headers.etag,
      byGrade('8', grade.version),
      undefined,
      f.teacher.token
    ).expect(403);

    const localResult = async (token: string) =>
      (await f.results(alice.journey.id, token)).body.data.find(
        (row: { attemptId?: string }) => row.attemptId === alice.attempt.id
      );
    const aliceBefore = await read();
    const bobBefore = await f.results(bob.journey.id);
    const first = await write(close.headers.etag, byGrade('8', grade.version)).expect(
      201
    );
    expect(first.body).toMatchObject({
      data: {
        targetKind: 'grade',
        before: '9',
        after: '8',
        previousVersion: grade.version,
      },
      meta: { version: close.body.meta.version + 1 },
    });
    const afterFirst = await read();
    expect(afterFirst.headers.etag).not.toBe(aliceBefore.headers.etag);
    expect(afterFirst.body.data.conclusionState).toBe('not_recorded');
    const staleKey = randomUUID();
    await confirm(aliceBefore.headers.etag, staleKey).expect(409);
    await f
      .get('/api/v1/operation-receipts')
      .set('Idempotency-Key', staleKey)
      .query({ method: 'POST', path: journey + '/conclusions' })
      .expect(404);
    await confirm(afterFirst.headers.etag).expect(201);

    const equal = await write(
      first.headers.etag,
      byGrade('7', first.body.data.newVersion)
    ).expect(201);
    expect((await read()).body.data.conclusionState).toBe('valid');
    const sameCriteria = await f.post(reversals).set('If-Match', equal.headers.etag).send({
      reason,
      historicalCorrectionId: equal.body.data.id,
      targetVersion: equal.body.data.newVersion,
      valueSide: 'before',
    }).expect(201);
    expect(sameCriteria.body.data).toMatchObject({ before: '7', after: '8' });
    const beforeFailure = await read();
    expect(beforeFailure.body.data.conclusionState).toBe('valid');
    const beforeHistory = await history();
    const fail = jest
      .spyOn(MemoryAcademicReceiptRepository.prototype, 'save')
      .mockImplementationOnce(() => {
        throw new Error('Synthetic receipt publication failure');
      });
    const key = randomUUID();
    const attendance = {
      reason,
      target: {
        kind: 'attendance',
        attendanceId: mark.id,
        version: mark.version,
        present: false,
      },
    };
    try {
      await write(sameCriteria.headers.etag, attendance, key).expect(500);
    } finally {
      fail.mockRestore();
    }
    expect((await read()).body).toEqual(beforeFailure.body);
    expect((await history()).body).toEqual(beforeHistory.body);
    expect(await localResult(alice.student.token)).toMatchObject({
      currentFinal: '8.00',
      attendancePercent: '100.00',
    });
    const latestOther = await readOther();
    const changed = await write(sameCriteria.headers.etag, attendance, key).expect(201);
    const updatedOther = await readOther();
    expect(updatedOther.body.data.state).toBe('open');
    expect(updatedOther.headers.etag).toBe(latestOther.headers.etag);
    const after = await read();
    expect(after.body.data).toMatchObject({
      status: 'unfulfilled',
      conclusionState: 'pending_verification',
    });
    await write(sameCriteria.headers.etag, attendance, key).expect(201, changed.body);
    await write(sameCriteria.headers.etag, attendance).expect(409);
    await f
      .get(changed.headers['operation-receipt'])
      .expect(200)
      .expect(response => expect(response.body.data.result).toEqual(changed.body.data));
    expect((await read()).headers.etag).toBe(after.headers.etag);
    expect((await f.results(bob.journey.id)).body).toEqual(bobBefore.body);

    const invalidDecision = await confirm(after.headers.etag, undefined, 'invalid').expect(201);
    expect((await read()).body.data.conclusionState).toBe('invalid');
    const correctionId = changed.body.data.id;
    const reversed = await f
      .post(reversals)
      .set('If-Match', changed.headers.etag)
      .send({
        reason,
        historicalCorrectionId: correctionId,
        targetVersion: changed.body.data.newVersion,
        valueSide: 'before',
      })
      .expect(201);
    expect(reversed.body.data).toMatchObject({
      reversesId: correctionId,
      before: false,
      after: true,
    });
    expect((await f.offering()).body.data.state).toBe('concluded');
    expect((await read()).body.data).toMatchObject({
      status: 'fulfilled',
      conclusionState: 'pending_verification',
    });
    const decisions = await f.get(journey + '/conclusions').expect(200);
    expect(decisions.body.data.slice(-2)).toEqual([
      invalidDecision.body.data,
      expect.objectContaining({ state: 'pending_verification',
        previousConclusionId: invalidDecision.body.data.id }),
    ]);
    expect((await history()).body.data).toHaveLength(5);
    for (const token of [f.teacher.token, alice.student.token]) {
      const result = await localResult(token);
      expect(result).toMatchObject({ currentFinal: '8.00', attendancePercent: '100.00' });
      for (const field of ['reason', 'actorId', 'recordedAt', 'reversesId'])
        expect(result).not.toHaveProperty(field);
    }
    const conflict = await Promise.all([
      write(reversed.headers.etag, byGrade('7', sameCriteria.body.data.newVersion)),
      write(reversed.headers.etag, byGrade('9', sameCriteria.body.data.newVersion)),
    ]);
    expect(conflict.map(response => response.status).sort()).toEqual([201, 409]);
    expect((await history()).body.data).toHaveLength(6);
  });
  it.each(['active', 'ended'] as const)(
    'REGRESSION AC-R12-015-04: isolates the mark from a shared offering with an %s attempt',
    async state => {
      const f = await academicClosureFixture(createApplication);
      const { data: exam } = (
        await f.evaluation('Avaliação futura', '10', '2026-06-08').expect(201)
      ).body;
      const alice = await f.enroll('Alice');
      const api = '/api/v1/academic';
      const curriculumId = await f.curriculumFor('Outro currículo');
      const { data: other } = (
        await f
          .post(api + '/offerings')
          .send({ ...f.offerBody, curriculumId, cohort: 'Outra turma' })
          .expect(201)
      ).body;
      await f.associate(other.id);
      const { data: journey } = (
        await f
          .post(api + '/journeys')
          .send({
            studentId: alice.student.id,
            curriculumId,
            enteredOn: '2026-01-01',
          })
          .expect(201)
      ).body;
      const { data: lesson } = (await f.get(f.lessonPath).expect(200)).body;
      const { data: secondAttempt } = (
        await f
          .post(api + '/attempts', alice.student.token)
          .send({
            journeyId: journey.id,
            journeyVersion: journey.version,
            lessonId: lesson.id,
            lessonVersion: lesson.version,
            offeringId: other.id,
          })
          .expect(201)
      ).body;

      const occurrence = await f.declare('2026-06-01');
      const { data: mark } = (await f.mark(occurrence, alice.student.id, true).expect(201))
        .body;
      await f.grade(exam.id, alice, 8).expect(201);
      if (state === 'ended') {
        f.advance('2026-06-01T17:00:00Z');
        await f.withdraw(secondAttempt.id).expect(200);
      }

      const otherPath = api + '/offerings/' + other.id;
      const correction = (path: string, tag: string, version: number) =>
        f
          .post(path + '/corrections')
          .set('If-Match', tag)
          .send({
            reason,
            target: { kind: 'attendance', attendanceId: mark.id, version, present: false },
          })
          .expect(201);
      const firstClose = await f.close((await f.summary()).headers.etag).expect(200);
      const beforeOther = await f.get(otherPath + '/pending-summary').expect(200);
      const first = await correction(f.path, firstClose.headers.etag, mark.version);
      const openOther = await f.get(otherPath + '/pending-summary').expect(200);
      expect(openOther.headers.etag).toBe(beforeOther.headers.etag);
      expect(openOther.body).toEqual(beforeOther.body);
      const sharedMark = await f.get(f.attendance + '/' + mark.id).expect(200);
      expect(sharedMark.body.data.present).toBe(true);
      expect((await f.results(journey.id)).body.data[0].attendancePercent).toBe('100.00');
      expect((await f.results(alice.journey.id)).body.data[0].attendancePercent).toBe('0.00');
      if (state === 'active') return;

      const secondSummary = await f.get(otherPath + '/pending-summary').expect(200);
      const secondClose = await f
        .post(otherPath + '/close')
        .set('If-Match', secondSummary.headers.etag)
        .send({})
        .expect(200);
      const second = await correction(
        otherPath,
        secondClose.headers.etag,
        first.body.data.newVersion
      );
      expect(second.body.data).toMatchObject({ before: true, after: false });
      await f
        .post(otherPath + '/reversals')
        .set('If-Match', second.headers.etag)
        .send({
          reason,
          historicalCorrectionId: second.body.data.id,
          targetVersion: second.body.data.newVersion,
          valueSide: 'before',
        })
        .expect(201);
      expect((await f.results(journey.id)).body.data[0].attendancePercent).toBe('100.00');
      expect((await f.results(alice.journey.id)).body.data[0].attendancePercent).toBe(
        '0.00'
      );
      const journeyPath = api + '/journeys/' + journey.id;
      const fulfillment = await f.get(journeyPath + '/fulfillment').expect(200);
      expect(fulfillment.body.data.conclusionState).toBe('not_recorded');
      const history = await f.get(journeyPath + '/conclusions').expect(200);
      expect(history.body.data).toEqual([]);
    }
  );
});
