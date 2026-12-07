import { provisionLegacyRole } from '../support/onboarding';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type { AcademicRecoveryMode } from '@/modules/evaluation-note-attendance-management/application/public';

const api = '/api/v1';
const policies = api + '/academic/policies';
const attempts = api + '/academic/attempts';
const journeys = api + '/academic/journeys';
const offerings = api + '/academic/offerings';
const evaluations = api + '/evaluations';
const password = 'Password123!';
const quote = (version: number) => '"' + version + '"';

export async function academicRoutineFixture(
  createApplication: typeof import('@/main/app').createApplication,
  ceiling: string,
  minimumGradePercent?: string,
  minimumAttendancePercent?: string,
  recoveryMode: AcademicRecoveryMode = 'none'
) {
  let now = '2026-07-31T12:00:00Z';
  const app = createApplication({ clock: () => new Date(now) });
  const http = () => request(app.http.getNativeServer());
  const advance = (value: string) => {
    now = value;
  };
  const school = await http()
    .post('/registerTenant')
    .send({
      email: 'master@grading.example.test',
      password,
      role: 'master',
      cnpj: '12345678000111',
    })
    .expect(201);
  const schoolId: string = school.body.masterId;
  const login = async (email: string, role: string) =>
    (
      await http()
        .post(api + '/auth/sessions')
        .set('Origin', 'http://localhost:4200')
        .send({ email, password, role, organizationId: schoolId })
        .expect(201)
    ).body.accessToken as string;
  const master = await login('master@grading.example.test', 'master');
  const get = (path: string, token = master) =>
    http().get(path).auth(token, { type: 'bearer' });
  const post = (path: string, token = master, key: string = randomUUID()) =>
    http().post(path).auth(token, { type: 'bearer' }).set('Idempotency-Key', key);
  const put = (path: string, version: number, key: string = randomUUID()) =>
    http()
      .put(path)
      .auth(master, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .set('If-Match', quote(version));
  const patch = (
    path: string,
    version: number,
    key: string = randomUUID(),
    token = master
  ) =>
    http()
      .patch(path)
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .set('If-Match', quote(version))
      .set('Content-Type', 'application/merge-patch+json');
  const person = async (name: string, role: 'teacher' | 'student' | 'worker') => {
    const email = name.toLowerCase() + '@grading.example.test';
    const response = await provisionLegacyRole(
      http(),
      master,
      {
        mode: 'complete',
        credential: { email, initialPassword: password },
        person: {
          name: { firstName: name, lastName: 'Martins' },
          birthday: '1990-01-30',
          address: {
            street: 'Rua Escola',
            avenue: 'Centro',
            number: 12,
            city: 'São Paulo',
            state: 'SP',
            zip: '01001000',
          },
        },
        role,
        profile:
          role === 'teacher'
            ? {
                graduation: 'Matemática',
                academicTitle: 'Mestrado',
                salary: { amount: 5000 },
              }
            : role === 'student'
              ? { paymentYear: 1200 }
              : { salary: { amount: 3200 } },
      },
      randomUUID()
    );
    expect(response.status).toBe(201);
    return {
      id: response.body.data.profileId as string,
      token: await login(email, role),
    };
  };
  const teacher = await person('Daniel', 'teacher');
  const policy = (
    await post(policies)
      .send({
        requireGrade: minimumGradePercent !== undefined,
        ...(minimumGradePercent === undefined ? {} : { minimumGradePercent }),
        requireAttendance: minimumAttendancePercent !== undefined,
        ...(minimumAttendancePercent === undefined ? {} : { minimumAttendancePercent }),
        recoveryMode,
      })
      .expect(201)
  ).body.data;
  const shift = (
    await post(api + '/academic/shifts')
      .send({ name: 'Manhã', startMinute: 420, endMinute: 720 })
      .expect(201)
  ).body.data;
  const subject = (
    await post(api + '/subjects')
      .send({ name: 'Matemática', description: '', gradeCeiling: ceiling })
      .expect(201)
  ).body.data;
  const other = (
    await post(api + '/subjects')
      .send({ name: 'Física', description: '', gradeCeiling: '10' })
      .expect(201)
  ).body.data;
  const curriculumFor = async (name: string) => {
    const { data } = (
      await post(api + '/curricula')
        .send({ name, yearsToComplete: 1, subjectIds: [] })
        .expect(201)
    ).body;
    await put(api + '/curricula/' + data.id + '/academic-structure', 1)
      .send({
        shiftId: shift.id,
        subjects: [
          { subjectId: subject.id, ordinal: 1 },
          { subjectId: other.id, ordinal: 2 },
        ],
      })
      .expect(200);
    return data.id as string;
  };
  const curriculumId = await curriculumFor('Ciclo');
  const offerBody = {
    curriculumId,
    ordinal: 1,
    startsOn: '2026-02-01',
    endsOn: '2026-07-31',
    calendar: { year: 2026, calendarPeriod: 1 },
  };
  const offer = (
    await post(offerings)
      .send({ ...offerBody, cohort: 'A' })
      .expect(201)
  ).body.data;
  const lessonBody = {
    name: 'Álgebra',
    subjectId: subject.id,
    teacherId: teacher.id,
    semester: 1,
    durationMinutes: 60,
    meetings: [{ weekday: 'monday', startTime: '08:00' }],
  };
  const lesson = (
    await post(api + '/lessons')
      .send(lessonBody)
      .expect(201)
  ).body.data;
  const lessonPath = api + '/lessons/' + lesson.id;
  const distribution = lessonPath + '/academic-distribution';
  const associate = async (offeringId: string) => {
    const current = (await get(lessonPath).expect(200)).body.data;
    const offering = (await get(offerings + '/' + offeringId).expect(200)).body.data;
    await put(offerings + '/' + offeringId + '/lessons/' + lesson.id, offering.version)
      .send({
        lessonVersion: current.version,
        initialSchedule: {
          teacherId: teacher.id,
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
  };
  await associate(offer.id);
  const evaluation = (
    type: string,
    maximum: string,
    assessedOn: string,
    appliedAt?: string
  ) => {
    const fields = JSON.stringify({
      lessonId: lesson.id,
      teacherId: teacher.id,
      type,
      assessedOn,
      applicationStatus: appliedAt ? 'applied' : 'planned',
      ...(appliedAt ? { appliedAt } : {}),
    });
    return post(evaluations, teacher.token)
      .type('json')
      .send(fields.slice(0, -1) + ',"maxScore":' + maximum + '}');
  };
  const enroll = async (name: string) => {
    const student = await person(name, 'student');
    const journey = (
      await post(journeys)
        .send({
          studentId: student.id,
          curriculumId,
          enteredOn: '2026-01-01',
        })
        .expect(201)
    ).body.data;
    const enrollIn = async (offeringId: string, journeyVersion = 1) => {
      const latest = (await get(lessonPath).expect(200)).body.data;
      return (
        await post(attempts, student.token)
          .send({
            journeyId: journey.id,
            journeyVersion,
            lessonId: lesson.id,
            lessonVersion: latest.version,
            offeringId,
          })
          .expect(201)
      ).body.data;
    };
    return { student, journey, attempt: await enrollIn(offer.id), enrollIn };
  };
  const remove = (path: string, version: number) =>
    http()
      .delete(path)
      .auth(master, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .set('If-Match', quote(version));
  return {
    app,
    schoolId,
    master,
    teacher,
    policy,
    offer,
    offerBody,
    lesson,
    lessonBody,
    lessonPath,
    curriculumFor,
    advance,
    distribution,
    get,
    post,
    put,
    patch,
    evaluation,
    enroll,
    person,
    withdraw: (id: string) => remove(attempts + '/' + id + '/participation', 1),
    remove,
    associate,
  };
}

export async function academicClosureFixture(
  createApplication: typeof import('@/main/app').createApplication,
  minimumAttendancePercent?: string
) {
  const f = await academicRoutineFixture(createApplication, '10', '70', minimumAttendancePercent);
  const path = offerings + '/' + f.offer.id;
  const grades = api + '/grades';
  const attendance = api + '/attendance-occurrences';
  const offering = () => f.get(path).expect(200);
  const summary = () => f.get(path + '/pending-summary').expect(200);
  const close = (tag: string, key?: string, token = f.master) =>
    f.post(path + '/close', token, key).set('If-Match', tag).send({});
  const declare = async (occurredOn: string, state = 'realized') => {
    const { data: lesson } = (await f.get(f.lessonPath).expect(200)).body;
    return (await f.post(api + '/academic/occurrences', f.teacher.token).send({
      lessonId: lesson.id,
      lessonVersion: lesson.version,
      occurredOn,
      meetingId: lesson.meetings[0].id,
      state,
    }).expect(201)).body.data as { id: string; occurredOn: string };
  };
  const mark = (occurrence: Awaited<ReturnType<typeof declare>>, studentId: string, present: boolean) =>
    f.post(attendance).send({
      lessonId: f.lesson.id,
      studentId,
      occurredOn: occurrence.occurredOn,
      weekday: 'monday',
      startTime: '08:00',
      present,
      realizedOccurrenceId: occurrence.id,
    });
  const grade = (evaluationId: string, enrollment: Awaited<ReturnType<typeof f.enroll>>, score: number) =>
    f.post(grades).send({
      evaluationId, studentId: enrollment.student.id, attemptId: enrollment.attempt.id, score,
    });
  const results = (journeyId: string, token = f.master) =>
    f.get(journeys + '/' + journeyId + '/results', token).expect(200);
  return { ...f, path, grades, attendance, offering, summary, close, declare, mark, grade, results };
}
