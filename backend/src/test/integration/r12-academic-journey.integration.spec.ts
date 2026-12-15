import { seedAcademicRole } from '../support/academic-identity';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { MemoryAcademicJourneyRepository } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-journey.repository';
import { MemoryAcademicStateRepository } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-state.repository';

process.env.JWT_SECRET = 'academic-journey-test-secret';
process.env.ENVIRONMENT = 'development';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const base = '/api/v1';
const journeys = base + '/academic/journeys';
const offers = base + '/academic/offerings';
const attempts = base + '/academic/attempts';
const shifts = base + '/academic/shifts';
const password = 'Password123!';
const etag = (version: number) => '"' + version + '"';
const structure = (id: string) => base + '/curricula/' + id + '/academic-structure';
const member = (subjectId: string, ordinal: number) => ({ subjectId, ordinal });
const participation = (participationFrom: string) => ({
  participationFrom,
  localEvaluationIds: [] as string[],
  coveredEvaluationIds: [] as string[],
});

describe('R1.2 academic journeys and enrollment attempts', () => {
  let app: ReturnType<typeof createApplication>;
  let schoolId: string;
  let bearer: string;
  let shiftId: string;
  let today: string;
  let time: string;

  const http = () => request(app.http.getNativeServer());
  const read = (path: string, access = bearer) =>
    http().get(path).auth(access, { type: 'bearer' });
  const publish = (
    path: string,
    body: object,
    {
      access = bearer,
      key = randomUUID() as string,
      version,
    }: {
      access?: string;
      key?: string;
      version?: number;
    } = {}
  ) => {
    const command = http()
      .post(path)
      .auth(access, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send(body);
    return version === undefined ? command : command.set('If-Match', etag(version));
  };
  const put = (path: string, body: object, version: number, access = bearer) =>
    http()
      .put(path)
      .auth(access, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .set('If-Match', etag(version))
      .send(body);
  const login = async (email: string, role: string, organizationId: string) =>
    (
      await http()
        .post(base + '/auth/sessions')
        .set('Origin', 'http://localhost:4200')
        .send({ email, password, role, organizationId })
        .expect(201)
    ).body.accessToken as string;
  const school = async (email: string, cnpj: string) => {
    const response = await http()
      .post('/registerTenant')
      .send({ email, password, role: 'master', cnpj })
      .expect(201);
    const id: string = response.body.masterId;
    return { id, access: await login(email, 'master', id) };
  };
  const person = async (name: string, role: 'student' | 'teacher' | 'administrator') => {
    const email = name + '@journey.example.test';
    const id = await seedAcademicRole(
      app,
      schoolId,
      role,
      email,
      password,
      name + ' Martins'
    );
    return { id, access: await login(email, role, schoolId) };
  };
  const subject = async (name: string) =>
    (
      await publish(base + '/subjects', {
        name,
        description: '',
        gradeCeiling: '10',
      }).expect(201)
    ).body.data.id as string;
  const curriculum = async (name: string, subjects: ReturnType<typeof member>[]) => {
    const id = (
      await publish(base + '/curricula', {
        name,
        yearsToComplete: Math.ceil(Math.max(...subjects.map(row => row.ordinal)) / 2),
        subjectIds: [],
      }).expect(201)
    ).body.data.id as string;
    await put(structure(id), { shiftId, subjects }, 1).expect(200);
    return id;
  };
  const offer = async (
    curriculumId: string,
    ordinal: number,
    year: number,
    cohort = 'A'
  ) => {
    const firstPeriod = ordinal % 2 === 1;
    const startsOn = year + (firstPeriod ? '-02-01' : '-08-01');
    const endsOn = year + (firstPeriod ? '-07-31' : '-12-31');
    const response = await publish(offers, {
      curriculumId,
      ordinal,
      cohort,
      startsOn,
      endsOn,
      calendar: { year, calendarPeriod: firstPeriod ? 1 : 2 },
    }).expect(201);
    return { id: response.body.data.id as string, startsOn, endsOn };
  };
  const lesson = async (
    offeringId: string,
    subjectId: string,
    teacherId: string,
    semester: number,
    startMinute = 480,
    name = 'Álgebra aplicada'
  ) => {
    const startTime =
      String(Math.floor(startMinute / 60)).padStart(2, '0') +
      ':' +
      String(startMinute % 60).padStart(2, '0');
    const response = await publish(base + '/lessons', {
      name,
      subjectId,
      teacherId,
      durationMinutes: 60,
      semester,
      meetings: [{ weekday: 'monday', startTime }],
    }).expect(201);
    const id = response.body.data.id as string;
    const meetingId = response.body.data.meetings[0].id as string;
    await put(
      offers + '/' + offeringId + '/lessons/' + id,
      {
        lessonVersion: 1,
        initialSchedule: {
          teacherId,
          durationMinutes: 60,
          meetings: [
            { weekday: 'monday', startMinute, endMinute: startMinute + 60, meetingId },
          ],
        },
      },
      1
    ).expect(200);
    return id;
  };
  const createJourney = async (
    studentId: string,
    curriculumId: string,
    enteredOn: string
  ) =>
    (
      await publish(journeys, { studentId, curriculumId, enteredOn })
        .expect(201)
        .expect('ETag', '"1"')
    ).body.data;

  beforeEach(async () => {
    today = '2026-07-31';
    time = '12:00:00';
    app = createApplication({ clock: () => new Date(today + 'T' + time + 'Z') });
    const own = await school('master@journey.example.test', '12345678000111');
    schoolId = own.id;
    bearer = own.access;
    await publish(base + '/academic/policies', {
      requireGrade: false,
      requireAttendance: false,
      recoveryMode: 'none',
    }).expect(201);
    shiftId = (
      await publish(shifts, { name: 'Manhã', startMinute: 420, endMinute: 720 }).expect(
        201
      )
    ).body.data.id;
  });

  it('AC-R12-005-03/04 and AC-R12-006-01 preserve obligations across January/August, adjustments and explicit additions', async () => {
    const student = await person('Alice', 'student');
    const subjects = await Promise.all(
      Array.from({ length: 8 }, (_, index) => subject('Disciplina ' + (index + 1)))
    );
    const originalMapping = subjects
      .slice(0, 6)
      .map((id, index) => member(id, index + 1));
    const destination = await curriculum('Currículo histórico', originalMapping);
    const first = await createJourney(student.id, destination, '2026-07-31');
    const path = journeys + '/' + first.id;
    expect(first).toMatchObject({ baseOrdinal: 1, currentOrdinal: 1, enteredOn: today });
    const history = (await read(path + '/obligations', student.access).expect(200)).body
      .data;
    expect(history).toHaveLength(6);
    expect(history[0]).toMatchObject({
      subjectId: subjects[0],
      ordinal: 1,
      subjectName: 'Disciplina 1',
      gradeCeiling: '10',
    });
    for (const [date, ordinal] of [
      ['2026-08-01', 2],
      ['2026-12-31', 2],
      ['2027-01-01', 3],
    ] as const) {
      today = date;
      expect(
        (await read(path, student.access).expect(200)).body.data.currentOrdinal
      ).toBe(ordinal);
    }

    const input = {
      baseDate: today,
      baseOrdinal: 5,
      reason: 'Reenquadramento administrativo',
    };
    const key = randomUUID();
    const adjusted = await publish(path + '/adjustments', input, { version: 1, key })
      .expect(201)
      .expect('ETag', '"2"');
    await publish(path + '/adjustments', input, { version: 1, key }).expect(
      201,
      adjusted.body
    );
    await publish(path + '/adjustments', input, { version: 1 }).expect(409);
    const changes = (await read(path + '/adjustments').expect(200)).body.data;
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      ...input,
      beforeOrdinal: 1,
      beforeDate: '2026-07-31',
    });
    expect((await read(path + '/obligations').expect(200)).body.data).toEqual(history);

    const liveStructure = (await read(structure(destination)).expect(200)).body.data;
    const newer = await put(
      structure(destination),
      {
        shiftId,
        subjects: [...originalMapping, member(subjects[6], 5), member(subjects[7], 6)],
      },
      liveStructure.version
    ).expect(200);
    const targets = [{ resourceId: first.id, version: 2 }];
    const reason = 'Inclusão futura explícita';
    const additions = base + '/curricula/' + destination + '/journey-additions';
    await publish(
      additions,
      { journeys: targets, subjects: [member(subjects[6], 5)], reason },
      { version: newer.body.data.version }
    ).expect(422);
    expect((await read(path + '/obligations').expect(200)).body.data).toEqual(history);
    const additionKey = randomUUID();
    const addition = await publish(
      additions,
      { journeys: targets, subjects: [member(subjects[7], 6)], reason },
      { version: newer.body.data.version, key: additionKey }
    )
      .expect(201)
      .expect('Operation-Receipt', /operation-receipts/);
    for (const target of [
      { id: first.id, version: 2 },
      { ...targets[0], id: first.id },
    ]) {
      await publish(
        additions,
        { journeys: [target], subjects: [member(subjects[7], 6)], reason },
        { version: newer.body.data.version, key: additionKey }
      ).expect(400);
    }
    await publish(
      additions,
      { journeys: targets, subjects: [member(subjects[7], 6)], reason },
      { version: newer.body.data.version, key: additionKey }
    ).expect(201, addition.body);
    const after = (await read(path + '/obligations').expect(200)).body.data;
    expect(after).toHaveLength(7);
    expect(after).toEqual(expect.arrayContaining(history));
    expect(after).toContainEqual(
      expect.objectContaining({ subjectId: subjects[7], ordinal: 6 })
    );
    expect(after).not.toContainEqual(expect.objectContaining({ subjectId: subjects[6] }));

    // Completion belongs to FEAT-015. Prepare a concluded fixture in the real repository.
    const repository = new MemoryAcademicJourneyRepository(app.database);
    const stored = repository.listJourneys(schoolId).find(row => row.id === first.id)!;
    repository.saveJourney(schoolId, { ...stored, status: 'completed' });
    await publish(path + '/adjustments', input, { version: stored.version }).expect(409);
    expect((await read(path + '/obligations').expect(200)).body.data).toEqual(after);
  });

  it('FEAT-020 AC-003 uses the origin period and the exact destination obligation in August', async () => {
    today = '2026-08-03';
    const [student, teacher, alternate] = await Promise.all([
      person('Isa', 'student'),
      person('Leo', 'teacher'),
      person('Nina', 'teacher'),
    ]);
    const [intro, practice, calculus, physics, project, seminar, lab] = await Promise.all(
      [
        'Introdução',
        'Prática',
        'Cálculo',
        'Física',
        'Projeto',
        'Seminário',
        'Laboratório',
      ].map(subject)
    );
    const destination = await curriculum('Destino', [
      member(intro, 1),
      member(practice, 2),
      member(calculus, 3),
      member(physics, 3),
      member(project, 4),
      member(seminar, 5),
      member(await subject('Estágio'), 6),
    ]);
    const origin = await curriculum('Origem', [
      member(intro, 1),
      member(practice, 2),
      member(lab, 2),
      member(project, 3),
      member(calculus, 4),
    ]);
    const second = await offer(origin, 2, 2026);
    const fourth = await offer(origin, 4, 2026);
    const odd = await offer(origin, 3, 2026);
    const older = await offer(origin, 4, 2025);
    const practiceLesson = await lesson(
      second.id,
      practice,
      teacher.id,
      2,
      540,
      'Prática'
    );
    const calculusLesson = await lesson(
      fourth.id,
      calculus,
      teacher.id,
      2,
      480,
      'Cálculo'
    );
    const oddLesson = await lesson(odd.id, project, teacher.id, 1, 480, 'Projeto');
    const olderLesson = await lesson(
      older.id,
      calculus,
      teacher.id,
      2,
      480,
      'Cálculo anterior'
    );
    const journey = await createJourney(student.id, destination, '2024-08-01');
    const secondJourney = await createJourney(student.id, origin, '2024-08-01');
    expect(journey.currentOrdinal).toBe(5);
    const path = journeys + '/' + journey.id;
    const obligations = (await read(path + '/obligations', student.access).expect(200))
      .body.data as { id: string; subjectId: string; ordinal: number }[];
    const calculusObligation = obligations.find(row => row.subjectId === calculus)!;
    const physicsObligation = obligations.find(row => row.subjectId === physics)!;
    expect(calculusObligation.ordinal).toBe(3);
    expect(physicsObligation.ordinal).toBe(3);
    expect(obligations.find(row => row.subjectId === project)?.ordinal).toBe(4);
    const selection = async (
      target: { id: string; version: number },
      offeringId: string,
      lessonId: string
    ) => ({
      journeyId: target.id,
      journeyVersion: target.version,
      offeringId,
      lessonId,
      lessonVersion: (await read(base + '/lessons/' + lessonId).expect(200)).body.data
        .version as number,
    });
    const prior = await publish(
      attempts,
      await selection(journey, older.id, olderLesson),
      { access: student.access }
    ).expect(201);
    const catalog = path + '/eligible-lessons';
    const filters = { year: '2026', calendarPeriod: '2', 'page[size]': '1' };
    const page = (after?: string, journeyPath = path) =>
      read(journeyPath + '/eligible-lessons', student.access).query({
        ...filters,
        ...(after ? { 'page[after]': after } : {}),
      });
    const firstPage = (await page().expect(200)).body;
    const lastPage = (await page(firstPage.page.next).expect(200)).body;
    expect(lastPage.page.next).toBeNull();
    expect([...firstPage.data, ...lastPage.data]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          lessonId: practiceLesson,
          offeringId: second.id,
          offeringContext: expect.objectContaining({ ordinal: 2 }),
        }),
        expect.objectContaining({
          lessonId: calculusLesson,
          offeringId: fourth.id,
          offeringContext: expect.objectContaining({ ordinal: 4 }),
        }),
      ])
    );
    expect([...firstPage.data, ...lastPage.data]).not.toContainEqual(
      expect.objectContaining({ lessonId: oddLesson })
    );
    await page(firstPage.page.next, journeys + '/' + secondJourney.id).expect(400);

    const current = { id: journey.id, version: journey.version + 1 };
    const practiceSelection = await selection(current, second.id, practiceLesson);
    const conflictingOffer = await offer(origin, 2, 2026, 'B');
    const conflictingLesson = await lesson(
      conflictingOffer.id,
      lab,
      alternate.id,
      2,
      540,
      'Prática em outro percurso'
    );
    await publish(
      attempts,
      await selection(secondJourney, conflictingOffer.id, conflictingLesson),
      { access: student.access }
    ).expect(201);
    const journeyBefore = await read(path, student.access).expect(200);
    await publish(attempts, practiceSelection, { access: student.access })
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('ATTEMPT_NOT_ELIGIBLE'));
    await read(path, student.access).expect(200, journeyBefore.body);
    await read(attempts, student.access)
      .query({ journeyId: journey.id })
      .expect(200, { data: [prior.body.data], page: { next: null } });
    await page(firstPage.page.next)
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('CURSOR_STALE'));
    const restarted = await read(catalog, student.access).query(filters).expect(200);
    expect(restarted.body).toMatchObject({
      data: [{ lessonId: calculusLesson }],
      page: { next: null },
    });

    const enrolled = await publish(
      attempts,
      await selection(current, fourth.id, calculusLesson),
      { access: student.access }
    ).expect(201);
    expect(enrolled.body.data).toMatchObject({
      journeyId: journey.id,
      lessonId: calculusLesson,
      offeringId: fourth.id,
      originCurriculumId: origin,
      destinationCurriculumId: destination,
      obligationId: calculusObligation.id,
    });
    await read(offers + '/' + fourth.id)
      .expect(200)
      .expect(response => expect(response.body.data.ordinal).toBe(4));
    await read(path + '/obligations', student.access)
      .expect(200)
      .expect(response => expect(response.body.data).toEqual(obligations));
    await read(attempts + '/' + prior.body.data.id, student.access).expect(
      200,
      prior.body
    );
  });

  it('AC-R12-005-02 and AC-R12-006-02/03/04 authorize an unenrolled student catalog and retain attempts across offerings', async () => {
    const [student, other, teacher] = await Promise.all([
      person('Beatriz', 'student'),
      person('Carla', 'student'),
      person('Davi', 'teacher'),
    ]);
    const foreign = await school('outside@journey.example.test', '12345678000122');
    const [algebra, physics] = await Promise.all([subject('Álgebra'), subject('Física')]);
    const mapping = [member(algebra, 1), member(physics, 2)];
    const destination = await curriculum('Destino', mapping);
    const origin = await curriculum('Origem', mapping);
    const own = await offer(destination, 1, 2026);
    const external = await offer(origin, 1, 2026);
    const even = await offer(destination, 2, 2026);
    const firstLesson = await lesson(external.id, algebra, teacher.id, 1);
    const secondLesson = await lesson(
      own.id,
      algebra,
      teacher.id,
      1,
      540,
      'Álgebra seguinte'
    );
    const evenLesson = await lesson(even.id, physics, teacher.id, 2);
    const firstLessonVersion = (await read(base + '/lessons/' + firstLesson).expect(200))
      .body.data.version;
    await put(
      offers + '/' + own.id + '/lessons/' + firstLesson,
      { lessonVersion: firstLessonVersion },
      2
    ).expect(200);
    await read(base + '/lessons/' + firstLesson, student.access).expect(404);
    const journey = await createJourney(student.id, destination, '2026-01-01');
    const path = journeys + '/' + journey.id;
    await read(journeys)
      .query({ studentId: other.id })
      .expect(200, {
        data: [],
        page: { next: null },
      });
    for (const [access, studentId] of [
      [bearer, foreign.id],
      [student.access, other.id],
    ]) {
      await read(journeys, access)
        .query({ studentId, 'page[after]': 'invalid-cursor' })
        .expect(404);
    }
    const catalog = path + '/eligible-lessons';
    const query = { year: '2026', calendarPeriod: '1' };
    const expected = {
      offeringId: external.id,
      lessonId: firstLesson,
      lessonName: 'Álgebra aplicada',
      subjectId: algebra,
      subjectName: 'Álgebra',
      gradeCeiling: '10',
      lessonVersion: firstLessonVersion,
      offeringContext: { curriculumName: 'Origem', cohort: 'A', ordinal: 1 },
    };
    const eligible = (await read(catalog, student.access).query(query).expect(200)).body;
    expect(eligible.data).toHaveLength(3);
    expect(eligible.data).toContainEqual(expected);
    await read(offers + '/' + external.id, student.access).expect(404);
    expect(eligible.data).toContainEqual({
      ...expected,
      offeringId: own.id,
      offeringContext: { ...expected.offeringContext, curriculumName: 'Destino' },
    });
    expect(eligible.data.map((row: { lessonId: string }) => row.lessonId)).not.toContain(
      evenLesson
    );
    expect(
      (
        await read(catalog, student.access)
          .query({ ...query, calendarPeriod: '2' })
          .expect(200)
      ).body.data
    ).toEqual([expect.objectContaining({ offeringId: even.id, lessonId: evenLesson })]);
    const firstPage = (
      await read(catalog, student.access)
        .query({ ...query, 'page[size]': '2' })
        .expect(200)
    ).body;
    expect(typeof firstPage.page.next).toBe('string');
    const rest = (
      await read(catalog, student.access)
        .query({
          ...query,
          'page[size]': '2',
          'page[after]': firstPage.page.next,
        })
        .expect(200)
    ).body;
    expect([...firstPage.data, ...rest.data]).toEqual(eligible.data);
    for (const access of [other.access, foreign.access]) {
      const denial = await read(catalog, access)
        .query({ ...query, 'page[after]': 'invalid-cursor' })
        .expect(404);
      expect(denial.body).toEqual({
        error: expect.objectContaining({ code: 'NOT_FOUND' }),
      });
    }
    await read(catalog, teacher.access).query(query).expect(403);

    const obligation = (
      await read(path + '/obligations', student.access).expect(200)
    ).body.data.find((item: { subjectId: string }) => item.subjectId === algebra);
    const firstInput = {
      journeyId: journey.id,
      journeyVersion: 1,
      offeringId: external.id,
      offeringVersion: (await read(offers + '/' + external.id).expect(200)).body.data
        .version,
      lessonId: firstLesson,
      lessonVersion: expected.lessonVersion,
      obligationId: obligation.id,
      ...participation(external.startsOn),
    };
    const evaluation = await publish(base + '/evaluations', {
      lessonId: firstLesson,
      teacherId: teacher.id,
      type: 'Prova local',
      maxScore: 5,
      assessedOn: external.startsOn,
      applicationStatus: 'planned',
    }).expect(201);
    await read(base + '/evaluations', student.access)
      .query({ lessonId: firstLesson })
      .expect(200, { data: [], page: { next: null } });
    const selection = {
      journeyId: journey.id,
      journeyVersion: 1,
      offeringId: external.id,
      lessonId: firstLesson,
      lessonVersion: expected.lessonVersion,
    };
    await publish(
      attempts,
      { ...selection, studentId: student.id },
      { access: student.access }
    ).expect(400);
    const incomplete = { ...firstInput, participationFrom: undefined };
    await publish(attempts, incomplete).expect(400);
    await read(attempts, student.access)
      .query({ journeyId: journey.id })
      .expect(200, { data: [], page: { next: null } });
    await read(path, student.access).expect('ETag', '"1"');
    await publish(attempts, selection, { access: other.access }).expect(404);
    await publish(
      attempts,
      { ...selection, lessonVersion: selection.lessonVersion + 1 },
      { access: student.access }
    ).expect(409);
    await publish(attempts, selection).expect(403);
    const key = randomUUID();
    const recover = () =>
      read(base + '/operation-receipts', student.access)
        .set('Idempotency-Key', key)
        .query({ method: 'POST', path: attempts });
    await recover()
      .expect(404)
      .expect(response => expect(response.body.error.code).toBe('RECEIPT_UNAVAILABLE'));
    const first = await publish(attempts, selection, { access: student.access, key })
      .expect(201)
      .expect('ETag', '"1"');
    expect(first.body.data).toMatchObject({
      destinationCurriculumId: destination,
      originCurriculumId: origin,
      offeringId: external.id,
      lessonId: firstLesson,
      journeyId: journey.id,
      participationFrom: external.startsOn,
      participationTo: external.endsOn,
      localEvaluationIds: [evaluation.body.data.id],
      coveredEvaluationIds: [],
    });
    const visibleOfferings = (await read(offers, student.access).expect(200)).body.data;
    expect(visibleOfferings.map(({ id }: { id: string }) => id)).toEqual([external.id]);
    await read(offers + '/' + own.id, student.access).expect(404);
    await read(offers + '/' + own.id + '/lessons', student.access).expect(404);
    await read(offers + '/' + external.id + '/lessons', student.access)
      .expect(200)
      .expect(response =>
        expect(response.body.data).toEqual([
          expect.objectContaining({ offeringId: external.id, lessonId: firstLesson }),
        ])
      );
    await read(first.headers['operation-receipt'], student.access)
      .expect(200)
      .expect(response => expect(response.body.data.result).toEqual(first.body.data));
    await recover()
      .expect(200)
      .expect(response => expect(response.body.data.result).toEqual(first.body.data));
    await read(first.headers['operation-receipt'], other.access).expect(404);
    await publish(attempts, selection, { access: student.access, key }).expect(
      201,
      first.body
    );
    await publish(
      attempts,
      { ...selection, lessonId: secondLesson },
      { access: student.access, key }
    )
      .expect(409)
      .expect(response =>
        expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED')
      );
    await publish(attempts, selection, { access: student.access })
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('VERSION_CONFLICT'));
    const stale = await read(catalog, student.access)
      .query({
        ...query,
        'page[size]': '2',
        'page[after]': firstPage.page.next,
      })
      .expect(409);
    expect(stale.body.error.code).toBe('CURSOR_STALE');

    const second = await publish(
      attempts,
      {
        ...firstInput,
        journeyVersion: 2,
        offeringId: own.id,
        offeringVersion: (await read(offers + '/' + own.id).expect(200)).body.data
          .version,
        lessonId: secondLesson,
        lessonVersion: (await read(base + '/lessons/' + secondLesson).expect(200)).body
          .data.version,
      },
      { access: student.access }
    ).expect(201);
    expect(second.body.data.id).not.toBe(first.body.data.id);
    await read(offers + '/' + own.id + '/lessons', student.access)
      .expect(200)
      .expect(response =>
        expect(response.body.data).toEqual([
          expect.objectContaining({ offeringId: own.id, lessonId: secondLesson }),
        ])
      );
    const listed = (
      await read(attempts, student.access).query({ journeyId: journey.id }).expect(200)
    ).body.data;
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(expect.arrayContaining([first.body.data, second.body.data]));
    expect(
      (await read(attempts + '/' + first.body.data.id, student.access).expect(200)).body
    ).toEqual(first.body);
    expect((await read(path, student.access).expect(200)).body.data.curriculumId).toBe(
      destination
    );

    const currentOrigin = (await read(structure(origin)).expect(200)).body.data;
    const partialOrigin = await put(
      structure(origin),
      {
        shiftId,
        subjects: [member(algebra, 1)],
      },
      currentOrigin.version
    ).expect(200);
    expect(partialOrigin.body.data.readiness).toBe('partial');
    await recover()
      .expect(200)
      .expect('Cache-Control', 'no-store')
      .expect(response => expect(response.body.data.result).toEqual(first.body.data));
    const otherJourney = await createJourney(other.id, destination, '2026-01-01');
    const otherPath = journeys + '/' + otherJourney.id;
    const stillEligible = (
      await read(otherPath + '/eligible-lessons', other.access)
        .query(query)
        .expect(200)
    ).body.data;
    expect(stillEligible).toContainEqual(expect.objectContaining({ offeringId: own.id }));
    expect(stillEligible).not.toContainEqual(
      expect.objectContaining({ offeringId: external.id })
    );
    const otherObligations = (
      await read(otherPath + '/obligations', other.access).expect(200)
    ).body.data;
    await publish(
      attempts,
      {
        ...firstInput,
        journeyId: otherJourney.id,
        obligationId: otherObligations[0].id,
        offeringVersion: (await read(offers + '/' + external.id).expect(200)).body.data
          .version,
        lessonVersion: (await read(base + '/lessons/' + firstLesson).expect(200)).body
          .data.version,
      },
      { access: other.access }
    )
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('ATTEMPT_NOT_ELIGIBLE'));
    await read(attempts + '/' + first.body.data.id, student.access).expect(
      200,
      first.body
    );
    const shared = await publish(attempts, {
      ...firstInput,
      journeyVersion: 3,
      offeringId: own.id,
      offeringVersion: (await read(offers + '/' + own.id).expect(200)).body.data.version,
      lessonVersion: (await read(base + '/lessons/' + firstLesson).expect(200)).body.data
        .version,
      localEvaluationIds: [evaluation.body.data.id],
    }).expect(201);
    const withdraw = (attemptId: string, access = bearer) =>
      http()
        .delete(attempts + '/' + attemptId + '/participation')
        .auth(access, { type: 'bearer' })
        .set('Idempotency-Key', randomUUID())
        .set('If-Match', etag(1));
    const scheduledLesson = (await read(base + '/lessons/' + firstLesson).expect(200))
      .body.data;
    const occurredOn = '2026-07-27';
    const occurrence = (
      await publish(base + '/academic/occurrences', {
        lessonId: firstLesson,
        lessonVersion: scheduledLesson.version,
        occurredOn,
        meetingId: scheduledLesson.meetings[0].id,
        state: 'realized',
      }).expect(201)
    ).body.data;
    const roster = base + '/academic/occurrences/' + occurrence.id + '/roster';
    expect((await read(roster).expect(200)).body.data).toHaveLength(2);
    today = '2026-07-26';
    await withdraw(first.body.data.id, teacher.access).expect(403);
    await withdraw(first.body.data.id, foreign.access).expect(404);
    const lessonPath = base + '/lessons/' + firstLesson;
    await http()
      .delete(lessonPath + '/students/' + student.id)
      .auth(bearer, { type: 'bearer' })
      .set('If-Match', etag(scheduledLesson.version))
      .expect(422)
      .expect(response =>
        expect(response.body.error.code).toBe('ACADEMIC_MAPPING_REQUIRED')
      );
    await read(attempts + '/' + first.body.data.id, student.access).expect(
      200,
      first.body
    );
    await read(attempts + '/' + shared.body.data.id, student.access).expect(
      200,
      shared.body
    );
    const ended = await withdraw(first.body.data.id).expect(200).expect('ETag', '"2"');
    expect(ended.body.data).toMatchObject({
      id: first.body.data.id,
      state: 'ended',
      endedOn: today,
    });
    const originalReceipt = async () => {
      const expected = (response: request.Response) => {
        expect(response.body.data.result).toEqual(first.body.data);
        expect(response.body.data.result).not.toHaveProperty('closure');
      };
      await read(first.headers['operation-receipt'], student.access)
        .expect(200)
        .expect('Cache-Control', 'no-store')
        .expect(expected);
      await recover().expect(200).expect('Cache-Control', 'no-store').expect(expected);
    };
    await originalReceipt();
    await publish(attempts, selection, { access: student.access, key }).expect(
      201,
      first.body
    );
    await read(attempts + '/' + first.body.data.id, student.access).expect(
      200,
      ended.body
    );
    const gradeRows = () =>
      read(attempts, student.access).query({ journeyId: journey.id });
    const currentGrade = (await gradeRows().expect(200)).body.data;
    expect(
      currentGrade.filter(
        (row: { lessonId: string; state: string }) =>
          row.lessonId === firstLesson && row.state === 'active'
      )
    ).toEqual([shared.body.data]);
    expect((await read(roster).expect(200)).body.data).toEqual([
      { studentId: student.id, attemptId: shared.body.data.id, status: 'pending' },
    ]);
    const offeringVersions = () =>
      Promise.all(
        [external.id, own.id].map(
          async id =>
            (await read(offers + '/' + id).expect(200)).body.data.version as number
        )
      );
    const versionsBeforeMark = await offeringVersions();
    const mark = (
      await publish(
        base + '/attendance-occurrences',
        {
          lessonId: firstLesson,
          studentId: student.id,
          occurredOn,
          weekday: 'monday',
          startTime: scheduledLesson.meetings[0].startTime,
          present: true,
          realizedOccurrenceId: occurrence.id,
        },
        { access: teacher.access }
      ).expect(201)
    ).body.data;
    expect(await offeringVersions()).toEqual(
      versionsBeforeMark.map(version => version + 1)
    );
    expect((await read(roster).expect(200)).body.data).toEqual([
      {
        studentId: student.id,
        attemptId: shared.body.data.id,
        status: 'recorded',
        attendanceId: mark.id,
        attendanceVersion: mark.version,
        present: true,
      },
    ]);
    expect((await read(path + '/results').expect(200)).body.data).toContainEqual(
      expect.objectContaining({
        attemptId: shared.body.data.id,
        attendanceStatus: 'calculated',
        attendancePercent: '100.00',
        realizedCount: 1,
      })
    );
    await read(base + '/lessons/' + firstLesson, student.access).expect(200);
    await read(attempts + '/' + first.body.data.id, teacher.access).expect(404);
    await read(attempts, teacher.access)
      .query({ lessonId: firstLesson, offeringId: external.id })
      .expect(200, { data: [], page: { next: null } });
    await read(attempts, teacher.access)
      .query({ offeringId: external.id })
      .expect(200, { data: [], page: { next: null } });
    await read(attempts, teacher.access)
      .query({ lessonId: firstLesson, offeringId: own.id })
      .expect(200, { data: [shared.body.data], page: { next: null } });
    await read(attempts)
      .query({ lessonId: firstLesson, state: 'active' })
      .expect(200, {
        data: [shared.body.data],
        page: { next: null },
      });
    await withdraw(shared.body.data.id).expect(200);
    await read(attempts + '/' + shared.body.data.id, teacher.access).expect(404);
    await read(base + '/lessons/' + firstLesson, student.access).expect(404);
    await read(base + '/lessons/' + secondLesson, student.access).expect(200);
    await originalReceipt();
    const afterWithdrawal = (await gradeRows().expect(200)).body.data;
    expect(afterWithdrawal).toContainEqual(
      expect.objectContaining({
        id: first.body.data.id,
        obligationId: first.body.data.obligationId,
        offeringId: external.id,
        participationFrom: first.body.data.participationFrom,
        participationTo: first.body.data.participationTo,
        state: 'ended',
      })
    );
    expect(
      afterWithdrawal.filter((row: { state: string }) => row.state === 'active')
    ).toEqual([second.body.data]);
    await read(path + '/obligations', student.access)
      .expect(200)
      .expect(response =>
        expect(response.body.data).toContainEqual(
          expect.objectContaining({ id: first.body.data.obligationId })
        )
      );
    await read(path + '/results', student.access)
      .expect(200)
      .expect(response =>
        expect(response.body.data).toContainEqual(
          expect.objectContaining({
            attemptId: second.body.data.id,
            obligationId: first.body.data.obligationId,
          })
        )
      );
    await read(path + '/results', student.access)
      .query({ attemptId: first.body.data.id })
      .expect(200)
      .expect(response =>
        expect(response.body.data).toEqual([
          expect.objectContaining({
            attemptId: first.body.data.id,
            obligationId: first.body.data.obligationId,
          }),
        ])
      );
  });

  it('AC-R12-006-02/05 considers complete meeting intervals only after the current journey starts', async () => {
    const [student, previousTeacher, currentTeacher] = await Promise.all([
      person('Giovana', 'student'),
      person('Henrique', 'teacher'),
      person('Isabel', 'teacher'),
    ]);
    const [algebra, physics] = await Promise.all([subject('Álgebra'), subject('Física')]);
    const mapping = [member(algebra, 1), member(physics, 2)];
    const previous = await curriculum('Primeiro percurso', mapping);
    const current = await curriculum('Segundo percurso', mapping);
    const previousOffering = await offer(previous, 1, 2026);
    const currentOffering = await offer(current, 1, 2026);
    const previousLesson = await lesson(
      previousOffering.id,
      algebra,
      previousTeacher.id,
      1
    );
    const currentLesson = await lesson(currentOffering.id, algebra, currentTeacher.id, 1);
    const previousJourney = await createJourney(student.id, previous, '2026-01-01');
    const previousObligation = (
      await read(journeys + '/' + previousJourney.id + '/obligations').expect(200)
    ).body.data[0];
    const started = await publish(attempts, {
      journeyId: previousJourney.id,
      journeyVersion: previousJourney.version,
      offeringId: previousOffering.id,
      offeringVersion: 2,
      lessonId: previousLesson,
      lessonVersion: (await read(base + '/lessons/' + previousLesson).expect(200)).body
        .data.version,
      obligationId: previousObligation.id,
      ...participation(previousOffering.startsOn),
      participationTo: '2026-02-28',
    }).expect(201);
    const currentJourney = await createJourney(student.id, current, '2026-03-01');
    const catalog = (access = bearer) =>
      read(journeys + '/' + currentJourney.id + '/eligible-lessons', access).query({
        year: '2026',
        calendarPeriod: '1',
      });
    const candidate = expect.objectContaining({
      offeringId: currentOffering.id,
      lessonId: currentLesson,
    });
    expect((await catalog().expect(200)).body.data).toContainEqual(candidate);
    expect((await catalog(student.access).expect(200)).body.data).not.toContainEqual(
      candidate
    );

    await put(
      attempts + '/' + started.body.data.id + '/participation',
      {
        ...participation(previousOffering.startsOn),
        participationTo: '2026-03-02',
        reason: 'Estender participação anterior até o próximo encontro',
      },
      1
    ).expect(200);
    expect((await catalog().expect(200)).body.data).not.toContainEqual(candidate);
  });

  it.each([false, true])(
    'AC-R12-007-01/05 rejects legacy grade clashes (linked: %s)',
    async associated => {
      const [student, firstTeacher, secondTeacher] = await Promise.all([
        person('Helena', 'student'),
        person('Lino', 'teacher'),
        person('Marta', 'teacher'),
      ]);
      const [physics, algebra] = await Promise.all([
        subject('Física'),
        subject('Álgebra'),
      ]);
      const legacy = await curriculum('Grade histórica', [
        member(physics, 1),
        member(algebra, 2),
      ]);
      const destination = await curriculum('Percurso atual', [
        member(algebra, 1),
        member(physics, 2),
      ]);
      const candidateOffer = await offer(destination, 1, 2026);
      const occupied = (
        await publish(base + '/lessons', {
          name: 'Física já na grade',
          subjectId: physics,
          teacherId: firstTeacher.id,
          durationMinutes: 60,
          semester: 1,
          meetings: [{ weekday: 'monday', startTime: '08:00' }],
        }).expect(201)
      ).body.data;
      const grade = await publish(base + '/schedules', {
        studentId: student.id,
        curriculumId: legacy,
        lessonIds: [occupied.id],
      }).expect(201);
      if (associated) {
        const legacyOffer = await offer(legacy, 1, 2026);
        await put(
          offers + '/' + legacyOffer.id + '/lessons/' + occupied.id,
          {
            lessonVersion: occupied.version,
            initialSchedule: {
              teacherId: firstTeacher.id,
              durationMinutes: 60,
              meetings: [
                {
                  weekday: 'monday',
                  startMinute: 480,
                  endMinute: 540,
                  meetingId: occupied.meetings[0].id,
                },
              ],
            },
          },
          1
        ).expect(200);
      }
      expect(
        (await read(base + '/lessons/' + occupied.id).expect(200)).body.data.studentIds
      ).toEqual([]);
      const candidate = await lesson(candidateOffer.id, algebra, secondTeacher.id, 1);
      const journey = await createJourney(student.id, destination, '2026-01-01');
      await read(journeys + '/' + journey.id + '/eligible-lessons', student.access)
        .query({ year: '2026', calendarPeriod: '1' })
        .expect(200)
        .expect(response =>
          expect(response.body.data).not.toContainEqual(
            expect.objectContaining({
              lessonId: candidate,
              offeringId: candidateOffer.id,
            })
          )
        );
      const version = (await read(base + '/lessons/' + candidate).expect(200)).body.data
        .version;
      await publish(
        attempts,
        {
          journeyId: journey.id,
          journeyVersion: journey.version,
          offeringId: candidateOffer.id,
          lessonId: candidate,
          lessonVersion: version,
        },
        { access: student.access }
      )
        .expect(409)
        .expect(response =>
          expect(response.body.error.code).toBe('ATTEMPT_NOT_ELIGIBLE')
        );
      await read(attempts, student.access)
        .query({ journeyId: journey.id })
        .expect(200, { data: [], page: { next: null } });

      const schedulePath = base + '/lessons/' + candidate + '/academic-schedule';
      const moveMeeting = async (
        startMinute: number,
        lessonVersion: number,
        status: number
      ) => {
        const { body } = await read(offers + '/' + candidateOffer.id).expect(200);
        return put(
          schedulePath,
          {
            teacherId: secondTeacher.id,
            durationMinutes: 60,
            meetings: [{ weekday: 'monday', startMinute, endMinute: startMinute + 60 }],
            offeringVersions: [
              { resourceId: candidateOffer.id, version: body.data.version },
            ],
          },
          lessonVersion
        ).expect(status);
      };
      const moved = await moveMeeting(540, version, 200);
      await publish(
        attempts,
        {
          journeyId: journey.id,
          journeyVersion: journey.version,
          offeringId: candidateOffer.id,
          lessonId: candidate,
          lessonVersion: moved.body.data.version,
        },
        { access: student.access }
      ).expect(201);
      const optionsPath = base + '/academic/meeting-options';
      const filters = {
        teacherId: secondTeacher.id,
        durationMinutes: '60',
        offeringIds: candidateOffer.id,
        lessonId: candidate,
        'page[size]': '100',
      };
      let cursor: string | null = null;
      let adjacentAvailable = false;
      do {
        const response: request.Response = await read(optionsPath)
          .query({ ...filters, ...(cursor ? { 'page[after]': cursor } : {}) })
          .expect(200);
        const slots = response.body.data;
        expect(slots).not.toContainEqual(
          expect.objectContaining({ weekday: 'monday', startMinute: 480 })
        );
        adjacentAvailable = slots.some(
          (slot: { weekday: string; startMinute: number }) =>
            slot.weekday === 'monday' && slot.startMinute === 540
        );
        cursor = response.body.page.next;
      } while (cursor && !adjacentAvailable);
      expect(adjacentAvailable).toBe(true);

      const before = await read(schedulePath).expect(200);
      const rejected = await moveMeeting(480, before.body.data.version, 409);
      expect(rejected.body.error.code).toBe('SCHEDULE_CONFLICT');
      await read(schedulePath).expect(200, before.body);

      if (!associated) {
        await http()
          .patch(base + '/lessons/' + occupied.id)
          .auth(bearer, { type: 'bearer' })
          .set('Content-Type', 'application/merge-patch+json')
          .set('Idempotency-Key', randomUUID())
          .set('If-Match', etag(occupied.version))
          .send({ durationMinutes: 61 })
          .expect(409)
          .expect(response => expect(response.body.error.code).toBe('SCHEDULE_CONFLICT'));

        const oldMeeting = {
          id: randomUUID(),
          weekday: 'monday',
          startTime: '23:30',
        } as const;
        await app.database.write(async () => {
          const legacyLesson = (await app.lessonRepository.find(schoolId, occupied.id))!;
          legacyLesson.addMeeting(oldMeeting);
          await app.lessonRepository.update(schoolId, occupied.id, legacyLesson);
        });
        await read(optionsPath)
          .query(filters)
          .expect(200)
          .expect(response => {
            expect(response.body.data).toContainEqual(
              expect.objectContaining({ weekday: 'monday', startMinute: 540 })
            );
            expect(response.body.data).not.toContainEqual(
              expect.objectContaining({ weekday: 'monday', startMinute: 480 })
            );
          });
        const legacyLesson = await app.lessonRepository.find(schoolId, occupied.id);
        expect(legacyLesson?.meetings).toContainEqual(oldMeeting);
      }
      await read(base + '/schedules/' + grade.body.data.id).expect(200, grade.body);
    }
  );

  it('AC-R12-006-05 keeps partial participation explicit and leaves existing R1 schedules without inferred journeys', async () => {
    const [student, teacher] = await Promise.all([
      person('Elisa', 'student'),
      person('Felipe', 'teacher'),
    ]);
    const [algebra, physics] = await Promise.all([subject('Álgebra'), subject('Física')]);
    const destination = await curriculum('Currículo', [
      member(algebra, 1),
      member(physics, 2),
    ]);
    const schedule = await publish(base + '/schedules', {
      studentId: student.id,
      curriculumId: destination,
      lessonIds: [],
    }).expect(201);
    expect((await read(journeys, student.access).expect(200)).body).toEqual({
      data: [],
      page: { next: null },
    });
    const legacy = await read(
      base + '/schedules/' + schedule.body.data.id,
      student.access
    ).expect(200);
    expect(legacy.body).toEqual(schedule.body);
    const offering = await offer(destination, 1, 2026);
    const lessonId = await lesson(offering.id, algebra, teacher.id, 1);
    const createEvaluation = async (type: string, assessedOn: string) =>
      (
        await publish(
          base + '/evaluations',
          {
            lessonId,
            teacherId: teacher.id,
            type,
            maxScore: 5,
            assessedOn,
            applicationStatus: 'applied',
            appliedAt: assessedOn + 'T10:00:00-03:00',
          },
          { access: teacher.access }
        ).expect(201)
      ).body.data.id as string;
    const [prior, local] = await Promise.all([
      createEvaluation('Prova anterior', '2026-02-10'),
      createEvaluation('Prova local', '2026-05-10'),
    ]);
    const journey = await createJourney(student.id, destination, '2026-03-01');
    const obligationId = (
      await read(journeys + '/' + journey.id + '/obligations').expect(200)
    ).body.data[0].id;
    const partial = {
      journeyId: journey.id,
      journeyVersion: 1,
      offeringId: offering.id,
      offeringVersion: (await read(offers + '/' + offering.id).expect(200)).body.data
        .version,
      lessonId,
      lessonVersion: (await read(base + '/lessons/' + lessonId).expect(200)).body.data
        .version,
      obligationId,
      ...participation('2026-03-01'),
      localEvaluationIds: [local],
      coveredEvaluationIds: [prior],
    };
    const catalog = journeys + '/' + journey.id + '/eligible-lessons';
    const query = { year: '2026', calendarPeriod: '1' };
    await read(catalog, student.access)
      .query(query)
      .expect(200, {
        data: [],
        page: { next: null },
      });
    expect((await read(catalog).query(query).expect(200)).body.data).toHaveLength(1);
    await publish(
      attempts,
      {
        journeyId: journey.id,
        journeyVersion: 1,
        offeringId: offering.id,
        lessonId,
        lessonVersion: partial.lessonVersion,
      },
      { access: student.access }
    ).expect(409);
    await publish(attempts, partial, { access: student.access }).expect(403);
    await publish(attempts, partial, { access: teacher.access }).expect(403);
    for (const coveredEvaluationIds of [[randomUUID()], [local], []]) {
      await publish(attempts, { ...partial, coveredEvaluationIds }).expect(422);
    }
    await publish(attempts, {
      ...partial,
      localEvaluationIds: [prior],
      coveredEvaluationIds: [local],
    })
      .expect(422)
      .expect(response =>
        expect(response.body.error.code).toBe('INVALID_EVALUATION_COVERAGE')
      );
    expect((await read(journeys + '/' + journey.id).expect(200)).body.data.version).toBe(
      1
    );
    await read(base + '/lessons/' + lessonId, student.access).expect(404);
    await read(base + '/evaluations', student.access)
      .query({ lessonId })
      .expect(200, { data: [], page: { next: null } });
    const created = await publish(attempts, partial).expect(201);
    expect(created.body.data).toMatchObject({
      participationFrom: '2026-03-01',
      localEvaluationIds: [local],
      coveredEvaluationIds: [prior],
    });
    expect(created.body.data).not.toHaveProperty('grade');
    const scheduledLesson = (await read(base + '/lessons/' + lessonId).expect(200)).body
      .data;
    const occurrence = await publish(
      base + '/academic/occurrences',
      {
        lessonId,
        lessonVersion: scheduledLesson.version,
        occurredOn: '2026-03-09',
        meetingId: scheduledLesson.meetings[0].id,
        state: 'realized',
      },
      { access: teacher.access }
    ).expect(201);
    const attendance = await publish(
      base + '/attendance-occurrences',
      {
        lessonId,
        studentId: student.id,
        occurredOn: '2026-03-09',
        realizedOccurrenceId: occurrence.body.data.id,
        weekday: 'monday',
        startTime: '08:00',
        present: true,
      },
      { access: teacher.access }
    ).expect(201);
    const changes = {
      ...participation('2026-03-03'),
      participationTo: '2026-06-30',
      localEvaluationIds: [local],
      coveredEvaluationIds: [prior],
      reason: 'Ajuste de datas solicitado pela escola',
    };
    const path = attempts + '/' + created.body.data.id + '/participation';
    await put(path, changes, 1, student.access).expect(403);
    await put(path, changes, 1, teacher.access).expect(403);
    await put(path, { ...changes, participationFrom: '2026-03-10' }, 1)
      .expect(409)
      .expect(response =>
        expect(response.body.error.code).toBe('PARTICIPATION_HAS_RECORDS')
      );
    const updated = await put(path, changes, 1).expect(200).expect('ETag', '"2"');
    expect(updated.body.data).toEqual({
      ...created.body.data,
      version: 2,
      participationFrom: '2026-03-03',
      participationTo: '2026-06-30',
      localEvaluationIds: [local],
      coveredEvaluationIds: [prior],
    });
    await put(path, changes, 1).expect(409);
    const grade = await publish(
      base + '/grades',
      {
        evaluationId: local,
        studentId: student.id,
        score: 4,
        attemptId: created.body.data.id,
      },
      { access: teacher.access }
    ).expect(201);
    await read(journeys + '/' + journey.id + '/results', student.access)
      .expect(200)
      .expect(response =>
        expect(response.body.data).toEqual([
          expect.objectContaining({
            attemptId: created.body.data.id,
            sourceKind: 'partial_entry',
            regularFinal: null,
            currentFinal: null,
            gradePercent: null,
            status: 'pending',
          }),
        ])
      );

    const key = randomUUID();
    const end = (version: number, access = bearer, commandKey: string = key) =>
      http()
        .delete(path)
        .auth(access, { type: 'bearer' })
        .set('Idempotency-Key', commandKey)
        .set('If-Match', etag(version));
    const current = (
      await read(base + '/lessons/' + lessonId, teacher.access).expect(200)
    ).body.data;
    expect(current.studentIds).toEqual([student.id]);
    await end(1, teacher.access).expect(403);
    await end(1).expect(409);
    const foreign = await school('outside@journey.example.test', '12345678000122');
    await end(2, foreign.access).expect(404);
    const roster = {
      lessonId,
      offeringId: offering.id,
      studentId: student.id,
      state: 'active',
    };
    await read(attempts)
      .query(roster)
      .expect(200, { data: [updated.body.data], page: { next: null } });
    await read(attempts, teacher.access).query(roster).expect(403);
    const academicState = new MemoryAcademicStateRepository(app.database);
    const previous = academicState.findOffering(schoolId, offering.id)!;
    await app.unitOfWork.write(async () => {
      academicState.saveOffering(schoolId, { ...previous, state: 'concluded' });
    });
    await end(2)
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('OFFERING_CONCLUDED'));
    await read(attempts + '/' + created.body.data.id).expect(200, updated.body);
    await app.unitOfWork.write(async () =>
      academicState.saveOffering(schoolId, previous)
    );
    const administrator = await person('Teresa', 'administrator');
    const ended = await end(2, administrator.access).expect(200).expect('ETag', '"3"');
    expect(ended.body.data).toEqual({
      ...updated.body.data,
      version: 3,
      state: 'ended',
      endedOn: today,
    });
    const repository = new MemoryAcademicJourneyRepository(app.database);
    const stored = repository.getAttempt(schoolId, created.body.data.id);
    expect(stored).toMatchObject({
      closure: {
        actorId: expect.any(String),
        recordedAt: today + 'T12:00:00.000Z',
        effectiveThrough: '2026-06-30',
      },
    });
    time = '12:00:01';
    await end(2, administrator.access)
      .expect(200, ended.body)
      .expect('Operation-Receipt', ended.headers['operation-receipt']);
    await end(3, administrator.access)
      .expect(409)
      .expect(response =>
        expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED')
      );
    await end(2, bearer, randomUUID())
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('VERSION_CONFLICT'));
    await end(3, bearer, randomUUID())
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('ATTEMPT_ENDED'));
    expect(repository.getAttempt(schoolId, created.body.data.id)).toEqual(stored);
    await read(ended.headers['operation-receipt'], administrator.access)
      .expect(200)
      .expect(response => expect(response.body.data.result).toEqual(ended.body.data));
    const profile = await read(
      base + '/profiles/administrator/' + administrator.id
    ).expect(200);
    const memberships = await read(base + '/memberships').expect(200);
    const administratorMembership = memberships.body.data.find(
      (row: { personId: string; role: string }) =>
        row.personId === profile.body.data.personId && row.role === 'administrator'
    );
    const membershipPath = base + '/memberships/' + administratorMembership.id;
    const membership = (await read(membershipPath).expect(200)).body.data;
    await http()
      .patch(membershipPath)
      .auth(bearer, { type: 'bearer' })
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', etag(membership.version))
      .send({ state: 'inactive', reason: 'Encerramento do vínculo' })
      .expect(200);
    await end(2, administrator.access).expect(401);
    await read(ended.headers['operation-receipt'], administrator.access).expect(401);
    await read(attempts)
      .query(roster)
      .expect(200, { data: [], page: { next: null } });
    await read(attempts, student.access)
      .query({ lessonId })
      .expect(200, { data: [ended.body.data], page: { next: null } });
    expect(
      (await read(base + '/lessons/' + lessonId, teacher.access).expect(200)).body.data
        .studentIds
    ).toEqual([]);
    await read(base + '/attendance-occurrences/' + attendance.body.data.id).expect(
      200,
      attendance.body
    );
    await read(base + '/grades/' + grade.body.data.id).expect(200, grade.body);
    expect(
      (
        await read(base + '/schedules/' + schedule.body.data.id, student.access).expect(
          200
        )
      ).body
    ).toEqual(legacy.body);
  });
});
