import { seedAcademicRole } from '../support/academic-identity';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { MemoryAcademicStateRepository } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-state.repository';

process.env.JWT_SECRET = 'academic-structure-test-secret';
process.env.ENVIRONMENT = 'development';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const base = '/api/v1';
const shiftsPath = base + '/academic/shifts';
const offeringPath = base + '/academic/offerings';
const readyPath = base + '/academic/curriculum-options';
const policyPath = base + '/academic/policies';
const origin = 'http://localhost:4200';
const password = 'Password123!';
const noMinimum = {
  requireGrade: false,
  requireAttendance: false,
  recoveryMode: 'none',
};
const gradePolicy = {
  ...noMinimum,
  requireGrade: true,
  minimumGradePercent: '65',
};
const recoveryPolicy = {
  ...gradePolicy,
  minimumGradePercent: '80',
  recoveryMode: 'replace_final',
};
const defaultShift = { name: 'Manhã', startMinute: 420, endMinute: 720 };
const etag = (version: number) => '"' + version + '"';

describe('R1.2 academic structure and historical offerings', () => {
  let app: ReturnType<typeof createApplication>;
  let organizationId: string;
  let bearer: string;

  const http = () => request(app.http.getNativeServer());
  const login = async (email: string, role: string, schoolId: string) => {
    const result = await http()
      .post(base + '/auth/sessions')
      .set('Origin', origin)
      .send({ email, password, role, organizationId: schoolId })
      .expect(201);
    return result.body.accessToken as string;
  };
  const master = async (email: string, cnpj: string) => {
    const registration = await http()
      .post('/registerTenant')
      .send({ email, password, role: 'master', cnpj })
      .expect(201);
    const id: string = registration.body.masterId;
    return { id, access: await login(email, 'master', id) };
  };
  const teacher = async () => {
    const email = 'teacher@structure.example.test';
    const id = await seedAcademicRole(app, organizationId, 'teacher', email, password);
    return {
      id,
      access: await login(email, 'teacher', organizationId),
    };
  };
  const read = (url: string, access = bearer) =>
    http().get(url).auth(access, { type: 'bearer' });
  const create = (url: string, body: object, key = randomUUID() as string) =>
    http()
      .post(url)
      .auth(bearer, { type: 'bearer' })
      .set('Origin', origin)
      .set('Idempotency-Key', key)
      .send(body);
  const put = (
    url: string,
    body: object,
    version: number,
    key = randomUUID() as string
  ) =>
    http()
      .put(url)
      .auth(bearer, { type: 'bearer' })
      .set('Origin', origin)
      .set('Idempotency-Key', key)
      .set('If-Match', etag(version))
      .send(body);
  const subject = async (name: string, ceiling?: string) => {
    const result = await create(base + '/subjects', {
      name,
      description: '',
      ...(ceiling ? { gradeCeiling: ceiling } : {}),
    }).expect(201);
    return result.body.data.id as string;
  };
  const curriculum = async (
    name: string,
    yearsToComplete: number,
    subjectIds: string[] = []
  ) => {
    const result = await create(base + '/curricula', {
      name,
      yearsToComplete,
      subjectIds,
    }).expect(201);
    return result.body.data.id as string;
  };
  const structure = (id: string) => base + '/curricula/' + id + '/academic-structure';
  const place = (subjectId: string, ordinal: number) => ({ subjectId, ordinal });
  const shift = async () =>
    (await create(shiftsPath, defaultShift).expect(201)).body.data.id as string;
  const offerInput = (curriculumId: string, year = 2026, cohort = 'A') => ({
    curriculumId,
    cohort,
    ordinal: 1,
    calendar: { year, calendarPeriod: 1 },
    startsOn: year + '-02-01',
    endsOn: year + '-06-30',
  });

  beforeEach(async () => {
    app = createApplication();
    const school = await master('master@structure.example.test', '12345678000111');
    organizationId = school.id;
    bearer = school.access;
  });

  // PRD | AC-R12-004-01/02/03, AC-R12-010-03
  it('keeps R1 curriculum readable, requires ten ordinals, and fixes the original policy on readiness', async () => {
    const subjects = await Promise.all(
      Array.from({ length: 10 }, (_, index) => subject('Disciplina ' + index, '10.00'))
    );
    const id = await curriculum('Civil', 5, [subjects[0]]);
    const shiftId = await shift();
    const endpoint = structure(id);
    const initial = await read(endpoint).expect(200).expect('ETag', '"1"');
    expect(initial.body.data).toMatchObject({
      curriculumId: id,
      readiness: 'partial',
      subjects: [],
      missingOrdinals: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    });
    expect(initial.body.data).not.toHaveProperty('policyId');
    await read(readyPath).expect(200, { data: [], page: { next: null } });

    await put(endpoint, { shiftId, subjects: [] }, 1)
      .expect(422)
      .expect(response => {
        expect(response.body.error.code).toBe('CURRICULUM_MAPPING_REQUIRED');
      });
    await put(
      endpoint,
      { shiftId, subjects: [place(subjects[0], 1), place(subjects[0], 2)] },
      1
    )
      .expect(422)
      .expect(response => {
        expect(response.body.error.code).toBe('DUPLICATE_SUBJECT');
      });
    const mapped = subjects.map((id, index) => place(id, index + 1));
    await put(endpoint, { shiftId, subjects: [place(subjects[0], 11)] }, 1)
      .expect(422)
      .expect(response => {
        expect(response.body.error.code).toBe('INVALID_ORDINAL');
      });
    const partial = await put(endpoint, { shiftId, subjects: mapped.slice(0, 9) }, 1)
      .expect(200)
      .expect('ETag', '"2"');
    expect(partial.body.data).toMatchObject({
      readiness: 'partial',
      missingOrdinals: [10],
      shiftId,
    });
    expect(partial.body.data).not.toHaveProperty('policyId');
    await create(offeringPath, offerInput(id))
      .expect(422)
      .expect(response => {
        expect(response.body.error.code).toBe('CURRICULUM_NOT_READY');
      });

    const payload = { shiftId, subjects: mapped };
    const key = randomUUID();
    await put(endpoint, payload, 2, key)
      .expect(404)
      .expect(response => {
        expect(response.body.error.code).toBe('POLICY_MISSING');
      });
    await read(endpoint).expect(200, partial.body);
    await create(policyPath, noMinimum).expect(201);
    const activationPolicy = await create(policyPath, gradePolicy).expect(201);
    const ready = await put(endpoint, payload, 2, key).expect(200).expect('ETag', '"3"');
    expect(ready.body.data).toMatchObject({
      readiness: 'ready',
      missingOrdinals: [],
      policyId: activationPolicy.body.data.id,
      shiftLocked: false,
    });
    await put(endpoint, payload, 2, key).expect(200, ready.body);
    await read(ready.headers['operation-receipt'])
      .expect(200)
      .expect(response => {
        expect(response.body.data.result).toEqual(ready.body.data);
      });
    await read(readyPath)
      .expect(200)
      .expect(response => {
        expect(
          response.body.data.map((row: { curriculumId: string }) => row.curriculumId)
        ).toEqual([id]);
      });

    const unusedId = await curriculum('Ambiental', 5);
    const unused = await put(structure(unusedId), payload, 1).expect(200);
    expect(unused.body.data.policyId).toBe(activationPolicy.body.data.id);

    const offered = await create(offeringPath, offerInput(id)).expect(201);
    expect(offered.body.data.policyId).toBe(activationPolicy.body.data.id);
    const published = await create(policyPath, recoveryPolicy).expect(201);
    await read(policyPath + '/current').expect(200, published.body);
    await read(policyPath + '/' + activationPolicy.body.data.id).expect(
      200,
      activationPolicy.body
    );
    await read(offeringPath + '/' + offered.body.data.id).expect(200, offered.body);
    const later = await create(offeringPath, offerInput(id, 2027)).expect(201);
    expect(later.body.data.policyId).toBe(activationPolicy.body.data.id);
    const firstAfterPublication = await create(offeringPath, offerInput(unusedId)).expect(
      201
    );
    expect(firstAfterPublication.body.data.policyId).toBe(activationPolicy.body.data.id);
    const current = await read(endpoint).expect(200).expect('ETag', '"4"');
    expect(current.body.data).toMatchObject({
      policyId: activationPolicy.body.data.id,
      shiftLocked: true,
    });
    await read(base + '/curricula/' + id)
      .expect(200)
      .expect(response => {
        expect(response.body.data.academicStructureId).toBe(ready.body.data.id);
      });
  });

  // PRD | R1.3 FEAT-020 AC-001, D-071 first use of an existing unbound curriculum
  it('requires a shift and a policy, then binds the current policy on first use', async () => {
    const [mathematics, physics] = await Promise.all([
      subject('Matemática', '10'),
      subject('Física', '10'),
    ]);
    const subjects = [place(mathematics, 1), place(physics, 2)];
    const id = await curriculum('Legado', 1, [mathematics, physics]);
    const endpoint = structure(id);
    const input = offerInput(id);
    const partial = await put(endpoint, { subjects }, 1)
      .expect(200)
      .expect('ETag', '"2"');
    expect(partial.body.data).toMatchObject({
      readiness: 'partial',
      missingOrdinals: [],
    });
    await create(offeringPath, input)
      .expect(422)
      .expect(response => expect(response.body.error.code).toBe('CURRICULUM_NOT_READY'));
    await read(endpoint).expect(200, partial.body);

    const shiftId = await shift();
    const shiftUrl = shiftsPath + '/' + shiftId;
    const repository = new MemoryAcademicStateRepository(app.database);
    await app.database.write(async () => {
      // A previously mapped curriculum can exist without a historical policy binding.
      repository.saveStructure(organizationId, {
        id,
        curriculumId: id,
        subjects,
        shiftId,
        shiftLocked: false,
      });
    });
    const unbound = await read(endpoint).expect(200).expect('ETag', '"2"');
    expect(unbound.body.data).not.toHaveProperty('policyId');
    const unfrozen = await read(shiftUrl).expect(200).expect('ETag', '"1"');
    await create(offeringPath, input)
      .expect(404)
      .expect(response => expect(response.body.error.code).toBe('POLICY_MISSING'));

    await create(policyPath, noMinimum).expect(201);
    const firstUsePolicy = await create(policyPath, gradePolicy).expect(201);
    await create(offeringPath, { ...input, ordinal: 3 })
      .expect(422)
      .expect(response => expect(response.body.error.code).toBe('INVALID_ORDINAL'));
    await read(endpoint).expect(200, unbound.body).expect('ETag', '"2"');
    await read(shiftUrl).expect(200, unfrozen.body).expect('ETag', '"1"');
    await read(offeringPath).expect(200, { data: [], page: { next: null } });

    const offered = await create(offeringPath, input).expect(201).expect('ETag', '"1"');
    expect(offered.body.data.policyId).toBe(firstUsePolicy.body.data.id);
    await read(shiftUrl).expect(200).expect('ETag', '"2"');
    await create(policyPath, recoveryPolicy).expect(201);
    const bound = await read(endpoint).expect(200).expect('ETag', '"3"');
    expect(bound.body.data).toMatchObject({
      policyId: firstUsePolicy.body.data.id,
      shiftId,
      shiftLocked: true,
    });
    await read(offeringPath + '/' + offered.body.data.id).expect(200, offered.body);
    await read(policyPath + '/' + firstUsePolicy.body.data.id).expect(
      200,
      firstUsePolicy.body
    );
  });

  // PRD | AC-R12-004-04/05, AC-R12-005-01/04, AC-R12-008-01
  it('locks the shared shift after first use and preserves independent annual snapshots and future ceilings', async () => {
    await create(policyPath, noMinimum).expect(201);
    const [mathematics, physics, chemistry] = await Promise.all([
      subject('Matemática', '10'),
      subject('Física', '10'),
      subject('Química', '10'),
    ]);
    const shiftId = await shift();
    const id = await curriculum('Civil', 1);
    const endpoint = structure(id);
    const mapping = { shiftId, subjects: [place(mathematics, 1), place(physics, 2)] };
    await put(endpoint, mapping, 1).expect(200);
    const updatedShift = { ...defaultShift, startMinute: 450 };
    const shiftKey = randomUUID();
    const updated = await put(
      shiftsPath + '/' + shiftId,
      updatedShift,
      1,
      shiftKey
    ).expect(200);
    const sharedId = await curriculum('Elétrica', 1);
    const shared = await put(structure(sharedId), mapping, 1).expect(200);
    const first = await create(offeringPath, offerInput(id)).expect(201);
    const firstUrl = offeringPath + '/' + first.body.data.id;
    expect(first.body.data.calendar).toEqual({ year: 2026, calendarPeriod: 1 });
    const open = await create(offeringPath, offerInput(id, 2026, 'B')).expect(201);
    const usedStructure = await read(endpoint).expect(200).expect('ETag', '"3"');
    await read(shiftsPath)
      .expect(200)
      .expect(response => {
        expect(response.body.data).toEqual(
          expect.arrayContaining([expect.objectContaining({ id: shiftId, frozen: true })])
        );
      });

    const frozen = await read(shiftsPath + '/' + shiftId)
      .expect(200)
      .expect('ETag', '"3"');
    expect(frozen.body.data).toMatchObject({ ...updatedShift, frozen: true });
    await put(shiftsPath + '/' + shiftId, { ...updatedShift, endMinute: 800 }, 3)
      .expect(409)
      .expect(response => {
        expect(response.body.error.code).toBe('SHIFT_FROZEN');
      });
    await put(shiftsPath + '/' + shiftId, updatedShift, 1, shiftKey).expect(
      200,
      updated.body
    );
    const otherShift = await create(shiftsPath, {
      name: 'Tarde',
      startMinute: 790,
      endMinute: 1020,
    }).expect(201);
    await put(endpoint, { ...mapping, shiftId: otherShift.body.data.id }, 3)
      .expect(409)
      .expect(response => {
        expect(response.body.error.code).toBe('SHIFT_LOCKED');
      });
    await read(endpoint).expect(200, usedStructure.body).expect('ETag', '"3"');
    await read(structure(sharedId)).expect(200, shared.body).expect('ETag', '"2"');
    await read(shiftsPath + '/' + shiftId)
      .expect(200, frozen.body)
      .expect('ETag', '"3"');
    await read(firstUrl).expect(200, first.body).expect('ETag', '"1"');

    // FEAT-015 owns closing. Seed the final state through the real repository in the fixture.
    const repository = new MemoryAcademicStateRepository(app.database);
    await app.database.write(async () => {
      const row = repository.findOffering(organizationId, first.body.data.id)!;
      repository.saveOffering(organizationId, {
        ...row,
        state: 'concluded',
        version: row.version + 1,
        closedAt: '2026-06-30T20:00:00Z',
      });
    });
    const closed = await read(firstUrl).expect(200).expect('ETag', '"2"');
    await http()
      .patch(base + '/subjects/' + mathematics)
      .auth(bearer, { type: 'bearer' })
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"1"')
      .send({ gradeCeiling: '100.00' })
      .expect(200);
    await put(
      endpoint,
      { ...mapping, subjects: [...mapping.subjects, place(chemistry, 1)] },
      3
    ).expect(200);
    const second = await create(offeringPath, offerInput(id, 2027)).expect(201);
    expect(second.body.data.id).not.toBe(first.body.data.id);
    expect(second.body.data.subjects).toEqual([
      { subjectId: mathematics, subjectName: 'Matemática', gradeCeiling: '100.00' },
      { subjectId: chemistry, subjectName: 'Química', gradeCeiling: '10' },
    ]);
    await read(firstUrl).expect(200, closed.body);
    await read(offeringPath + '/' + open.body.data.id).expect(200, open.body);
    expect(closed.body.data.subjects).toEqual([
      { subjectId: mathematics, subjectName: 'Matemática', gradeCeiling: '10' },
    ]);
    await read(offeringPath)
      .query({ curriculumId: id, year: 2027, calendarPeriod: 1 })
      .expect(200, { data: [second.body.data], page: { next: null } });
  });

  // PRD | AC-R12-005-02 and compatibility of one physical lesson
  it('maps legacy meetings explicitly, shares one lesson across offerings and keeps school ownership', async () => {
    await create(policyPath, noMinimum).expect(201);
    const shiftId = await shift();
    const [mathematics, physics] = await Promise.all([
      subject('Matemática', '10'),
      subject('Física', '10'),
    ]);
    const profile = await teacher();
    const curricula = await Promise.all([
      curriculum('Civil', 1),
      curriculum('Produção', 1),
    ]);
    const offers = [];
    for (const id of curricula) {
      await put(
        structure(id),
        { shiftId, subjects: [place(mathematics, 1), place(physics, 2)] },
        1
      ).expect(200);
      offers.push(
        (await create(offeringPath, offerInput(id)).expect(201)).body.data.id as string
      );
    }
    const lesson = await create(base + '/lessons', {
      name: 'Matemática compartilhada',
      subjectId: mathematics,
      teacherId: profile.id,
      durationMinutes: 60,
      semester: 1,
      meetings: [{ weekday: 'monday', startTime: '08:00' }],
    }).expect(201);
    const { id: lessonId, meetings } = lesson.body.data;
    const associate = (offerId: string) =>
      offeringPath + '/' + offerId + '/lessons/' + lessonId;
    await put(associate(offers[0]), { lessonVersion: 1 }, 1)
      .expect(422)
      .expect(response => {
        expect(response.body.error.code).toBe('ACADEMIC_SCHEDULE_MAPPING_REQUIRED');
      });
    const initialSchedule = {
      teacherId: profile.id,
      durationMinutes: 60,
      meetings: [
        {
          weekday: 'monday',
          startMinute: 480,
          endMinute: 540,
          meetingId: meetings[0].id,
        },
      ],
    };
    const key = randomUUID();
    const original = await put(
      associate(offers[0]),
      { lessonVersion: 1, initialSchedule },
      1,
      key
    )
      .expect(200)
      .expect('ETag', '"2"');
    await put(associate(offers[0]), { lessonVersion: 1, initialSchedule }, 1, key).expect(
      200,
      original.body
    );
    await put(associate(offers[1]), { lessonVersion: 2 }, 1)
      .expect(200)
      .expect('ETag', '"2"');
    for (const offeringId of offers) {
      const listed = await read(
        offeringPath + '/' + offeringId + '/lessons',
        profile.access
      ).expect(200);
      expect(listed.body).toEqual({
        data: [
          {
            offeringId,
            lessonId,
            lessonName: 'Matemática compartilhada',
            lessonVersion: 2,
            subjectId: mathematics,
            subjectName: 'Matemática',
            gradeCeiling: '10',
          },
        ],
        page: { next: null },
      });
    }
    const physical = await read(base + '/lessons').expect(200);
    expect(physical.body.data.map((row: { id: string }) => row.id)).toEqual([lessonId]);
    const stored = await read(base + '/lessons/' + lessonId).expect(200);
    expect(stored.body.data.meetings).toEqual(meetings);
    const foreign = await master('foreign@structure.example.test', '12345678000112');
    await read(offeringPath + '/' + offers[0], foreign.access).expect(404);
    await read(offeringPath, foreign.access).expect(200, {
      data: [],
      page: { next: null },
    });
  });

  it('checks the new association dates against other offerings of the same teacher', async () => {
    await create(policyPath, noMinimum).expect(201);
    const shiftId = await shift();
    const profile = await teacher();
    const mathematics = await subject('Matemática', '10');
    const physics = await subject('Física', '10');
    const id = await curriculum('Civil', 1);
    await put(
      structure(id),
      { shiftId, subjects: [place(mathematics, 1), place(physics, 2)] },
      1
    ).expect(200);
    const first = await create(offeringPath, {
      ...offerInput(id),
      endsOn: '2026-04-30',
    }).expect(201);
    const second = await create(offeringPath, {
      ...offerInput(id, 2026, 'B'),
      startsOn: '2026-05-01',
    }).expect(201);
    const longer = await create(offeringPath, offerInput(id, 2026, 'C')).expect(201);
    const meeting = { weekday: 'monday', startTime: '08:00' };
    const createLesson = (name: string) =>
      create(base + '/lessons', {
        name,
        subjectId: mathematics,
        teacherId: profile.id,
        durationMinutes: 60,
        semester: 1,
        meetings: [meeting],
      }).expect(201);
    const [firstLesson, secondLesson] = await Promise.all([
      createLesson('Aula curta'),
      createLesson('Aula tardia'),
    ]);
    const associate = (offering: { id: string }, lesson: { id: string }) =>
      offeringPath + '/' + offering.id + '/lessons/' + lesson.id;
    const initial = (lesson: { meetings: { id: string }[] }) => ({
      lessonVersion: 1,
      initialSchedule: {
        teacherId: profile.id,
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
    });
    await put(
      associate(first.body.data, firstLesson.body.data),
      initial(firstLesson.body.data),
      1
    )
      .expect(200)
      .expect('ETag', '"2"');
    await put(
      associate(second.body.data, secondLesson.body.data),
      initial(secondLesson.body.data),
      1
    )
      .expect(200)
      .expect('ETag', '"2"');

    const path = associate(longer.body.data, firstLesson.body.data);
    const key = randomUUID();
    await put(path, { lessonVersion: 2 }, 1, key)
      .expect(409)
      .expect(response => {
        expect(response.body.error.code).toBe('SCHEDULE_CONFLICT');
      });
    await read(offeringPath + '/' + longer.body.data.id)
      .expect(200, longer.body)
      .expect('ETag', '"1"');
    await read(offeringPath + '/' + longer.body.data.id + '/lessons').expect(200, {
      data: [],
      page: { next: null },
    });
    await read(base + '/operation-receipts')
      .set('Idempotency-Key', key)
      .query({ method: 'PUT', path })
      .expect(404);
  });

  // REGRESSION | retained R1 paths and versioned writes against mapped composition
  it('preserves unlinked operations and protects mapped curriculum writes and receipts', async () => {
    await create(policyPath, noMinimum).expect(201);
    const shiftId = await shift();
    const [mathematics, physics, chemistry] = await Promise.all([
      subject('Matemática'),
      subject('Física'),
      subject('Química'),
    ]);
    const id = await curriculum('Civil', 1);
    const path = base + '/curricula/' + id;
    const endpoint = structure(id);
    const relation = (subjectId: string) => path + '/subjects/' + subjectId;
    await http()
      .put(relation(mathematics))
      .auth(bearer, { type: 'bearer' })
      .set('If-Match', '"1"')
      .expect(204);
    const mapping = { shiftId, subjects: [place(mathematics, 1), place(physics, 2)] };
    await put(endpoint, mapping, 2).expect(200).expect('ETag', '"3"');

    const rename = (body: object, version: number, key: string) =>
      http()
        .patch(path)
        .auth(bearer, { type: 'bearer' })
        .set('Content-Type', 'application/merge-patch+json')
        .set('If-Match', etag(version))
        .set('Idempotency-Key', key)
        .send(body);
    const key = randomUUID();
    const renamed = await rename({ name: 'Engenharia Civil' }, 3, key).expect(200);
    await rename({ name: 'Engenharia Civil' }, 3, key).expect(200, renamed.body);
    await rename({ name: 'Não repetir' }, 3, key)
      .expect(409)
      .expect(response => {
        expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      });
    await rename({ name: 'Versão obsoleta' }, 3, randomUUID())
      .expect(409)
      .expect(response => {
        expect(response.body.error.code).toBe('VERSION_CONFLICT');
      });
    await read(base + '/operation-receipts')
      .set('Idempotency-Key', key)
      .query({ method: 'PATCH', path })
      .expect(200)
      .expect(response => {
        expect(response.body.data.result).toEqual(renamed.body.data);
        expect(renamed.headers['operation-receipt']).toContain(
          response.body.data.receiptId
        );
      });
    await rename({ yearsToComplete: 2 }, 4, randomUUID())
      .expect(422)
      .expect(response => {
        expect(response.body.error.code).toBe('ACADEMIC_MAPPING_REQUIRED');
      });

    await http()
      .delete(relation(mathematics))
      .auth(bearer, { type: 'bearer' })
      .set('If-Match', '"4"')
      .expect(400);
    await http()
      .delete(relation(mathematics))
      .auth(bearer, { type: 'bearer' })
      .set('If-Match', '"4"')
      .set('Idempotency-Key', randomUUID())
      .expect(422)
      .expect(response => {
        expect(response.body.error.code).toBe('ACADEMIC_MAPPING_REQUIRED');
      });
    await put(relation(chemistry), {}, 4)
      .expect(422)
      .expect(response => {
        expect(response.body.error.code).toBe('ACADEMIC_MAPPING_REQUIRED');
      });
    await http()
      .post('/curriculum/subject/remove')
      .auth(bearer, { type: 'bearer' })
      .send({ id, subjectsListToRemove: [mathematics] })
      .expect(422);
    const current = await read(endpoint).expect(200).expect('ETag', '"4"');
    expect(current.body.data).toMatchObject({
      readiness: 'ready',
      missingOrdinals: [],
      subjects: mapping.subjects,
    });
  });

  // REGRESSION | EGM-011-BE-01, AC-R12-005-04
  it('versions every affected offering on a mapped curriculum update and blocks a new write after closure', async () => {
    await create(policyPath, noMinimum).expect(201);
    const [mathematics, physics, shiftId] = await Promise.all([
      subject('Matemática', '10'),
      subject('Física', '10'),
      shift(),
    ]);
    const id = await curriculum('Civil', 1);
    const path = base + '/curricula/' + id;
    await put(
      structure(id),
      { shiftId, subjects: [place(mathematics, 1), place(physics, 2)] },
      1
    ).expect(200);
    const first = await create(offeringPath, offerInput(id)).expect(201);
    const second = await create(offeringPath, offerInput(id, 2027)).expect(201);
    const firstUrl = offeringPath + '/' + first.body.data.id;
    const secondUrl = offeringPath + '/' + second.body.data.id;
    const rename = (name: string, version: number, key: string) =>
      http()
        .patch(path)
        .auth(bearer, { type: 'bearer' })
        .set('Content-Type', 'application/merge-patch+json')
        .set('If-Match', etag(version))
        .set('Idempotency-Key', key)
        .send({ name });

    const key = randomUUID();
    const committed = await rename('Engenharia Civil', 3, key)
      .expect(200)
      .expect('ETag', '"4"');
    await read(firstUrl).expect(200, {
      data: { ...first.body.data, version: 2 },
      meta: { version: 2 },
    });
    const unaffectedByRefusal = await read(secondUrl).expect(200, {
      data: { ...second.body.data, version: 2 },
      meta: { version: 2 },
    });

    // FEAT-015 owns the closure command. Seed its final state in the real database.
    const repository = new MemoryAcademicStateRepository(app.database);
    await app.database.write(async () => {
      const row = repository.findOffering(organizationId, first.body.data.id)!;
      repository.saveOffering(organizationId, {
        ...row,
        state: 'concluded',
        version: row.version + 1,
        closedAt: '2026-06-30T20:00:00Z',
      });
    });
    const concluded = await read(firstUrl).expect(200).expect('ETag', '"3"');

    await rename('Engenharia Civil', 3, key)
      .expect(200, committed.body)
      .expect('Operation-Receipt', committed.headers['operation-receipt']);
    const refusedKey = randomUUID();
    await rename('Civil atualizado', 4, refusedKey)
      .expect(409)
      .expect(response => expect(response.body.error.code).toBe('OFFERING_CONCLUDED'));
    await read(path).expect(200, committed.body);
    await read(firstUrl).expect(200, concluded.body);
    await read(secondUrl).expect(200, unaffectedByRefusal.body);
    await read(base + '/operation-receipts')
      .set('Idempotency-Key', refusedKey)
      .query({ method: 'PATCH', path })
      .expect(404)
      .expect(response => expect(response.body.error.code).toBe('RECEIPT_UNAVAILABLE'));
  });
});
