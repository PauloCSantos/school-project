import { randomUUID } from 'crypto';
import { MemoryAcademicStateRepository } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-state.repository';
import type { AcademicRecoveryMode } from '@/modules/evaluation-note-attendance-management/application/public';
import { academicRoutineFixture } from './academic-routine.fixture';

process.env.JWT_SECRET = 'academic-recovery-test-secret';
process.env.ENVIRONMENT = 'development';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const api = '/api/v1';
const recoveries = api + '/academic/recoveries';

async function setup(
  mode: AcademicRecoveryMode,
  maxima: readonly string[],
  scores: readonly number[],
  ceiling = '40',
  minimumGrade = '70',
  minimumAttendance?: string
) {
  const f = await academicRoutineFixture(
    createApplication,
    ceiling,
    minimumGrade,
    minimumAttendance,
    mode
  );
  const evaluations: { id: string; version: number }[] = [];
  for (const maximum of maxima) {
    const response = await f
      .evaluation(
        'Avaliação ' + (evaluations.length + 1),
        maximum,
        '2026-06-01',
        '2026-06-01T10:00:00-03:00'
      )
      .expect(201);
    evaluations.push(response.body.data);
  }
  const { attempt, student, journey } = await f.enroll('Ana');
  const attemptPath = api + '/academic/attempts/' + attempt.id;
  const resultPath = api + '/academic/journeys/' + journey.id + '/results';
  const recordGrade = (evaluationId: string, score: number) =>
    f
      .post(api + '/grades')
      .send({ evaluationId, studentId: student.id, attemptId: attempt.id, score })
      .expect(201);
  const gradeRows = [];
  for (const [index, score] of scores.entries()) {
    gradeRows.push((await recordGrade(evaluations[index].id, score)).body.data);
  }
  const body = {
    attemptId: attempt.id,
    attemptVersion: attempt.version as number,
    maximum: '100',
    score: '80',
    evaluationVersions: evaluations.map(row => ({
      resourceId: row.id,
      version: row.version,
    })),
  };
  return {
    ...f,
    student,
    attemptPath,
    resultPath,
    history: attemptPath + '/recoveries',
    body,
    gradeRows,
    recordGrade,
  };
}

describe('R1.2 academic recovery through the HTTP composition', () => {
  // PRD — AC-R12-012-01 through AC-R12-012-05
  it('converts the lowest proportion, preserves grades and attempts, and projects results by role', async () => {
    const f = await setup('replace_lowest', ['30', '10'], [15, 8]);
    const key = randomUUID();
    const created = await f
      .post(recoveries, f.teacher.token, key)
      .send(f.body)
      .expect(201);
    expect(created.body.data).toEqual({
      id: expect.any(String),
      version: 1,
      attemptId: f.body.attemptId,
      mode: 'replace_lowest',
      targetEvaluationId: f.body.evaluationVersions[0].resourceId,
      maximum: '100',
      score: '80',
      convertedScore: '24.00',
      beforeFinal: '23.00',
      currentFinal: '32.00',
      applied: true,
      createdAt: expect.any(String),
    });
    const version = f.body.attemptVersion + 1;
    expect(created.body.meta).toEqual({ version });
    expect(created.headers.etag).toBe('"' + version + '"');
    await f.get(f.attemptPath).expect(200).expect('ETag', created.headers.etag);

    await f
      .post(recoveries, f.teacher.token, key)
      .send({
        ...f.body,
        maximum: '100.00',
        score: '80.0',
        evaluationVersions: [...f.body.evaluationVersions].reverse(),
      })
      .expect(201, created.body);
    await f
      .post(recoveries, f.teacher.token, key)
      .send({ ...f.body, score: '79' })
      .expect(409)
      .expect(r => expect(r.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED'));
    await f
      .post(recoveries, f.teacher.token)
      .send(f.body)
      .expect(409)
      .expect(r => expect(r.body.error.code).toBe('VERSION_CONFLICT'));
    await f
      .get(created.headers['operation-receipt'], f.teacher.token)
      .expect(200)
      .expect(r => {
        expect(r.body.data.result).toEqual(created.body.data);
      });
    await f.get(created.headers['operation-receipt'], f.student.token).expect(404);

    for (const [offset, score] of ['49', '50', '80'].entries()) {
      await f
        .post(recoveries, f.teacher.token)
        .send({ ...f.body, attemptVersion: version + offset, score })
        .expect(201)
        .expect(r =>
          expect(r.body.data).toMatchObject({
            beforeFinal: '32.00',
            currentFinal: '32.00',
            applied: false,
          })
        );
    }
    for (const grade of f.gradeRows) {
      await f
        .get(api + '/grades/' + grade.id)
        .expect(200)
        .expect(r => expect(r.body.data).toEqual(grade));
    }
    for (const token of [f.master, f.teacher.token, f.student.token]) {
      await f
        .get(f.resultPath, token)
        .expect(200)
        .expect(r => {
          expect(r.body.data).toEqual([
            {
              journeyId: expect.any(String),
              obligationId: expect.any(String),
              attemptId: f.body.attemptId,
              sourceKind: 'local',
              ceiling: '40',
              regularFinal: '23.00',
              currentFinal: '32.00',
              recoveryScore: '80',
              gradePercent: '80.00',
              attendanceStatus: 'pending',
              attendancePercent: null,
              presentCount: 0,
              realizedCount: 0,
              status: 'approved',
            },
          ]);
        });
    }
    const page = (
      await f.get(f.history, f.teacher.token).query({ 'page[size]': '1' }).expect(200)
    ).body;
    expect(page.data).toEqual([created.body.data]);
    await f
      .get(f.history, f.teacher.token)
      .query({ 'page[after]': page.page.next, 'page[size]': '1' })
      .expect(200)
      .expect(r => expect(r.body.data[0].score).toBe('49'));
    await f.get(f.history, f.student.token).expect(403);
    await f.post(recoveries, f.student.token).send(f.body).expect(403);
    const unrelated = await f.person('Renato', 'teacher');
    await f.get(f.history, unrelated.token).expect(404);
    await f.post(recoveries, unrelated.token, key).send(f.body).expect(404);
    const additional = await f
      .post(recoveries, f.teacher.token)
      .send({ ...f.body, attemptVersion: version + 3, score: '70' })
      .expect(201);
    await f
      .get(f.history, f.teacher.token)
      .query({ 'page[after]': page.page.next, 'page[size]': '1' })
      .expect(409)
      .expect(r => expect(r.body.error.code).toBe('CURSOR_STALE'));
    await f
      .remove(f.attemptPath + '/participation', additional.body.meta.version)
      .expect(200);
    await f.post(recoveries, f.teacher.token, key).send(f.body).expect(404);
    await f.get(created.headers['operation-receipt'], f.teacher.token).expect(404);
  });

  it('breaks equal proportions by the published final and serializes two distinct keys', async () => {
    const f = await setup('replace_lowest', ['10', '30'], [5, 15]);
    const tied = await f
      .post(recoveries)
      .send({ ...f.body, score: '50' })
      .expect(201);
    expect(tied.body.data).toMatchObject({
      targetEvaluationId: f.body.evaluationVersions.map(row => row.resourceId).sort()[0],
      currentFinal: '20.00',
      applied: false,
    });
    const input = { ...f.body, attemptVersion: tied.body.meta.version };
    const concurrent = await Promise.all([
      f.post(recoveries).send(input),
      f.post(recoveries).send(input),
    ]);
    expect(concurrent.map(r => r.status).sort()).toEqual([201, 409]);
    expect(concurrent.find(r => r.status === 201)?.body.data).toMatchObject({
      targetEvaluationId: f.body.evaluationVersions[1].resourceId,
      currentFinal: '29.00',
      applied: true,
    });
    await f
      .get(f.history)
      .expect(200)
      .expect(r => expect(r.body.data).toHaveLength(2));
  });

  // PRD — AC-R12-012-04, AC-R12-008-03 and AC-R12-018-01/02
  it('keeps regular grades, rounds exactly when replacing the final and compares published minima', async () => {
    const f = await setup('replace_final', ['10'], [0], '10', '100');
    const key = randomUUID();
    await f
      .post(recoveries, f.master, key)
      .send({ ...f.body, maximum: '10', score: '9.995' })
      .expect(201)
      .expect(r =>
        expect(r.body.data).toMatchObject({
          mode: 'replace_final',
          convertedScore: '10.00',
          beforeFinal: '0.00',
          currentFinal: '10.00',
          applied: true,
        })
      );
    await f
      .get(f.resultPath, f.student.token)
      .expect(200)
      .expect(r =>
        expect(r.body.data[0]).toMatchObject({
          regularFinal: '0.00',
          currentFinal: '10.00',
          gradePercent: '100.00',
          status: 'approved',
        })
      );
    await f
      .get(api + '/grades/' + f.gradeRows[0].id)
      .expect(200)
      .expect(r => expect(r.body.data).toEqual(f.gradeRows[0]));
  });

  it('keeps an equal original final and converts an improved recovery to the final scale', async () => {
    const f = await setup('replace_final', ['100'], [50], '100');
    const tied = await f
      .post(recoveries, f.teacher.token)
      .send({ ...f.body, score: '5', maximum: '10' })
      .expect(201);
    expect(tied.body.data).toMatchObject({
      beforeFinal: '50.00',
      convertedScore: '50.00',
      currentFinal: '50.00',
      applied: false,
    });
    const improved = await f
      .post(recoveries, f.teacher.token)
      .send({
        ...f.body,
        attemptVersion: tied.body.meta.version,
        score: '8',
        maximum: '10',
      })
      .expect(201);
    expect(improved.body.data).toMatchObject({
      beforeFinal: '50.00',
      convertedScore: '80.00',
      currentFinal: '80.00',
      applied: true,
    });
    await f
      .get(f.resultPath, f.student.token)
      .expect(200)
      .expect(response => {
        const [row] = response.body.data;
        expect(row).toMatchObject({
          regularFinal: '50.00',
          recoveryScore: '8',
          currentFinal: '80.00',
        });
        expect(row).not.toHaveProperty('mode');
        expect(row).not.toHaveProperty('targetEvaluationId');
      });
    await f
      .get(api + '/grades/' + f.gradeRows[0].id)
      .expect(200)
      .expect(response => expect(response.body.data).toEqual(f.gradeRows[0]));
  });

  it('publishes the exact two-thirds conversion at the destination precision', async () => {
    const f = await setup('replace_final', ['1'], [0], '1');
    await f
      .post(recoveries)
      .send({ ...f.body, score: '2', maximum: '3' })
      .expect(201)
      .expect(response =>
        expect(response.body.data).toMatchObject({
          convertedScore: '0.67',
          currentFinal: '0.67',
          applied: true,
        })
      );
    await f
      .get(f.resultPath, f.student.token)
      .expect(200)
      .expect(response =>
        expect(response.body.data[0]).toMatchObject({
          ceiling: '1',
          regularFinal: '0.00',
          recoveryScore: '2',
          currentFinal: '0.67',
        })
      );
  });

  it('lets the responsible teacher read only policies tied to visible offerings', async () => {
    const f = await academicRoutineFixture(createApplication, '10', '70', undefined, 'none');
    const policies = '/api/v1/academic/policies';
    const assigned = policies + '/' + f.policy.id;
    const other = await f.person('Bruno', 'teacher');
    const { data: unused } = (await f.post(policies).send({
      requireGrade: true, minimumGradePercent: '80', requireAttendance: false,
      recoveryMode: 'replace_final',
    }).expect(201)).body;

    await f.get(assigned, f.teacher.token).expect(200).expect(response => {
      expect(response.body.data).toMatchObject({ id: f.policy.id, recoveryMode: 'none' });
    });
    await f.get(assigned, other.token).expect(404);
    await f.get(policies + '/' + unused.id, f.teacher.token).expect(404);
    await f.get(policies, f.teacher.token).expect(403);
    await f.get(policies + '/current', f.teacher.token).expect(403);
  });

  it('denies recovery when the historical policy disables it', async () => {
    const f = await setup('none', ['40'], [10]);
    await f
      .post(api + '/academic/policies')
      .send({
        requireGrade: false,
        requireAttendance: false,
        recoveryMode: 'replace_final',
      })
      .expect(201);
    await f.post(recoveries).send(f.body).expect(422);
    await f
      .post(recoveries)
      .send({ ...f.body, manualFinal: '40' })
      .expect(400);
    await f.get(f.history).expect(200, { data: [], page: { next: null } });
    await f
      .get(f.attemptPath)
      .expect(200)
      .expect(r => expect(r.body.meta.version).toBe(f.body.attemptVersion));
  });

  // EDGE CASES — atomic preconditions, exhausted offerings and attendance pending
  it('rejects incomplete, stale and out-of-range input without a history, then locks new writes on conclusion', async () => {
    const f = await setup('replace_final', ['30', '10'], [20], '40', '70', '75');
    await f.post(recoveries).send(f.body).expect(422);
    await f
      .post(recoveries)
      .send({ ...f.body, evaluationVersions: [f.body.evaluationVersions[0]] })
      .expect(409);
    await f
      .post(recoveries)
      .send({ ...f.body, score: '100.01' })
      .expect(422);
    await f
      .post(recoveries)
      .send({ ...f.body, maximum: '0.00', score: '0' })
      .expect(422);
    await f.get(f.history).expect(200, { data: [], page: { next: null } });
    await f.recordGrade(f.body.evaluationVersions[1].resourceId, 5);
    const key = randomUUID();
    const result = await f.post(recoveries, f.master, key).send(f.body).expect(201);
    await f
      .get(f.resultPath)
      .expect(200)
      .expect(r => {
        expect(r.body.data[0]).toMatchObject({
          attendanceStatus: 'pending',
          attendancePercent: null,
          status: 'pending',
        });
      });
    await f.app.database.write(async () => {
      const db = new MemoryAcademicStateRepository(f.app.database);
      const current = db.findOffering(f.schoolId, f.offer.id)!;
      db.saveOffering(f.schoolId, { ...current, state: 'concluded' });
    });
    await f
      .post(recoveries)
      .send({ ...f.body, attemptVersion: result.body.meta.version })
      .expect(409)
      .expect(r => expect(r.body.error.code).toBe('OFFERING_CONCLUDED'));
    await f.post(recoveries, f.master, key).send(f.body).expect(201, result.body);
    await f
      .get(f.history)
      .expect(200)
      .expect(r => expect(r.body.data).toEqual([result.body.data]));
  });

  it('validates malformed input with the canonical error envelope and finds committed receipts by key', async () => {
    const f = await setup('replace_final', ['40'], [10]);
    await f
      .post(recoveries)
      .type('json')
      .send('{')
      .expect(400)
      .expect('Content-Type', /json/)
      .expect(r =>
        expect(r.body.error).toMatchObject({
          code: 'BAD_REQUEST',
          requestId: expect.any(String),
        })
      );
    for (const path of [
      api + '/academic/attempts/%AA/recoveries',
      api + '/academic/journeys/%AA/results',
    ]) {
      await f
        .get(path)
        .expect(400)
        .expect('Content-Type', /json/)
        .expect(r => expect(r.body.error.code).toBe('BAD_REQUEST'));
    }

    const key = randomUUID();
    const lookup = () =>
      f
        .get(api + '/operation-receipts')
        .set('Idempotency-Key', key)
        .query({ method: 'POST', path: recoveries });
    await lookup().expect(404);
    const created = await f.post(recoveries, f.master, key).send(f.body).expect(201);
    await lookup()
      .expect(200)
      .expect(r => expect(r.body.data.result).toEqual(created.body.data));
  });

  it('limits the write to the target offering when another offering shares its lesson', async () => {
    const f = await setup('replace_final', ['40'], [10]);
    const curriculumId = await f.curriculumFor('Outra oferta');
    const other = (
      await f
        .post(api + '/academic/offerings')
        .send({ ...f.offerBody, curriculumId, cohort: 'B' })
        .expect(201)
    ).body.data;
    await f.associate(other.id);
    const state = new MemoryAcademicStateRepository(f.app.database);
    await f.app.unitOfWork.write(async () => {
      const current = state.findOffering(f.schoolId, other.id)!;
      state.saveOffering(f.schoolId, { ...current, state: 'concluded' });
    });
    const otherPath = api + '/academic/offerings/' + other.id;
    const before = await f.get(otherPath).expect(200);
    await f.post(recoveries).send(f.body).expect(201);
    await f.get(otherPath).expect(200, before.body).expect('ETag', before.headers.etag);
  });

  it('preserves the ended-attempt classification when there are no realized encounters', async () => {
    const f = await setup('replace_final', ['40'], [20], '40', '70', '75');
    const ended = await f.withdraw(f.body.attemptId).expect(200);
    await f
      .post(recoveries)
      .send({ ...f.body, attemptVersion: ended.body.meta.version })
      .expect(201);
    await f
      .get(f.resultPath, f.student.token)
      .expect(200)
      .expect(r =>
        expect(r.body.data[0]).toMatchObject({
          currentFinal: '32.00',
          attendanceStatus: 'not_assessable',
          attendancePercent: null,
          realizedCount: 0,
          status: 'pending',
        })
      );
  });
});
