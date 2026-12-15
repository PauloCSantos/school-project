import { randomUUID } from 'crypto';
import request from 'supertest';
import { MemoryAcademicStateRepository } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-state.repository';
import { academicRoutineFixture } from './academic-routine.fixture';

process.env.JWT_SECRET = 'academic-recognition-test-secret';
process.env.ENVIRONMENT = 'development';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const api = '/api/v1';
const attempts = api + '/academic/attempts';
const journeys = api + '/academic/journeys';
const offerings = api + '/academic/offerings';
const recoveries = api + '/academic/recoveries';
const recognitions = api + '/academic/recognitions';
const evaluations = api + '/evaluations';
const receiptLookup = api + '/operation-receipts';
const source = { institution: 'Escola de Origem', reference: 'Histórico 42' };
type Fixture = Awaited<ReturnType<typeof academicRoutineFixture>>;
type Versioned = { id: string; version: number };
type Obligation = { id: string; ordinal: number; gradeCeiling: string };

function versionOf(row: Versioned) {
  return { resourceId: row.id, version: row.version };
}

async function createJourney(f: Fixture, name: string, enteredOn: string) {
  const student = await f.person(name, 'student');
  const journey: Versioned = (
    await f
      .post(journeys)
      .send({ studentId: student.id, curriculumId: f.offer.curriculumId, enteredOn })
      .expect(201)
  ).body.data;
  const path = journeys + '/' + journey.id;
  const obligations: Obligation[] = (await f.get(path + '/obligations').expect(200)).body
    .data;
  return { student, journey, path, obligations };
}

async function partialFixture({
  ceiling = '100',
  maximum = '50',
  minimumGrade = '70',
  requireAttendance = true,
} = {}) {
  const participationFrom = '2026-05-01';
  const f = await academicRoutineFixture(
    createApplication,
    ceiling,
    minimumGrade,
    requireAttendance ? '75' : undefined,
    'replace_lowest'
  );
  const earlier: Versioned = (
    await f
      .evaluation('Prova anterior', maximum, '2026-04-06', '2026-04-06T10:00:00-03:00')
      .expect(201)
  ).body.data;
  const local: Versioned = (
    await f
      .evaluation('Prova local', maximum, '2026-06-01', '2026-06-01T10:00:00-03:00')
      .expect(201)
  ).body.data;
  const { student, journey, path, obligations } = await createJourney(
    f,
    'Ana',
    participationFrom
  );
  const lesson = (await f.get(f.lessonPath).expect(200)).body.data;
  const offering = (await f.get(offerings + '/' + f.offer.id).expect(200)).body.data;
  const participation = {
    participationFrom,
    localEvaluationIds: [local.id],
    coveredEvaluationIds: [earlier.id],
  };
  const attempt: Versioned = (
    await f
      .post(attempts)
      .send({
        journeyId: journey.id,
        journeyVersion: journey.version,
        lessonId: lesson.id,
        lessonVersion: lesson.version,
        offeringId: offering.id,
        offeringVersion: offering.version,
        obligationId: obligations[0].id,
        ...participation,
      })
      .expect(201)
  ).body.data;
  const attemptPath = attempts + '/' + attempt.id;
  const entryPath = attemptPath + '/entry-score';
  const entryHistory = attemptPath + '/entry-score-history';
  const entry = {
    source,
    score: '8',
    maximum: '10',
    coveredEvaluationIds: participation.coveredEvaluationIds,
    evaluationVersions: [versionOf(earlier)],
    reason: 'Trecho anterior confirmado',
  };
  const recovery = (attemptVersion: number, covered = earlier) => ({
    attemptId: attempt.id,
    attemptVersion,
    maximum: '100',
    score: '90',
    evaluationVersions: [versionOf(covered), versionOf(local)],
  });
  return {
    ...f,
    student,
    journey,
    path,
    earlier,
    local,
    attempt,
    attemptPath,
    entryPath,
    entryHistory,
    entry,
    recovery,
    participation,
    results: () => f.get(path + '/results', student.token).expect(200),
    recordGrade: (evaluationId: string, score: number) =>
      f.post(api + '/grades').send({
        evaluationId,
        studentId: student.id,
        attemptId: attempt.id,
        score,
      }),
  };
}

function fullRecognitionWrite(
  journey: Versioned,
  obligation: Obligation,
  manualFinal: string
) {
  return {
    journeyId: journey.id,
    journeyVersion: journey.version,
    obligationId: obligation.id,
    source,
    assessments: [
      { label: 'Primeira prova', score: '2', maximum: '5' },
      { label: 'Segunda prova', score: '3' },
      { label: 'Terceira prova', score: '4', maximum: '10' },
    ],
    manualFinal,
    destinationCeiling: obligation.gradeCeiling,
    reason: 'Equivalência integral aprovada',
  };
}

async function foreignManager(f: Fixture) {
  const http = () => request(f.app.http.getNativeServer());
  const email = 'foreign@recognition.example.test';
  const password = 'Password123!';
  const school = await http()
    .post('/registerTenant')
    .send({ email, password, role: 'master', cnpj: '98765432000199' })
    .expect(201);
  const session = await http()
    .post(api + '/auth/sessions')
    .set('Origin', 'http://localhost:4200')
    .send({ email, password, role: 'master', organizationId: school.body.masterId })
    .expect(201);
  return session.body.accessToken as string;
}

describe('R1.2 academic recognition through the HTTP composition', () => {
  // PRD — AC-R12-006-05, AC-R12-008-06, AC-R12-013-06
  it('confirms only prior coverage, preserves local grades and uses the full ceiling', async () => {
    const f = await partialFixture();
    await f.recordGrade(f.earlier.id, 30).expect(422);
    const grade = await f.recordGrade(f.local.id, 30).expect(201);
    expect((await f.results()).body.data[0]).toMatchObject({
      sourceKind: 'partial_entry',
      regularFinal: null,
      currentFinal: null,
      gradePercent: null,
      status: 'pending',
    });
    await f.post(recoveries).send(f.recovery(f.attempt.version)).expect(422);
    await f
      .put(f.entryPath, f.attempt.version)
      .send({
        ...f.entry,
        evaluationVersions: [{ ...versionOf(f.earlier), version: 99 }],
      })
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('VERSION_CONFLICT'));
    await f
      .put(f.entryPath, f.attempt.version)
      .send({
        ...f.entry,
        coveredEvaluationIds: [f.local.id],
        evaluationVersions: [versionOf(f.local)],
      })
      .expect(422);
    await f
      .put(f.entryPath, f.attempt.version)
      .send({ ...f.entry, score: '11' })
      .expect(422);
    await f.get(f.entryHistory).expect(200, { data: [], page: { next: null } });

    const key = randomUUID();
    const confirmed = await f
      .put(f.entryPath, f.attempt.version, key)
      .send(f.entry)
      .expect(200);
    expect(confirmed.body).toMatchObject({
      data: {
        version: 1,
        attemptId: f.attempt.id,
        coveredEvaluationIds: [f.earlier.id],
        source,
        score: '8',
        maximum: '10',
        recognizedPoints: '40.00',
      },
      meta: { version: f.attempt.version + 1 },
    });
    expect(confirmed.body.data).not.toHaveProperty('coveredEvaluations');
    expect(confirmed.headers.etag).toBe('"' + confirmed.body.meta.version + '"');
    await f
      .get(f.attemptPath)
      .expect(200)
      .expect('ETag', confirmed.headers.etag)
      .expect(response =>
        expect(response.body.data.version).toBe(confirmed.body.meta.version)
      );
    await f
      .get(receiptLookup)
      .set('Idempotency-Key', key)
      .query({ method: 'PUT', path: f.entryPath })
      .expect(200)
      .expect(response => expect(response.body.data.result).toEqual(confirmed.body.data));
    await f.get(confirmed.headers['operation-receipt'], f.student.token).expect(404);
    await f
      .put(f.entryPath, f.attempt.version, key)
      .send({ ...f.entry, score: '8.00', maximum: '10.0' })
      .expect(200, confirmed.body)
      .expect('ETag', confirmed.headers.etag);
    await f
      .put(f.entryPath, f.attempt.version, key)
      .send({ ...f.entry, score: '7' })
      .expect(409)
      .expect(response =>
        expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED')
      );
    await f
      .get(f.entryHistory)
      .expect(200, { data: [confirmed.body.data], page: { next: null } });
    for (const token of [f.teacher.token, f.student.token]) {
      await f.get(f.entryHistory, token).expect(403);
    }

    const evaluationPath = api + '/evaluations/' + f.earlier.id;
    const coveredEvaluation = (await f.get(evaluationPath).expect(200)).body;
    const resultsBeforeRemoval = (await f.results()).body;
    await f
      .remove(evaluationPath, coveredEvaluation.data.version)
      .expect(409)
      .expect(response =>
        expect(response.body.error.code).toBe('DEPENDENT_ACADEMIC_RECORDS')
      );
    await f.get(evaluationPath).expect(200, coveredEvaluation);
    expect((await f.results()).body).toEqual(resultsBeforeRemoval);
    await f.get(f.entryHistory).expect(200, {
      data: [confirmed.body.data],
      page: { next: null },
    });

    const [row] = resultsBeforeRemoval.data;
    expect(row).toMatchObject({
      sourceKind: 'partial_entry',
      regularFinal: '70.00',
      currentFinal: '70.00',
      gradePercent: '70.00',
      attendancePercent: null,
      attendanceStatus: 'pending',
      status: 'pending',
    });
    for (const field of [
      'source',
      'reason',
      'actorId',
      'recordedAt',
      'coveredEvaluations',
    ]) {
      expect(row).not.toHaveProperty(field);
    }
    await f
      .get(api + '/grades/' + grade.body.data.id)
      .expect(200)
      .expect(response => expect(response.body.data).toEqual(grade.body.data));
    await f
      .remove(f.attemptPath + '/participation', confirmed.body.meta.version)
      .expect(200);
    expect((await f.results()).body.data[0]).toMatchObject({
      sourceKind: 'partial_entry',
      regularFinal: '70.00',
      attendanceStatus: 'not_assessable',
      attendancePercent: null,
      realizedCount: 0,
    });

    // Seed a closed offering through its real in-memory repository. Closing is owned by FEAT-015.
    await f.app.database.write(async () => {
      const state = new MemoryAcademicStateRepository(f.app.database);
      const offering = state.findOffering(f.schoolId, f.offer.id)!;
      state.saveOffering(f.schoolId, { ...offering, state: 'concluded' });
    });
    await f
      .put(f.entryPath, confirmed.body.meta.version + 1)
      .send(f.entry)
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('OFFERING_CONCLUDED'));
    await f
      .put(f.entryPath, f.attempt.version, key)
      .send(f.entry)
      .expect(200, confirmed.body);
    await f.get(f.entryHistory).expect(200, {
      data: [confirmed.body.data],
      page: { next: null },
    });
  });

  it('rejects a local-period evaluation as prior coverage without changing participation', async () => {
    const f = await partialFixture({ maximum: '30' });
    const original = await f
      .put(f.entryPath, f.attempt.version)
      .send(f.entry)
      .expect(200);
    await f
      .put(f.attemptPath + '/participation', original.body.meta.version)
      .send({
        ...f.participation,
        coveredEvaluationIds: [f.local.id],
        localEvaluationIds: [f.earlier.id],
        reason: 'Reclassificar distribuição da tentativa',
      })
      .expect(422)
      .expect(response =>
        expect(response.body.error.code).toBe('INVALID_EVALUATION_COVERAGE')
      );
    const planned = (
      await f.evaluation('Prova planejada', '20', '2026-04-20').expect(201)
    ).body.data;
    await f
      .put(f.attemptPath + '/participation', original.body.meta.version)
      .send({
        ...f.participation,
        coveredEvaluationIds: [f.earlier.id, planned.id],
        reason: 'Tentar cobrir avaliação ainda não aplicada',
      })
      .expect(422)
      .expect(response =>
        expect(response.body.error.code).toBe('INVALID_EVALUATION_COVERAGE')
      );
    await f
      .get(f.attemptPath)
      .expect(200)
      .expect('ETag', original.headers.etag)
      .expect(response => {
        expect(response.body.data).toMatchObject({
          participationFrom: f.participation.participationFrom,
          coveredEvaluationIds: [f.earlier.id],
          localEvaluationIds: [f.local.id],
        });
      });
    await f
      .get(f.entryHistory)
      .expect(200, { data: [original.body.data], page: { next: null } });
  });

  // PRD — AC-R12-008-06; EDGE CASES — same-version publication and exact historical recovery.
  it('serializes recovery and entry revisions, preserving the historically covered maximum', async () => {
    const f = await partialFixture();
    await f.recordGrade(f.local.id, 45).expect(201);
    const original = await f
      .put(f.entryPath, f.attempt.version)
      .send(f.entry)
      .expect(200);
    const adjusted = await f
      .patch(evaluations + '/' + f.earlier.id, f.earlier.version)
      .send({ maxScore: 40 })
      .expect(200);
    const expected = original.body.meta.version;
    const recoveryKey = randomUUID();
    const revisionKey = randomUUID();
    const revision = {
      ...f.entry,
      evaluationVersions: [versionOf(adjusted.body.data)],
      reason: 'Confirmar documentação da origem',
    };
    const recovery = f.recovery(expected, adjusted.body.data);
    const outcomes = await Promise.all([
      f.post(recoveries, f.master, recoveryKey).send(recovery),
      f.put(f.entryPath, expected, revisionKey).send(revision),
    ]);
    expect(outcomes.map(row => row.status)).toEqual(
      outcomes[0].status === 201 ? [201, 409] : [409, 200]
    );
    const winner = outcomes.find(row => row.status < 300)!;
    const rejected = outcomes.find(row => row.status === 409)!;
    expect(winner.body.meta.version).toBe(expected + 1);
    expect(rejected.body.error.code).toBe('VERSION_CONFLICT');

    const recovered =
      winner.status === 201
        ? winner
        : await f
            .post(recoveries, f.master, recoveryKey)
            .send({ ...recovery, attemptVersion: expected + 1 })
            .expect(201);
    const revised =
      winner.status === 200
        ? winner
        : await f
            .put(f.entryPath, expected + 1, revisionKey)
            .send(revision)
            .expect(200);
    expect(recovered.body.data).toMatchObject({
      targetEvaluationId: f.earlier.id,
      convertedScore: '45.00',
      beforeFinal: '85.00',
      currentFinal: '90.00',
      applied: true,
    });
    expect(revised.body.data).toMatchObject({
      version: 2,
      recognizedPoints: '40.00',
    });
    expect(revised.body.data.id).not.toBe(original.body.data.id);
    await f
      .post(recoveries, f.master, recoveryKey)
      .send({
        ...recovery,
        attemptVersion: recovered.body.meta.version - 1,
      })
      .expect(201, recovered.body);
    await f.get(f.entryHistory).expect(200, {
      data: [original.body.data, revised.body.data],
      page: { next: null },
    });
    await f
      .get(f.attemptPath + '/recoveries')
      .expect(200, { data: [recovered.body.data], page: { next: null } });
    await f
      .get(f.attemptPath)
      .expect(200)
      .expect('ETag', '"' + (expected + 2) + '"');
    expect((await f.results()).body.data[0]).toMatchObject({
      sourceKind: 'partial_entry',
      regularFinal: '85.00',
      currentFinal: '90.00',
      gradePercent: '90.00',
    });

    const raisedLocal = await f
      .patch(evaluations + '/' + f.local.id, f.local.version)
      .send({ maxScore: 60 })
      .expect(200);
    const overflow = await f
      .put(f.entryPath, expected + 2)
      .send({ ...revision, score: '10' })
      .expect(200);
    expect(overflow.body.data.recognizedPoints).toBe('50.00');
    await f
      .post(recoveries)
      .send({
        ...recovery,
        attemptVersion: overflow.body.meta.version,
        evaluationVersions: [
          versionOf(adjusted.body.data),
          versionOf(raisedLocal.body.data),
        ],
      })
      .expect(422)
      .expect(response => expect(response.body.error.code).toBe('RECOVERY_INCOMPLETE'));
    expect((await f.results()).body.data[0]).toMatchObject({
      regularFinal: null,
      currentFinal: null,
      gradePercent: null,
      status: 'pending',
    });
  });

  it('keeps the published entry segment and local grade at the full ceiling', async () => {
    const f = await partialFixture();
    const entry = await f
      .put(f.entryPath, f.attempt.version)
      .send({ ...f.entry, score: '9.9988' })
      .expect(200);
    expect(entry.body.data.recognizedPoints).toBe('49.99');
    const earlier = await f
      .patch(evaluations + '/' + f.earlier.id, f.earlier.version)
      .send({ maxScore: 49.99 })
      .expect(200);
    const local = await f
      .patch(evaluations + '/' + f.local.id, f.local.version)
      .send({ maxScore: 50.01 })
      .expect(200);
    await f.recordGrade(f.local.id, 50.01).expect(201);

    const expected = {
      sourceKind: 'partial_entry',
      regularFinal: '100.00',
      currentFinal: '100.00',
      gradePercent: '100.00',
    };
    expect((await f.results()).body.data[0]).toMatchObject(expected);

    const currentAttempt = (await f.get(f.attemptPath).expect(200)).body.data;
    const recovered = await f
      .post(recoveries)
      .send({
        ...f.recovery(currentAttempt.version, earlier.body.data),
        evaluationVersions: [versionOf(earlier.body.data), versionOf(local.body.data)],
      })
      .expect(201);
    expect(recovered.body.data).toMatchObject({
      beforeFinal: '100.00',
      currentFinal: '100.00',
      applied: false,
    });
    expect((await f.results()).body.data[0]).toMatchObject(expected);
  });

  // PRD — AC-R12-008-05, AC-R12-013-01 through 06, AC-R12-018-01.
  it('rediscovers full recognitions with no offer or attempt and revises only current manual results', async () => {
    const f = await partialFixture();
    await f.recordGrade(f.local.id, 30).expect(201);
    await f.put(f.entryPath, f.attempt.version).send(f.entry).expect(200);
    const journey: Versioned = (await f.get(f.path).expect(200)).body.data;
    const obligations: Obligation[] = (await f.get(f.path + '/obligations').expect(200))
      .body.data;
    const another = await createJourney(f, 'Beatriz', '2026-05-01');
    const unrelated = await f
      .post(recognitions)
      .send(fullRecognitionWrite(another.journey, another.obligations[1], '5'))
      .expect(201);
    const first = await f
      .post(recognitions)
      .send(fullRecognitionWrite(journey, obligations[0], '81'))
      .expect(201);
    const key = randomUUID();
    const secondWrite = fullRecognitionWrite(
      { ...journey, version: journey.version + 1 },
      obligations[1],
      '9.995'
    );
    const second = await f
      .post(recognitions, f.master, key)
      .send(secondWrite)
      .expect(201);
    await f.post(recognitions, f.master, key).send(secondWrite).expect(201, second.body);
    const detail = recognitions + '/' + second.body.data.id;
    expect(second.body.data).toMatchObject({
      version: 1,
      journeyId: journey.id,
      obligationId: obligations[1].id,
      assessments: secondWrite.assessments,
      manualFinal: '10.00',
      policyId: f.policy.id,
    });
    expect(second.body.data).not.toHaveProperty('finalAttendancePercent');
    expect(second.headers.etag).toBe('"1"');
    await f
      .get(attempts)
      .query({ journeyId: journey.id })
      .expect(200)
      .expect(response =>
        expect(response.body.data.map((row: Versioned) => row.id)).toEqual([f.attempt.id])
      );

    const firstResults = (await f.results()).body.data;
    const released = firstResults.find(
      (row: { obligationId: string }) => row.obligationId === obligations[1].id
    );
    expect(released).toMatchObject({
      sourceKind: 'full_recognition',
      currentFinal: '10.00',
      gradePercent: '100.00',
      attendancePercent: null,
      attendanceStatus: 'pending',
      status: 'pending',
    });
    for (const field of [
      'attemptId',
      'realizedCount',
      'source',
      'assessments',
      'reason',
      'actorId',
      'recordedAt',
    ]) {
      expect(released).not.toHaveProperty(field);
    }
    expect(firstResults).toHaveLength(2);
    expect(
      firstResults.find(
        (row: { obligationId: string }) => row.obligationId === obligations[0].id
      )
    ).toMatchObject({ sourceKind: 'full_recognition', currentFinal: '81.00' });
    expect(
      (await f.get(f.path + '/results', f.teacher.token).expect(200)).body.data
    ).toEqual([
      expect.objectContaining({
        obligationId: obligations[0].id,
        sourceKind: 'partial_entry',
      }),
    ]);
    await f.get(f.path + '/results', another.student.token).expect(404);

    const freshSession = await request(f.app.http.getNativeServer())
      .post(api + '/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({
        email: 'master@grading.example.test',
        password: 'Password123!',
        role: 'master',
        organizationId: f.schoolId,
      })
      .expect(201);
    const management = freshSession.body.accessToken as string;
    const list = () =>
      f.get(recognitions, management).query({ journeyId: journey.id, 'page[size]': '1' });
    const page = await list().expect(200);
    const next = page.body.page.next as string;
    expect(next).toEqual(expect.any(String));
    const last = await list().query({ 'page[after]': next }).expect(200);
    expect(last.body.page.next).toBeNull();
    expect([...page.body.data, ...last.body.data]).toEqual(
      [first.body.data, second.body.data].sort((a, b) => a.id.localeCompare(b.id))
    );
    expect([...page.body.data, ...last.body.data]).not.toContainEqual(
      unrelated.body.data
    );
    await f.get(detail, management).expect(200, second.body).expect('ETag', '"1"');

    const outOfScope = await foreignManager(f);
    await f.get(recognitions, outOfScope).query({ journeyId: journey.id }).expect(404);
    await f.get(detail, outOfScope).expect(404);
    await f.get(detail + '/revisions', outOfScope).expect(404);
    for (const token of [f.student.token, f.teacher.token]) {
      await f.get(recognitions, token).query({ journeyId: journey.id }).expect(403);
      await f.get(detail, token).expect(403);
      await f.get(detail + '/revisions', token).expect(403);
    }

    const revisions = detail + '/revisions';
    const revision = {
      manualFinal: '9',
      finalAttendancePercent: '75',
      reason: 'Revisão dos documentos',
    };
    await f.post(revisions).set('If-Match', '"1"').send({ manualFinal: '9' }).expect(400);
    await f.post(revisions).set('If-Match', '"99"').send(revision).expect(409);
    await f
      .post(revisions)
      .set('If-Match', '"1"')
      .send({ ...revision, manualFinal: '10.01' })
      .expect(422);
    const reviseKey = randomUUID();
    const revised = await f
      .post(revisions, management, reviseKey)
      .set('If-Match', '"1"')
      .send(revision)
      .expect(201)
      .expect('ETag', '"2"');
    await f
      .post(revisions, management, reviseKey)
      .set('If-Match', '"1"')
      .send(revision)
      .expect(201, revised.body);
    expect(revised.body.data).toMatchObject({
      ...second.body.data,
      version: 2,
      manualFinal: '9.00',
      finalAttendancePercent: '75.00',
      reason: revision.reason,
    });
    await f.get(revisions, management).expect(200, {
      data: [second.body.data, revised.body.data],
      page: { next: null },
    });
    await list()
      .query({ 'page[after]': next })
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('CURSOR_STALE'));
    const live = (await f.results()).body.data;
    expect(
      live.find((row: { obligationId: string }) => row.obligationId === obligations[1].id)
    ).toMatchObject({
      currentFinal: '9.00',
      attendancePercent: '75.00',
      status: 'approved',
    });
    expect(
      live.find((row: { obligationId: string }) => row.obligationId === obligations[0].id)
    ).toMatchObject({ currentFinal: '81.00' });

    await f
      .post(revisions)
      .set('If-Match', '"2"')
      .send({ finalAttendancePercent: null, reason: 'Frequência sem comprovação' })
      .expect(201)
      .expect(response =>
        expect(response.body.data).not.toHaveProperty('finalAttendancePercent')
      );
    expect(
      (await f.results()).body.data.find(
        (row: { obligationId: string }) => row.obligationId === obligations[1].id
      )
    ).toMatchObject({
      attendancePercent: null,
      attendanceStatus: 'pending',
      status: 'pending',
    });
  });

  // PRD — AC-R12-018-01/02 with versioned HTTP and exact origin ratios.
  it('publishes the prior segment once at HALF_UP2 and maintains decimal replay equivalence', async () => {
    const f = await partialFixture({
      ceiling: '2',
      maximum: '1',
      minimumGrade: '45',
      requireAttendance: false,
    });
    await f.recordGrade(f.local.id, 0).expect(201);
    let version = f.attempt.version;
    for (const [score, expected, percentage] of [
      ['0.891', '0.89', '44.50'],
      ['0.894', '0.89', '44.50'],
      ['0.895', '0.90', '45.00'],
      ['0.899', '0.90', '45.00'],
      ['0.9', '0.90', '45.00'],
    ]) {
      const key = randomUUID();
      const input = { ...f.entry, maximum: '1', score };
      const result = await f.put(f.entryPath, version, key).send(input).expect(200);
      expect(result.body.data.score).toBe(score);
      expect(result.body.data.recognizedPoints).toBe(expected);
      expect((await f.results()).body.data[0]).toMatchObject({
        regularFinal: expected,
        currentFinal: expected,
        gradePercent: percentage,
        status: percentage === '45.00' ? 'approved' : 'failed',
      });
      if (score === '0.9')
        await f
          .put(f.entryPath, version, key)
          .send({ ...input, score: '0.90' })
          .expect(200, result.body);
      version = result.body.meta.version;
    }
    await f
      .get(f.entryHistory)
      .expect(200)
      .expect(response => expect(response.body.data).toHaveLength(5));
  });
});
