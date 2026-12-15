import { seedAcademicRole } from '../support/academic-identity';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { MemoryAcademicStateRepository } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-state.repository';

process.env.JWT_SECRET = 'academic-schedule-test-secret';
process.env.ENVIRONMENT = 'development';
let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const base = '/api/v1';
const origin = 'http://localhost:4200';
const options = base + '/academic/meeting-options';
const offers = base + '/academic/offerings';
const lessons = base + '/lessons';
const password = 'Password123!';
const etag = (version: number) => '"' + version + '"';
const monday = (startMinute: number, duration = 60) => ({
  weekday: 'monday',
  startMinute,
  endMinute: startMinute + duration,
});
const time = (minute: number) =>
  String(Math.floor(minute / 60)).padStart(2, '0') +
  ':' +
  String(minute % 60).padStart(2, '0');

describe('R1.2 meeting options and coordinated schedules through application HTTP', () => {
  let app: ReturnType<typeof createApplication>;
  let admin: string;
  let organizationId: string;
  let subjectId: string;
  let nextSubjectId: string;
  let teacher: { id: string; access: string };
  let otherTeacher: { id: string; access: string };
  let first: { id: string; curriculumId: string };
  let second: { id: string; curriculumId: string };

  const http = () => request(app.http.getNativeServer());
  const get = (path: string, bearer = admin) =>
    http().get(path).auth(bearer, { type: 'bearer' });
  const post = (path: string, body: object, bearer = admin) =>
    http()
      .post(path)
      .auth(bearer, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const put = (
    path: string,
    body: object,
    version: number,
    key: string = randomUUID(),
    bearer = admin
  ) =>
    http()
      .put(path)
      .auth(bearer, { type: 'bearer' })
      .set('Origin', origin)
      .set('If-Match', etag(version))
      .set('Idempotency-Key', key)
      .send(body);
  const patch = (id: string, body: object, version: number, bearer = admin) =>
    http()
      .patch(lessons + '/' + id)
      .auth(bearer, { type: 'bearer' })
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', etag(version))
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const login = async (
    email: string,
    role: string,
    org = organizationId
  ): Promise<string> =>
    (
      await http()
        .post(base + '/auth/sessions')
        .set('Origin', origin)
        .send({ email, password, role, organizationId: org })
        .expect(201)
    ).body.accessToken;
  const school = async (email: string, cnpj: string): Promise<string> =>
    (
      await http()
        .post('/registerTenant')
        .send({ email, password, role: 'master', cnpj })
        .expect(201)
    ).body.masterId;
  const addPerson = async (name: string, role: 'teacher' | 'student') => {
    const email = name + '@schedule.example.test';
    const id = await seedAcademicRole(
      app,
      organizationId,
      role,
      email,
      password,
      name + ' Martins'
    );
    return {
      id,
      access: await login(email, role),
    };
  };
  const offer = async (
    name: string,
    startMinute: number,
    endMinute: number,
    subject = subjectId,
    dates = { startsOn: '2026-02-01', endsOn: '2026-07-31' }
  ) => {
    const shift = await post(base + '/academic/shifts', {
      name,
      startMinute,
      endMinute,
    }).expect(201);
    const curriculum = await post(base + '/curricula', {
      name,
      yearsToComplete: 1,
      subjectIds: [],
    }).expect(201);
    const curriculumId: string = curriculum.body.data.id;
    await put(
      base + '/curricula/' + curriculumId + '/academic-structure',
      {
        shiftId: shift.body.data.id,
        subjects: [
          { subjectId: subject, ordinal: 1 },
          { subjectId: nextSubjectId, ordinal: 2 },
        ],
      },
      1
    ).expect(200);
    const result = await post(offers, {
      curriculumId,
      ordinal: 1,
      cohort: 'A',
      ...dates,
      calendar: { year: 2026, calendarPeriod: 1 },
    }).expect(201);
    return { id: result.body.data.id as string, curriculumId };
  };
  const lesson = async (
    teacherId: string,
    startMinute: number,
    studentIds: string[] = []
  ) => {
    const result = await post(lessons, {
      name: 'Álgebra',
      teacherId,
      subjectId,
      studentIds,
      semester: 1,
      durationMinutes: 60,
      meetings: [{ weekday: 'monday', startTime: time(startMinute) }],
    }).expect(201);
    return {
      id: result.body.data.id as string,
      meetingId: result.body.data.meetings[0].id as string,
    };
  };
  const association = async (
    offeringId: string,
    row: Awaited<ReturnType<typeof lesson>>,
    teacherId: string,
    startMinute: number,
    initial = true
  ) => {
    const version = (await get(lessons + '/' + row.id).expect(200)).body.data.version;
    return put(
      offers + '/' + offeringId + '/lessons/' + row.id,
      {
        lessonVersion: version,
        ...(initial
          ? {
              initialSchedule: {
                teacherId,
                durationMinutes: 60,
                meetings: [{ ...monday(startMinute), meetingId: row.meetingId }],
              },
            }
          : {}),
      },
      1
    ).expect(200);
  };
  const schedule = (lessonId: string) => lessons + '/' + lessonId + '/academic-schedule';
  const query = (teacherId: string, offeringIds: string[], lessonId?: string) => ({
    teacherId,
    offeringIds,
    durationMinutes: 60,
    'page[size]': 100,
    ...(lessonId ? { lessonId } : {}),
  });
  const versions = async (...ids: string[]) =>
    Promise.all(
      ids.map(async resourceId => ({
        resourceId,
        version: (await get(offers + '/' + resourceId).expect(200)).body.data
          .version as number,
      }))
    );

  beforeEach(async () => {
    app = createApplication({ clock: () => new Date('2026-03-02T12:00:00Z') });
    organizationId = await school('master@schedule.example.test', '12345678000111');
    admin = await login('master@schedule.example.test', 'master');
    await post(base + '/academic/policies', {
      requireGrade: false,
      requireAttendance: false,
      recoveryMode: 'none',
    }).expect(201);
    teacher = await addPerson('Olivia', 'teacher');
    otherTeacher = await addPerson('Rafael', 'teacher');
    subjectId = (
      await post(base + '/subjects', {
        name: 'Álgebra',
        description: '',
        gradeCeiling: '10',
      }).expect(201)
    ).body.data.id;
    nextSubjectId = (
      await post(base + '/subjects', {
        name: 'Geometria',
        description: '',
        gradeCeiling: '10',
      }).expect(201)
    ).body.data.id;
    first = await offer('Manhã longa', 420, 700);
    second = await offer('Manhã curta', 480, 660);
  });

  it('PRD AC-R12-007-01/02/03: intersects all shifts and deduplicates shared lessons', async () => {
    const busy = await lesson(teacher.id, 480);
    await association(first.id, busy, teacher.id, 480);
    await association(second.id, busy, teacher.id, 480, false);
    const result = await get(options)
      .query(query(teacher.id, [first.id, second.id]))
      .expect(200);
    const mondaySlots = result.body.data.filter(
      (slot: { weekday: string }) => slot.weekday === 'monday'
    );
    expect(mondaySlots).toHaveLength(61);
    expect(mondaySlots[0]).toEqual(monday(540));
    expect(mondaySlots.at(-1)).toEqual(monday(600));

    const editQuery = query(teacher.id, [first.id], busy.id);
    const firstPage = await get(options).query(editQuery).expect(200);
    expect(firstPage.body.data[0]).toEqual(monday(480));
    expect(firstPage.body.page.next).toEqual(expect.any(String));
    await get(options, teacher.access).query(editQuery).expect(403);
    const foreignEmail = 'foreign@schedule.example.test';
    const foreignSchool = await school(foreignEmail, '98765432000199');
    const foreign = await login(foreignEmail, 'master', foreignSchool);
    await get(options, foreign).query(editQuery).expect(404);
    await get(schedule(busy.id), foreign).expect(404);
    await get(schedule(busy.id), otherTeacher.access).expect(404);
    await get(schedule(busy.id), teacher.access).expect(200).expect('ETag', '"2"');
  });

  it('PRD AC-R12-007-04/05: rolls back duration and teacher changes, then publishes a stable receipt', async () => {
    const target = await lesson(teacher.id, 480);
    const following = await lesson(teacher.id, 540);
    const inherited = await lesson(otherTeacher.id, 480);
    const evaluation = await post(base + '/evaluations', {
      teacherId: teacher.id,
      lessonId: target.id,
      type: 'Prova',
      maxScore: 10,
    }).expect(201);
    await association(first.id, target, teacher.id, 480);
    await association(second.id, target, teacher.id, 480, false);
    const followingOffer = await offer('Manhã seguinte', 480, 660);
    const inheritedOffer = await offer('Manhã paralela', 480, 660);
    await association(followingOffer.id, following, teacher.id, 540);
    await association(inheritedOffer.id, inherited, otherTeacher.id, 480);
    const path = schedule(target.id);
    const beforeOccurrence = await get(path).expect(200);
    const occurrence = await post(base + '/academic/occurrences', {
      lessonId: target.id,
      lessonVersion: beforeOccurrence.body.data.version,
      occurredOn: '2026-03-02',
      meetingId: target.meetingId,
      state: 'realized',
    }).expect(201);
    const occurrencePath = base + '/academic/occurrences/' + occurrence.body.data.id;
    const historical = await get(occurrencePath).expect(200);
    const original = await get(path).expect(200);
    const version: number = original.body.data.version;
    const offeringVersions = await versions(first.id, second.id);
    await patch(target.id, { teacherId: otherTeacher.id }, version)
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('SCHEDULE_CONFLICT'));
    await patch(target.id, { durationMinutes: 90 }, version)
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('SCHEDULE_CONFLICT'));
    await get(path).expect(200, original.body);
    await get(base + '/evaluations/' + evaluation.body.data.id)
      .expect(200)
      .expect(result => expect(result.body.data.teacherId).toBe(teacher.id));
    expect(await versions(first.id, second.id)).toEqual(offeringVersions);

    const body = {
      teacherId: otherTeacher.id,
      durationMinutes: 60,
      meetings: [monday(540)],
      offeringVersions,
    };
    const key = randomUUID();
    await put(path, body, version, randomUUID(), teacher.access).expect(403);
    await put(path, body, version - 1)
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('VERSION_CONFLICT'));
    await put(path, { ...body, offeringVersions: offeringVersions.slice(0, 1) }, version)
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('VERSION_CONFLICT'));
    await put(
      path,
      {
        ...body,
        offeringVersions: offeringVersions.map(row =>
          row.resourceId === second.id ? { ...row, version: row.version - 1 } : row
        ),
      },
      version
    ).expect(409);
    await put(
      path,
      {
        ...body,
        teacherId: teacher.id,
        durationMinutes: 181,
        meetings: [monday(480, 181)],
      },
      version
    )
      .expect(422)
      .expect(result => expect(result.body.error.code).toBe('SHIFT_INTERVAL_MISMATCH'));
    await get(path).expect(200, original.body).expect('ETag', etag(version));
    expect(await versions(first.id, second.id)).toEqual(offeringVersions);
    await put(
      path,
      { ...body, meetings: [{ ...monday(540), meetingId: target.meetingId }] },
      version
    ).expect(422);
    const saved = await put(path, body, version, key)
      .expect(200)
      .expect('ETag', etag(version + 1));
    expect(saved.body.data).toMatchObject({
      version: version + 1,
      teacherId: otherTeacher.id,
      durationMinutes: 60,
    });
    await get(base + '/evaluations/' + evaluation.body.data.id)
      .expect(200)
      .expect(result => expect(result.body.data.teacherId).toBe(otherTeacher.id));
    expect(saved.body.data.meetings[0].meetingId).not.toBe(target.meetingId);
    await get(occurrencePath).expect(200, historical.body);
    expect(saved.headers['access-control-expose-headers']).toContain('Operation-Receipt');
    expect(await versions(first.id, second.id)).toEqual(
      offeringVersions.map(row => ({ ...row, version: row.version + 1 }))
    );
    await put(path, body, version, key).expect(200, saved.body);
    await put(path, body, version).expect(409);
    await put(path, { ...body, meetings: [monday(550)] }, version, key)
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED'));
    await get(saved.headers['operation-receipt'])
      .expect(200)
      .expect(result => expect(result.body.data.result).toEqual(saved.body.data));
    await get(base + '/operation-receipts')
      .set('Idempotency-Key', key)
      .query({ method: 'PUT', path })
      .expect(200)
      .expect(result => expect(result.body.data.result).toEqual(saved.body.data));
  });

  it('D-070 refuses an academic duration-only change that crosses midnight', async () => {
    const evening = await offer('Noturno', 1320, 1440);
    const target = await lesson(teacher.id, 1380);
    const student = await addPerson('Noemi', 'student');
    const grade = await post(base + '/schedules', {
      studentId: student.id,
      curriculumId: evening.curriculumId,
      lessonIds: [target.id],
    }).expect(201);
    await association(evening.id, target, teacher.id, 1380);
    const path = schedule(target.id);
    const original = await get(path).expect(200);
    const version: number = original.body.data.version;
    const offeringVersions = await versions(evening.id);
    const gradePath = base + '/schedules/' + grade.body.data.id;
    const gradeBefore = await get(gradePath, student.access).expect(200);
    const lessonBefore = await get(lessons + '/' + target.id).expect(200);
    const input = { teacherId: teacher.id, durationMinutes: 61, offeringVersions };
    await put(path, { ...input, meetings: [monday(1380, 61)] }, version).expect(400);
    await put(path, { ...input, meetings: [monday(1380)] }, version)
      .expect(422)
      .expect(result => expect(result.body.error.code).toBe('INVALID_MEETING_INTERVAL'));
    await get(path).expect(200, original.body).expect('ETag', etag(version));
    await get(gradePath, student.access).expect(200, gradeBefore.body);
    await get(lessons + '/' + target.id).expect(200, lessonBefore.body);
    expect(await versions(evening.id)).toEqual(offeringVersions);
  });

  it('AC-R12-007-02: rejects overlap at the first dated association and preserves the unlinked lesson', async () => {
    const published = await lesson(teacher.id, 480);
    const draft = await lesson(teacher.id, 510);
    await association(first.id, published, teacher.id, 480);
    const link = offers + '/' + second.id + '/lessons/' + draft.id;
    const before = (await get(lessons + '/' + draft.id).expect(200)).body;
    const offeringVersions = await versions(first.id, second.id);
    await put(
      link,
      {
        lessonVersion: before.data.version,
        initialSchedule: {
          teacherId: teacher.id,
          durationMinutes: 60,
          meetings: [{ ...monday(510), meetingId: draft.meetingId }],
        },
      },
      1
    )
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('SCHEDULE_CONFLICT'));
    expect(await versions(first.id, second.id)).toEqual(offeringVersions);
    await get(lessons + '/' + draft.id).expect(200, before);
    await get(offers + '/' + second.id + '/lessons').expect(200, {
      data: [],
      page: { next: null },
    });
  });

  it('EDGE CASES: rejects stale options at publication and explicit links at legacy enrollment', async () => {
    const target = await lesson(teacher.id, 480);
    const rival = await lesson(teacher.id, 540);
    const rivalOffering = await offer('Outra turma', 480, 660);
    await association(first.id, target, teacher.id, 480);
    const filters = query(teacher.id, [second.id], target.id);
    const before = await get(options).query(filters).expect(200);
    expect(before.body.data).toContainEqual(monday(540));
    await association(rivalOffering.id, rival, teacher.id, 540);
    await get(options)
      .query({ ...filters, 'page[after]': before.body.page.next })
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('CURSOR_STALE'));
    const body = {
      teacherId: teacher.id,
      durationMinutes: 60,
      meetings: [monday(540)],
      offeringVersions: await versions(first.id),
    };
    await put(schedule(target.id), body, 2)
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('SCHEDULE_CONFLICT'));
    const student = await addPerson('Tania', 'student');
    await put(lessons + '/' + target.id + '/students/' + student.id, {}, 1)
      .expect(422)
      .expect(result => expect(result.body.error.code).toBe('ACADEMIC_MAPPING_REQUIRED'));
    await post(base + '/schedules', {
      studentId: student.id,
      curriculumId: first.curriculumId,
      lessonIds: [target.id],
    })
      .expect(422)
      .expect(result => expect(result.body.error.code).toBe('ACADEMIC_MAPPING_REQUIRED'));
    await get(schedule(target.id)).expect('ETag', '"2"');
  });

  it('PRD AC-R12-007-01/05: revalidates actual student participation across different teachers', async () => {
    const student = await addPerson('Bruno', 'student');
    const target = await lesson(teacher.id, 480);
    const past = await lesson(otherTeacher.id, 540, [student.id]);
    const occupied = await lesson(otherTeacher.id, 600, [student.id]);
    const pastOffer = await offer('Turma de fevereiro', 480, 660, subjectId, {
      startsOn: '2026-02-01',
      endsOn: '2026-02-28',
    });
    await association(first.id, target, teacher.id, 480);
    await association(pastOffer.id, past, otherTeacher.id, 540);
    await association(second.id, occupied, otherTeacher.id, 600);

    const journey = (
      await post(base + '/academic/journeys', {
        studentId: student.id,
        curriculumId: first.curriculumId,
        enteredOn: '2026-03-02',
      }).expect(201)
    ).body.data;
    const obligations = (
      await get(
        base + '/academic/journeys/' + journey.id + '/obligations',
        student.access
      ).expect(200)
    ).body.data;
    const obligation = obligations.find(
      (row: { subjectId: string }) => row.subjectId === subjectId
    );
    const beforeAttempt = (await get(schedule(target.id)).expect(200)).body.data;
    const [offering] = await versions(first.id);
    await post(base + '/academic/attempts', {
      journeyId: journey.id,
      journeyVersion: journey.version,
      offeringId: first.id,
      offeringVersion: offering.version,
      lessonId: target.id,
      lessonVersion: beforeAttempt.version,
      obligationId: obligation.id,
      participationFrom: '2026-03-02',
      localEvaluationIds: [],
      coveredEvaluationIds: [],
    }).expect(201);

    const filters = query(teacher.id, [second.id], target.id);
    const slots = (await get(options).query(filters).expect(200)).body.data;
    expect(slots).toContainEqual(monday(540));
    expect(slots).not.toContainEqual(monday(600));
    const version = (await get(schedule(target.id)).expect(200)).body.data.version;
    const body = {
      teacherId: teacher.id,
      durationMinutes: 60,
      offeringVersions: await versions(first.id),
    };
    await put(schedule(target.id), { ...body, meetings: [monday(600)] }, version)
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('SCHEDULE_CONFLICT'));
    await put(schedule(target.id), { ...body, meetings: [monday(540)] }, version).expect(
      200
    );
  });

  it('REGRESSION: options and publication include a legacy grade created before the academic link', async () => {
    const student = await addPerson('Carla', 'student');
    const target = await lesson(teacher.id, 480);
    const oldPeer = await lesson(otherTeacher.id, 540);
    const grade = await post(base + '/schedules', {
      studentId: student.id,
      curriculumId: first.curriculumId,
      lessonIds: [target.id, oldPeer.id],
    }).expect(201);
    const candidate = await lesson(otherTeacher.id, 600);
    const gradePath = base + '/schedules/' + grade.body.data.id;
    const eligiblePath = gradePath + '/eligible-lessons';
    await get(eligiblePath, student.access)
      .expect(200)
      .expect(result =>
        expect(result.body.data).toContainEqual(
          expect.objectContaining({ id: candidate.id })
        )
      );

    await association(first.id, target, teacher.id, 480);
    for (const access of [student.access, admin]) {
      await get(eligiblePath, access).expect(200, {
        data: [],
        page: { next: null },
        period: { year: 2026, semester: 1 },
      });
      await put(
        gradePath + '/lessons/' + candidate.id,
        {},
        grade.body.data.version,
        randomUUID(),
        access
      )
        .expect(422)
        .expect(result =>
          expect(result.body.error.code).toBe('ACADEMIC_MAPPING_REQUIRED')
        );
    }
    const filters = query(teacher.id, [second.id], target.id);
    const slots = (await get(options).query(filters).expect(200)).body.data;
    expect(slots).not.toContainEqual(monday(540));
    expect(slots).toContainEqual(monday(600));
    const body = {
      teacherId: teacher.id,
      durationMinutes: 60,
      meetings: [monday(540)],
      offeringVersions: await versions(first.id),
    };
    const path = schedule(target.id);
    const original = await get(path).expect(200);
    await put(schedule(target.id), body, original.body.data.version)
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('SCHEDULE_CONFLICT'));
    await get(path).expect(200, original.body);

    const gradeBefore = await get(gradePath).expect(200);
    const shorten = await put(
      path,
      { ...body, durationMinutes: 45, meetings: [monday(480, 45)] },
      original.body.data.version
    ).expect(200);
    const nextVersions = await versions(first.id);
    const contiguous = await put(
      path,
      { ...body, meetings: [monday(480)], offeringVersions: nextVersions },
      shorten.body.data.version
    ).expect(200);
    const contiguousVersions = await versions(first.id);
    const lessonBefore = await get(lessons + '/' + target.id).expect(200);
    await put(
      path,
      {
        ...body,
        durationMinutes: 61,
        meetings: [monday(480, 61)],
        offeringVersions: contiguousVersions,
      },
      contiguous.body.data.version
    )
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('SCHEDULE_CONFLICT'));
    await get(path).expect(200, contiguous.body).expect('ETag', contiguous.headers.etag);
    await get(gradePath)
      .expect(200, gradeBefore.body)
      .expect('ETag', gradeBefore.headers.etag);
    await get(lessons + '/' + target.id).expect(200, lessonBefore.body);
    expect(await versions(first.id)).toEqual(contiguousVersions);
  });

  it('REGRESSION: a linked meeting write cannot reuse a pre-link replay and respects concluded offerings', async () => {
    const target = await lesson(teacher.id, 480);
    const meetingPath = lessons + '/' + target.id + '/meetings';
    const body = { weekday: 'tuesday', startTime: '08:00' };
    const key = randomUUID();
    const addMeeting = (
      version: number,
      payload = body,
      idempotencyKey = key,
      bearer = admin
    ) =>
      http()
        .post(meetingPath)
        .auth(bearer, { type: 'bearer' })
        .set('If-Match', etag(version))
        .set('Idempotency-Key', idempotencyKey)
        .send(payload);
    const added = await addMeeting(1).expect(201);
    const firstConnection = {
      lessonVersion: 2,
      initialSchedule: {
        teacherId: teacher.id,
        durationMinutes: 60,
        meetings: [
          { ...monday(480), meetingId: target.meetingId },
          { ...monday(480), weekday: 'tuesday', meetingId: added.body.data.id },
        ],
      },
    };
    await put(
      offers + '/' + first.id + '/lessons/' + target.id,
      firstConnection,
      1
    ).expect(200);
    const current = await get(schedule(target.id)).expect(200);
    const version: number = current.body.data.version;
    const linkedVersions = await versions(first.id);
    await addMeeting(1)
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('VERSION_CONFLICT'));
    expect(await versions(first.id)).toEqual(linkedVersions);
    const outside = { weekday: 'wednesday', startTime: '06:59' };
    await addMeeting(version, outside, randomUUID(), teacher.access)
      .expect(422)
      .expect(result => expect(result.body.error.code).toBe('SHIFT_INTERVAL_MISMATCH'));
    const allowed = { weekday: 'wednesday', startTime: '08:00' };
    const linkedKey = randomUUID();
    const created = await addMeeting(version, allowed, linkedKey, teacher.access).expect(
      201
    );
    const receipt = created.headers['operation-receipt'];
    await get(receipt, teacher.access).expect(200);
    await addMeeting(version, allowed, linkedKey, teacher.access).expect(
      201,
      created.body
    );
    await addMeeting(
      version + 1,
      { weekday: 'thursday', startTime: '08:00' },
      randomUUID(),
      otherTeacher.access
    ).expect(404);
    const state = new MemoryAcademicStateRepository(app.database);
    await app.database.write(async () => {
      const offer = state.findOffering(organizationId, first.id)!;
      state.saveOffering(organizationId, {
        ...offer,
        state: 'concluded',
        version: offer.version + 1,
      });
    });
    await addMeeting(version, allowed, linkedKey, teacher.access).expect(
      201,
      created.body
    );
    await patch(target.id, { name: 'Fechada' }, version + 1)
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('OFFERING_CONCLUDED'));
    await http()
      .delete(meetingPath + '/' + created.body.data.id)
      .auth(teacher.access, { type: 'bearer' })
      .set('If-Match', etag(version + 1))
      .set('Idempotency-Key', randomUUID())
      .expect(409)
      .expect(result => expect(result.body.error.code).toBe('OFFERING_CONCLUDED'));
  });
});
