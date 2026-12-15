import { randomUUID } from 'crypto';
import { academicRoutineFixture } from './academic-routine.fixture';
import { MemoryAcademicStateRepository } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-state.repository';
import { MemoryAcademicResults } from '@/modules/evaluation-note-attendance-management/infrastructure/repositories/memory-repository/academic-results.repository';

process.env.JWT_SECRET = 'academic-grading-test-secret';
process.env.ENVIRONMENT = 'development';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const api = '/api/v1';
const policies = api + '/academic/policies';
const attempts = api + '/academic/attempts';
const journeys = api + '/academic/journeys';
const offerings = api + '/academic/offerings';
const evaluations = api + '/evaluations';
const grades = api + '/grades';
const quote = (version: number) => '"' + version + '"';

const requirementPath = (id: string) => attempts + '/' + id + '/evaluation-requirements';
const queryResults = (id: string) => journeys + '/' + id + '/results';
const gradeFields = (evaluationId: string, studentId: string, attemptId: string) => ({
  evaluationId,
  studentId,
  attemptId,
});

describe('R1.2 B01 academic grading across the HTTP composition', () => {
  it('accepts evaluation commands when shared offerings use equivalent decimal ceilings', async () => {
    const f = await academicRoutineFixture(createApplication, '100');
    const subjectPath = api + '/subjects/' + f.lessonBody.subjectId;
    const subject = (await f.get(subjectPath).expect(200)).body.data;
    await f
      .patch(subjectPath, subject.version)
      .send({ gradeCeiling: '100.00' })
      .expect(200);
    const curriculumId = await f.curriculumFor('Ciclo de teto equivalente');
    const second = (
      await f
        .post(offerings)
        .send({ ...f.offerBody, curriculumId, cohort: 'B' })
        .expect(201)
    ).body.data;
    await f.associate(second.id);
    const distribution = (await f.get(f.distribution).expect(200)).body.data;
    expect(distribution.offerings).toHaveLength(2);

    const evaluation = (
      await f.evaluation('Teto equivalente', '20', '2026-06-01').expect(201)
    ).body.data;
    const path = evaluations + '/' + evaluation.id;
    const revised = (
      await f
        .patch(path, evaluation.version)
        .send({ assessedOn: '2026-06-08' })
        .expect(200)
    ).body.data;
    expect(revised).toMatchObject({
      id: evaluation.id,
      type: evaluation.type,
      exactMaxScore: evaluation.exactMaxScore,
      applicationStatus: 'planned',
      assessedOn: '2026-06-08',
    });
    expect(revised).not.toHaveProperty('appliedAt');
    const deletion = await f.remove(path, revised.version).expect(204);
    const inactive = (await f.get(path).expect(200)).body.data;
    expect(inactive).toEqual({
      ...revised,
      state: 'inactive',
      version: revised.version + 1,
    });
    await f
      .get(deletion.headers['operation-receipt'])
      .expect(200)
      .expect(response => expect(response.body.data.result).toMatchObject(inactive));
  });

  it('classifies and paginates the exact ended attempt, supports authorized historical grading and keeps shared grades unique', async () => {
    const f = await academicRoutineFixture(createApplication, '100');
    const atBoundary = (
      await f
        .evaluation('No limite', '25', '2026-07-31', '2026-07-31T09:00:00-03:00')
        .expect(201)
    ).body.data;
    const recorded = (
      await f
        .evaluation('Zero', '25', '2026-06-30', '2026-06-30T22:30:00-03:00')
        .expect(201)
    ).body.data;
    const later = (await f.evaluation('Depois', '25', '2026-07-31').expect(201)).body
      .data;
    const initial = (await f.evaluation('Não aplicada', '25', '2026-07-07').expect(201))
      .body.data;
    const plannedPath = evaluations + '/' + initial.id;
    const planned = (
      await f
        .patch(plannedPath, initial.version)
        .send({ assessedOn: '2026-07-20' })
        .expect(200)
    ).body.data;
    expect(planned.applicationStatus).toBe('planned');
    expect(planned).not.toHaveProperty('appliedAt');
    const { student, attempt, journey, enrollIn } = await f.enroll('Ana');
    const path = requirementPath(attempt.id);
    await f.get(path, f.teacher.token).expect(200, { data: [], page: { next: null } });
    const recordedGrade = await f
      .post(grades)
      .send({ ...gradeFields(recorded.id, student.id, attempt.id), score: 0 })
      .expect(201);
    const recordedPath = evaluations + '/' + recorded.id;
    await f
      .remove(recordedPath, recorded.version)
      .expect(409)
      .expect(response =>
        expect(response.body.error.code).toBe('DEPENDENT_ACADEMIC_RECORDS')
      );
    await f
      .get(recordedPath)
      .expect(200)
      .expect(response => expect(response.body.data).toEqual(recorded));
    await f
      .get(grades + '/' + recordedGrade.body.data.id)
      .expect(200, recordedGrade.body);
    await f
      .post(grades)
      .send({ ...gradeFields(later.id, student.id, attempt.id), score: 10 })
      .expect(201);
    await f.withdraw(attempt.id).expect(200);
    await f
      .get(f.lessonPath)
      .expect(200)
      .expect(response =>
        expect(response.body.data.studentIds).not.toContain(student.id)
      );
    await f
      .get(attempts + '/' + attempt.id, student.token)
      .expect(200)
      .expect(response => expect(response.body.data).not.toHaveProperty('closure'));
    await f.get(path, f.teacher.token).expect(404);
    await f
      .remove(evaluations + '/' + atBoundary.id, atBoundary.version)
      .expect(409)
      .expect(response =>
        expect(response.body.error.code).toBe('DEPENDENT_ACADEMIC_RECORDS')
      );
    await f
      .get(path)
      .expect(200)
      .expect(response =>
        expect(response.body.data).toContainEqual({
          evaluationId: atBoundary.id,
          status: 'required_pending',
        })
      );

    f.advance('2026-07-31T15:00:00Z');
    await f
      .patch(evaluations + '/' + later.id, later.version)
      .send({
        applicationStatus: 'applied',
        assessedOn: '2026-07-31',
        appliedAt: '2026-07-31T10:00:00-03:00',
      })
      .expect(200);
    const statuses: Record<string, string> = {
      [atBoundary.id]: 'required_pending',
      [recorded.id]: 'required_recorded',
      [later.id]: 'exempt',
      [planned.id]: 'exempt',
    };
    const all = (await f.get(path, student.token).expect(200)).body.data;
    expect(all).toEqual(
      Object.keys(statuses)
        .sort()
        .map(evaluationId => ({
          evaluationId,
          status: statuses[evaluationId],
        }))
    );
    const first = (await f.get(path).query({ 'page[size]': '2' }).expect(200)).body;
    const second = (
      await f
        .get(path)
        .query({ 'page[size]': '2', 'page[after]': first.page.next })
        .expect(200)
    ).body;
    expect([...first.data, ...second.data]).toEqual(all);
    const rejected = f
      .post(grades)
      .send({ ...gradeFields(planned.id, student.id, attempt.id), score: 1 });
    await rejected.expect(422);
    await f
      .post(grades, f.teacher.token)
      .send({ ...gradeFields(atBoundary.id, student.id, attempt.id), score: 1 })
      .expect(404);
    const key = randomUUID();
    const command = () =>
      f
        .post(grades, f.master, key)
        .send({ ...gradeFields(atBoundary.id, student.id, attempt.id), score: 0 });
    const published = await command().expect(201);
    await command().expect(201, published.body);
    const receipt = await f.get(published.headers['operation-receipt']).expect(200);
    expect(receipt.body.data.result).toEqual(published.body.data);
    expect(published.body.data).toMatchObject({ attemptId: attempt.id, exactScore: '0' });
    await f
      .get(path)
      .query({ 'page[size]': '2', 'page[after]': first.page.next })
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('CURSOR_STALE'));
    const beforeInvalidApplication = (await f.get(path).expect(200)).body;
    for (const appliedAt of [
      '2026-07-07T09:00:00-00:00',
      '2026-07-08T01:00:00Z',
      '2026-07-07T09:00:00',
    ]) {
      await f
        .patch(plannedPath, planned.version)
        .send({
          applicationStatus: 'applied',
          assessedOn: '2026-07-07',
          appliedAt,
        })
        .expect(422);
    }
    await f
      .patch(plannedPath, planned.version)
      .send({
        applicationStatus: 'applied',
        assessedOn: '2026-07-31',
        appliedAt: '2026-07-31T15:00:01Z',
      })
      .expect(422);
    await f
      .get(plannedPath)
      .expect(200)
      .expect(response => expect(response.body.data).toEqual(planned));
    await f.get(path).expect(200, beforeInvalidApplication);

    const applied = await f
      .patch(plannedPath, planned.version)
      .send({
        applicationStatus: 'applied',
        assessedOn: '2026-07-31',
        appliedAt: '2026-07-31T08:59:59-03:00',
      })
      .expect(200);
    expect(applied.body.data).toMatchObject({
      id: planned.id,
      type: planned.type,
      exactMaxScore: planned.exactMaxScore,
      applicationStatus: 'applied',
      assessedOn: '2026-07-31',
    });
    await f
      .get(path)
      .expect(200)
      .expect(response =>
        expect(response.body.data).toContainEqual({
          evaluationId: planned.id,
          status: 'required_pending',
        })
      );
    await f
      .patch(evaluations + '/' + atBoundary.id, atBoundary.version)
      .send({
        applicationStatus: 'applied',
        assessedOn: '2026-07-31',
        appliedAt: '2026-07-31T10:00:00-03:00',
      })
      .expect(422);
    const unrelated = await f.person('Outra', 'student');
    await f.get(path, unrelated.token).expect(404);
    await f
      .post(grades)
      .send({ ...gradeFields(planned.id, unrelated.id, attempt.id), score: 1 })
      .expect(404);
    await f
      .post(grades)
      .send({ ...gradeFields(randomUUID(), student.id, attempt.id), score: 1 })
      .expect(404);
    await f
      .get(grades)
      .query({ evaluationId: later.id })
      .expect(200)
      .expect(response => {
        expect(response.body.data).toHaveLength(1);
        expect(response.body.data[0].exactScore).toBe('10');
      });
    const offering = (
      await f
        .post(offerings)
        .send({ ...f.offerBody, cohort: 'B' })
        .expect(201)
    ).body.data;
    await f.associate(offering.id);
    const journeyVersion = (await f.get(journeys + '/' + journey.id).expect(200)).body
      .data.version;
    const repeat = await enrollIn(offering.id, journeyVersion);
    await f
      .post(grades)
      .send({ ...gradeFields(atBoundary.id, student.id, repeat.id), score: 3 })
      .expect(409);
    await f
      .patch(grades + '/' + published.body.data.id, published.body.data.version)
      .send({ attemptId: repeat.id, score: 4 })
      .expect(422);
    await f.withdraw(repeat.id).expect(200);
    await f
      .get(requirementPath(repeat.id))
      .expect(200)
      .expect(response =>
        expect(response.body.data).toContainEqual({
          evaluationId: atBoundary.id,
          status: 'required_pending',
        })
      );
    await f.app.unitOfWork.write(async () => {
      new MemoryAcademicResults(f.app.database).saveGradeReference({
        organizationId: f.schoolId,
        obligationId: repeat.obligationId,
        studentId: student.id,
        evaluationId: atBoundary.id,
        gradeId: published.body.data.id,
      });
    });
    await f
      .get(requirementPath(repeat.id))
      .expect(200)
      .expect(response =>
        expect(response.body.data).toContainEqual({
          evaluationId: atBoundary.id,
          status: 'required_recorded',
        })
      );
    await f
      .get(grades)
      .query({ evaluationId: atBoundary.id })
      .expect(200)
      .expect(response => expect(response.body.data).toEqual([published.body.data]));
    const state = new MemoryAcademicStateRepository(f.app.database);
    await f.app.unitOfWork.write(async () => {
      const original = state.findOffering(f.schoolId, f.offer.id)!;
      state.saveOffering(f.schoolId, { ...original, state: 'concluded' });
    });
    const beforeClosedRefusal = (await f.get(path).expect(200)).body;
    await f
      .remove(plannedPath, applied.body.data.version)
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('OFFERING_CONCLUDED'));
    await f
      .get(plannedPath)
      .expect(200)
      .expect(response => expect(response.body.data).toEqual(applied.body.data));
    await f.get(path).expect(200, beforeClosedRefusal);
    await f
      .post(grades)
      .send({ ...gradeFields(planned.id, student.id, attempt.id), score: 1 })
      .expect(409);
    await command().expect(201, published.body);
  });

  it('keeps the numeric lexeme exact through create, correction, query, and published result', async () => {
    const f = await academicRoutineFixture(createApplication, '999999999999.99', '99');
    const evaluation = (
      await f
        .evaluation(
          'Prova de precisão',
          '999999999999.99',
          '2026-06-01',
          '2026-06-01T09:00:00-03:00'
        )
        .expect(201)
    ).body.data;
    expect(evaluation.exactMaxScore).toBe('999999999999.99');
    await f
      .evaluation('Excesso de precisão', '999999999999.989', '2026-06-01')
      .expect(422)
      .expect(response => expect(response.body.error.code).toBe('DECIMAL_RANGE'));
    const { attempt, student, journey } = await f.enroll('Lia');
    const exact = '999999999999.894999999999';
    const body = JSON.stringify(gradeFields(evaluation.id, student.id, attempt.id)).slice(
      0,
      -1
    );
    const create = (lexeme: string, key: string = randomUUID()) =>
      f
        .post(grades, f.master, key)
        .type('json')
        .send(body + ',"score":' + lexeme + '}');
    for (const lexeme of ['1e-2', '-0', '12.0000000000001', '1000000000000']) {
      const key = randomUUID();
      await create(lexeme, key)
        .expect(422)
        .expect(response => expect(response.body.error.code).toBe('DECIMAL_RANGE'));
      await f
        .get(api + '/operation-receipts')
        .set('Idempotency-Key', key)
        .query({ method: 'POST', path: grades })
        .expect(404);
    }
    const grade = (await create(exact).expect(201)).body.data;
    expect(grade.exactScore).toBe(exact);
    const gradePath = grades + '/' + grade.id;
    const evaluationPath = evaluations + '/' + evaluation.id;
    await f
      .get(gradePath)
      .expect(200)
      .expect(response => expect(response.body.data).toEqual(grade));
    const result = () => f.get(queryResults(journey.id), student.token).expect(200);
    expect((await result()).body.data[0]).toMatchObject({
      regularFinal: '999999999999.89',
      currentFinal: '999999999999.89',
      gradePercent: '100.00',
    });
    const corrected = await f
      .patch(gradePath, grade.version)
      .send('{"attemptId":"' + attempt.id + '","score":0.895}')
      .expect(200);
    expect(corrected.body.data.exactScore).toBe('0.895');
    expect((await result()).body.data[0]).toMatchObject({
      currentFinal: '0.90',
      status: 'failed',
    });
    const restored = await f
      .patch(gradePath, corrected.body.data.version)
      .send('{"attemptId":"' + attempt.id + '","score":' + exact + '}')
      .expect(200);
    expect(restored.body.data.exactScore).toBe(exact);
    await f
      .patch(evaluationPath, evaluation.version)
      .send('{"maxScore":999999999999.989}')
      .expect(422)
      .expect(response => expect(response.body.error.code).toBe('DECIMAL_RANGE'));
    const key = randomUUID();
    const patchMax = () =>
      f
        .patch(evaluationPath, evaluation.version, key)
        .send('{"maxScore":999999999999.99}');
    const unchanged = await patchMax().expect(200);
    await patchMax().expect(200, unchanged.body);
    expect(unchanged.body.data.exactMaxScore).toBe('999999999999.99');
    const legacyLesson = (
      await f
        .post(api + '/lessons')
        .send({
          ...f.lessonBody,
          name: 'Aula legada',
          meetings: [{ weekday: 'tuesday', startTime: '08:00' }],
        })
        .expect(201)
    ).body.data;
    const legacyEvaluation = (
      await f
        .post(evaluations)
        .send({
          lessonId: legacyLesson.id,
          teacherId: f.teacher.id,
          type: 'Prova R1',
          maxScore: 8.5,
        })
        .expect(201)
    ).body.data;
    expect(legacyEvaluation.maxScore).toBe(8.5);
    expect(legacyEvaluation).not.toHaveProperty('exactMaxScore');
    await f
      .post(grades)
      .send({ evaluationId: legacyEvaluation.id, studentId: student.id, score: 0 })
      .expect(404);
    await f
      .get(api + '/lessons/' + legacyLesson.id + '/academic-distribution')
      .expect(200)
      .expect(response => expect(response.body.data.offerings).toEqual([]));
    const inactivated = await f.remove(gradePath, restored.body.data.version).expect(204);
    await f
      .get(inactivated.headers['operation-receipt'])
      .expect(200)
      .expect(response =>
        expect(response.body.data.result).toMatchObject({
          id: grade.id,
          attemptId: attempt.id,
          state: 'inactive',
          exactScore: exact,
        })
      );
    expect((await result()).body.data[0]).toMatchObject({
      currentFinal: null,
      gradePercent: null,
      status: 'pending',
    });
  });

  it('rescales both grades proportionally and refuses a batch based on the previous maximum', async () => {
    const f = await academicRoutineFixture(createApplication, '20');
    const date = '2026-06-01';
    const appliedAt = date + 'T10:00:00-03:00';
    const evaluation = (await f.evaluation('Prova', '20', date, appliedAt).expect(201))
      .body.data;
    const first = await f.enroll('Clara');
    const second = await f.enroll('Rita');
    const students = [first, second];
    const originalScores = [20, 15];
    const originals = [];
    for (const [index, { student, attempt }] of students.entries()) {
      const grade = await f
        .post(grades)
        .send({
          ...gradeFields(evaluation.id, student.id, attempt.id),
          score: originalScores[index],
        })
        .expect(201);
      originals.push(grade.body.data);
    }
    const before = (await f.get(f.distribution).expect(200)).body;
    const evaluationPath = evaluations + '/' + evaluation.id;
    await f.patch(evaluationPath, evaluation.version).send({ maxScore: 10 }).expect(200);
    const scaled = [];
    for (const [index, original] of originals.entries()) {
      const body = (await f.get(grades + '/' + original.id).expect(200)).body;
      expect(body.data).toMatchObject({
        id: original.id,
        evaluationId: original.evaluationId,
        studentId: original.studentId,
        version: original.version + 1,
        score: [10, 7.5][index],
      });
      scaled.push(body);
    }
    const afterScale = (await f.get(f.distribution).expect(200)).body;
    await f
      .post(evaluationPath + '/grade-batches', f.teacher.token)
      .set('If-Match', quote(evaluation.version))
      .send({
        lessonVersion: before.meta.version,
        offeringVersions: before.data.offerings.map(
          (row: { offeringId: string; version: number }) => ({
            resourceId: row.offeringId,
            version: row.version,
          })
        ),
        items: originals.map((grade, index) => ({
          studentId: grade.studentId,
          attemptId: students[index].attempt.id,
          score: '5',
          expected: { kind: 'existing', gradeId: grade.id, version: grade.version },
        })),
      })
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('VERSION_CONFLICT'));
    await f.get(f.distribution).expect(200, afterScale);
    for (const body of scaled) {
      await f.get(grades + '/' + body.data.id).expect(200, body);
    }

    const supplement = (
      await f.evaluation('Complementar', '10', date, appliedAt).expect(201)
    ).body.data;
    const additionalScores = [4, 3];
    const totals = ['14.00', '10.50'];
    for (const [index, { student, attempt, journey }] of students.entries()) {
      await f
        .post(grades)
        .send({
          ...gradeFields(supplement.id, student.id, attempt.id),
          score: additionalScores[index],
        })
        .expect(201);
      await f
        .get(queryResults(journey.id))
        .expect(200)
        .expect(response =>
          expect(response.body.data[0]).toMatchObject({
            attemptId: attempt.id,
            regularFinal: totals[index],
          })
        );
    }
  });

  it('replays atomic distribution and batch snapshots and uses historical policy criteria', async () => {
    const f = await academicRoutineFixture(createApplication, '100', '70');
    const a = (
      await f
        .evaluation('Primeira', '30', '2026-04-17', '2026-04-17T10:00:00-03:00')
        .expect(201)
    ).body.data;
    const b = (
      await f
        .evaluation('Segunda', '20', '2026-05-15', '2026-05-15T10:00:00-03:00')
        .expect(201)
    ).body.data;
    const c = (
      await f
        .evaluation('Terceira', '50', '2026-06-15', '2026-06-15T10:00:00-03:00')
        .expect(201)
    ).body.data;
    await f.evaluation('Excesso', '0.01', '2026-07-01').expect(422);
    const { attempt, student, journey } = await f.enroll('Eva');
    const second = await f.enroll('Rui');
    const before = (await f.get(f.distribution, f.teacher.token).expect(200)).body;
    expect(before.data).toMatchObject({
      gradeCeiling: '100',
      complete: true,
      regularMaximumTotal: '100.00',
      offerings: [{ offeringId: f.offer.id, minimumGradePercent: '70' }],
    });
    expect(before.data.offerings[0]).not.toHaveProperty('minimumAttendancePercent');
    const linkedPolicy = policies + '/' + f.policy.id;
    await f.get(linkedPolicy, f.teacher.token).expect(200).expect(response => {
      expect(response.body.data.id).toBe(f.policy.id);
    });
    const differentTeacher = await f.person('José', 'teacher');
    await f.get(linkedPolicy, differentTeacher.token).expect(404);
    await f.get(f.distribution, differentTeacher.token).expect(404);

    const batchPath = evaluations + '/' + a.id + '/grade-batches';
    const input = {
      lessonVersion: before.meta.version,
      offeringVersions: before.data.offerings.map(
        (row: { offeringId: string; version: number }) => ({
          resourceId: row.offeringId,
          version: row.version,
        })
      ),
      items: [
        {
          studentId: student.id,
          attemptId: attempt.id,
          score: '30',
          expected: { kind: 'absent' },
        },
        {
          studentId: second.student.id,
          attemptId: second.attempt.id,
          score: '0.895',
          expected: { kind: 'absent' },
        },
      ],
    };
    const batch = (
      payload: typeof input,
      key: string = randomUUID(),
      access = f.teacher.token
    ) => f.post(batchPath, access, key).set('If-Match', quote(a.version)).send(payload);
    await batch({
      ...input,
      items: [input.items[0], { ...input.items[1], score: '31' }],
    }).expect(422);
    await f
      .get(grades)
      .query({ evaluationId: a.id })
      .expect(200, { data: [], page: { next: null } });
    await batch({ ...input, items: [input.items[0], input.items[0]] }).expect(422);
    await batch(input, randomUUID(), student.token).expect(403);
    const keys = [randomUUID(), randomUUID()];
    const concurrent = await Promise.all(keys.map(key => batch(input, key)));
    expect(concurrent.map(response => response.status).sort()).toEqual([200, 409]);
    const winner = concurrent.findIndex(response => response.status === 200);
    const key = keys[winner];
    const published = concurrent[winner];
    expect(
      published.body.data.grades.map((grade: { exactScore: string }) => grade.exactScore)
    ).toEqual(['30', '0.895']);
    await batch(input, key)
      .expect(200, published.body)
      .expect('ETag', published.headers.etag);
    await batch(
      { ...input, items: [{ ...input.items[0], score: '29' }, input.items[1]] },
      key
    ).expect(409);
    await batch(input).expect(409);
    await f.get(published.headers['operation-receipt']).expect(404);
    await f
      .get(published.headers['operation-receipt'], f.teacher.token)
      .expect(200)
      .expect(response => expect(response.body.data.result).toEqual(published.body.data));
    for (const [evaluation, score] of [
      [b, 18],
      [c, 35],
    ] as const) {
      await f
        .post(grades)
        .send({ ...gradeFields(evaluation.id, student.id, attempt.id), score })
        .expect(201);
    }
    const result = () => f.get(queryResults(journey.id)).expect(200);
    expect((await result()).body.data[0]).toMatchObject({
      regularFinal: '83.00',
      gradePercent: '83.00',
      status: 'approved',
    });
    const current = (await f.get(f.distribution).expect(200)).body;
    const change = {
      offeringVersions: current.data.offerings.map(
        (row: { offeringId: string; version: number }) => ({
          resourceId: row.offeringId,
          version: row.version,
        })
      ),
      evaluations: current.data.evaluations.map(
        (row: { evaluationId: string; version: number; maximum: string }) => ({
          ...row,
          maximum:
            row.evaluationId === b.id
              ? '30'
              : row.evaluationId === c.id
                ? '40'
                : row.maximum,
        })
      ),
    };
    const editKey = randomUUID();
    const replace = () =>
      f.put(f.distribution, current.meta.version, editKey).send(change);
    const changed = await replace().expect(200);
    await replace().expect(200, changed.body).expect('ETag', changed.headers.etag);
    await f
      .get(changed.headers['operation-receipt'])
      .expect(200)
      .expect(response => expect(response.body.data.result).toEqual(changed.body.data));
    expect((await result()).body.data[0]).toMatchObject({
      regularFinal: '85.00',
      gradePercent: '85.00',
    });
    const policy = (
      await f
        .post(policies)
        .send({
          requireGrade: false,
          requireAttendance: true,
          minimumAttendancePercent: '75',
          recoveryMode: 'none',
        })
        .expect(201)
    ).body.data;
    const additionalCurriculum = await f.curriculumFor('Ciclo complementar');
    const parallelOffer = (
      await f
        .post(offerings)
        .send({ ...f.offerBody, curriculumId: additionalCurriculum, cohort: 'B' })
        .expect(201)
    ).body.data;
    expect(parallelOffer.policyId).toBe(policy.id);
    await f.associate(parallelOffer.id);
    const combined = (await f.get(f.distribution, f.teacher.token).expect(200)).body;
    expect(combined.data.offerings).toHaveLength(2);
    expect(combined.data.offerings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ offeringId: f.offer.id, minimumGradePercent: '70' }),
        expect.objectContaining({
          offeringId: parallelOffer.id,
          minimumAttendancePercent: '75',
        }),
      ])
    );
    expect(
      combined.data.offerings.find(
        (row: { offeringId: string }) => row.offeringId === parallelOffer.id
      )
    ).not.toHaveProperty('minimumGradePercent');
    expect((await result()).body.data[0]).toMatchObject({
      currentFinal: '85.00',
      status: 'approved',
    });
    await f
      .get(f.distribution, student.token)
      .expect(200)
      .expect(response =>
        expect(response.body.data.offerings).toEqual([
          expect.objectContaining({ offeringId: f.offer.id, minimumGradePercent: '70' }),
        ])
      );
    for (const evaluationId of [a.id, b.id]) {
      const { data } = (
        await f.get(grades).query({ evaluationId, studentId: student.id }).expect(200)
      ).body;
      const [grade] = data;
      await f
        .patch(grades + '/' + grade.id, grade.version)
        .send({ attemptId: attempt.id, score: 0.894 })
        .expect(200)
        .expect(response =>
          expect(response.body.data).toMatchObject({
            score: 0.89,
            exactScore: '0.894',
          })
        );
    }
    expect((await result()).body.data[0]).toMatchObject({
      regularFinal: '29.78',
      gradePercent: '29.78',
      status: 'failed',
    });

    const receiptPath = published.headers['operation-receipt'];
    const lookup = (token: string) => f.get(api + '/operation-receipts', token)
      .set('Idempotency-Key', key).query({ method: 'POST', path: batchPath });
    await lookup(differentTeacher.token).expect(404);
    await f.withdraw(second.attempt.id).expect(200);
    await f.get(attempts + '/' + attempt.id, f.teacher.token).expect(200);
    await f.get(attempts + '/' + second.attempt.id, f.teacher.token).expect(404);
    const gradesBeforeRefusal = await f.get(grades).query({ evaluationId: a.id }).expect(200);
    await f.get(receiptPath, f.teacher.token).expect(404);
    await lookup(f.teacher.token).expect(404).expect(response =>
      expect(response.body.error.code).toBe('RECEIPT_UNAVAILABLE')
    );
    await batch(input, key).expect(404);
    await f.get(grades).query({ evaluationId: a.id }).expect(200, gradesBeforeRefusal.body);

    await f.app.unitOfWork.write(async () => {
      const current = (await f.app.lessonRepository.find(f.schoolId, f.lesson.id))!;
      current.teacher = differentTeacher.id;
      await f.app.lessonRepository.update(f.schoolId, f.lesson.id, current);
    });
    await batch(input, key).expect(404);
    await f.get(published.headers['operation-receipt'], f.teacher.token).expect(404);
  });
});
