import { provisionLegacyRole } from '../support/onboarding';
import { randomUUID } from 'crypto';
import request from 'supertest';

process.env.JWT_SECRET = 'academic-policy-test-secret';
process.env.ENVIRONMENT = 'development';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const base = '/api/v1';
const path = base + '/academic/policies';
const receiptPath = base + '/operation-receipts';
const origin = 'http://localhost:4200';
const password = 'Password123!';
const noMinimum = {
  requireGrade: false,
  requireAttendance: false,
  recoveryMode: 'none',
};
const person = {
  name: { firstName: 'Ana', lastName: 'Silva' },
  address: {
    street: 'Rua Escola',
    avenue: 'Centro',
    city: 'São Paulo',
    zip: '01001000',
    number: 12,
    state: 'SP',
  },
  birthday: '1990-01-30',
};
const now = new Date('2026-11-25T12:00:00.000Z');

describe('R1.2 historical school academic policy', () => {
  let app: ReturnType<typeof createApplication>;
  let master: string;
  let foreignMaster: string;
  let administrator: string;
  let teacher: string;

  const http = () => request(app.http.getNativeServer());
  const login = async (email: string, role: string, organizationId: string) => {
    const response = await http()
      .post(base + '/auth/sessions')
      .set('Origin', origin)
      .send({ email, password, role, organizationId })
      .expect(201);
    return response.body.accessToken as string;
  };
  const school = async (email: string, cnpj: string) => {
    const response = await http()
      .post('/registerTenant')
      .send({ email, password, role: 'master', cnpj })
      .expect(201);
    return response.body.masterId as string;
  };
  const registerRole = async (
    role: 'administrator' | 'teacher',
    organization: string
  ) => {
    const email = role + '@policy.example.test';
    const registration = await provisionLegacyRole(
      http(),
      master,
      {
        mode: 'complete',
        role,
        credential: { email, initialPassword: password },
        person,
        profile: {
          graduation: 'Matemática',
          salary: { amount: 5000 },
          ...(role === 'teacher' ? { academicTitle: 'Mestrado' } : {}),
        },
      },
      randomUUID()
    );
    expect(registration.status).toBe(201);
    return login(email, role, organization);
  };
  const create = (body: object, bearer = master, key = randomUUID() as string) =>
    http()
      .post(path)
      .auth(bearer, { type: 'bearer' })
      .set('Origin', origin)
      .set('Idempotency-Key', key)
      .send(body);
  const read = (url = path, bearer = master) =>
    http().get(url).auth(bearer, { type: 'bearer' });
  const findReceipt = (key: string, bearer = master) =>
    read(receiptPath, bearer).set('Idempotency-Key', key).query({ method: 'POST', path });

  beforeEach(async () => {
    app = createApplication({ clock: () => now });
    const email = 'master@policy.example.test';
    const organization = await school(email, '12345678000111');
    master = await login(email, 'master', organization);
    administrator = await registerRole('administrator', organization);
    teacher = await registerRole('teacher', organization);
    const foreignEmail = 'foreign@policy.example.test';
    const foreign = await school(foreignEmail, '12345678000112');
    foreignMaster = await login(foreignEmail, 'master', foreign);
  });

  // PRD | AC-R12-010-01/02/03
  it('creates the four explicit modes and preserves historical school records and versions', async () => {
    await read().expect(200, { data: [], page: { next: null } });
    const missing = await read(path + '/current').expect(404);
    expect(missing.body.error.code).toBe('POLICY_MISSING');

    const policies = [
      noMinimum,
      {
        ...noMinimum,
        requireGrade: true,
        minimumGradePercent: '60.000000000001',
        recoveryMode: 'replace_final',
      },
      {
        ...noMinimum,
        requireAttendance: true,
        minimumAttendancePercent: '0',
        recoveryMode: 'replace_lowest',
      },
      {
        ...noMinimum,
        requireGrade: true,
        minimumGradePercent: '60.00',
        requireAttendance: true,
        minimumAttendancePercent: '100.000000000000',
      },
    ];
    const history = [];
    for (const [index, criteria] of policies.entries()) {
      const version = index + 1;
      const response = await create(criteria, index === 0 ? master : administrator)
        .expect(201)
        .expect('ETag', `"${version}"`)
        .expect('Cache-Control', 'no-store');
      expect(response.body).toEqual({
        data: {
          id: expect.any(String),
          version,
          createdAt: now.toISOString(),
          ...criteria,
        },
        meta: { version },
      });
      history.push(response.body.data);
      await read(path + '/current')
        .expect(200, response.body)
        .expect('ETag', `"${version}"`);
    }

    for (const policy of history) {
      await read(path + '/' + policy.id)
        .expect(200, { data: policy, meta: { version: policy.version } })
        .expect('ETag', `"${policy.version}"`);
    }
    await read().expect(200, { data: history.reverse(), page: { next: null } });
    for (const absent of [
      'dfc024f0-56fd-11ea-bc55-0242ac130003',
      '0191531e-6d0c-7d08-83cf-8ea6660fe9c7',
    ]) {
      const missingPolicy = await read(path + '/' + absent).expect(404);
      expect(missingPolicy.body.error.code).toBe('NOT_FOUND');
    }
    await read(path + '/invalid').expect(400);
    await read(path + '/current', foreignMaster).expect(404);
    await read(path + '/' + history[0].id, foreignMaster).expect(404);
    await read(path, foreignMaster).expect(200, { data: [], page: { next: null } });
  });

  // EDGE CASES | explicit criteria and authorization before history or replay
  it('refuses unauthenticated and non-management access and rejects invalid config without writes', async () => {
    await http().get(path).expect(401);
    await read(path, teacher).expect(403);
    await read(path + '/current', teacher).expect(403);
    await create(noMinimum, teacher).expect(403);
    const invalid = [
      { requireGrade: false, requireAttendance: false },
      { ...noMinimum, requireGrade: true },
      { ...noMinimum, requireAttendance: true },
      { ...noMinimum, requireGrade: 'true' },
      { ...noMinimum, minimumGradePercent: '0' },
      { ...noMinimum, requireGrade: true, minimumGradePercent: 60 },
      { ...noMinimum, requireGrade: true, minimumGradePercent: '100.000000000001' },
      { ...noMinimum, requireAttendance: true, minimumAttendancePercent: '-1' },
      { ...noMinimum, recoveryMode: 'all' },
      { ...noMinimum, version: 40 },
    ];
    const key = randomUUID();
    for (const body of invalid) {
      const response = await create(body, master, key).expect(422);
      expect(response.body.error).toEqual({
        code: 'INVALID_POLICY',
        message: expect.any(String),
        requestId: response.headers['x-request-id'],
      });
      expect(response.headers['operation-receipt']).toBeUndefined();
    }
    await create(noMinimum, master, 'short').expect(400);
    const malformed = await http()
      .post(path)
      .auth(master, { type: 'bearer' })
      .set('Content-Type', 'application/json')
      .send('{"requireGrade":false,}')
      .expect(400);
    expect(malformed.body.error.code).toBe('BAD_REQUEST');
    await findReceipt(key).expect(404);
    await read().expect(200, { data: [], page: { next: null } });
    await create(noMinimum, master, key).expect(201).expect('ETag', '"1"');
  });

  it('proves replay and recovery reuse the original committed snapshot after a later policy', async () => {
    const key = randomUUID();
    // Recover immediately by the original address when the create response was lost.
    const first = await create(noMinimum, master, key).expect(201);
    const recoveredByAddress = await findReceipt(key).expect(200);
    const location = receiptPath + '/' + recoveredByAddress.body.data.receiptId;
    expect(recoveredByAddress.body.data.result).toEqual(first.body.data);
    expect(first.headers['operation-receipt']).toBe(location);
    expect(first.headers['access-control-expose-headers']).toContain('Operation-Receipt');
    const later = await create({ ...noMinimum, recoveryMode: 'replace_lowest' }).expect(
      201
    );
    await create(noMinimum, master, key)
      .expect(201, first.body)
      .expect('ETag', '"1"')
      .expect('Operation-Receipt', location);
    const changed = await create(
      { ...noMinimum, recoveryMode: 'replace_final' },
      master,
      key
    ).expect(409);
    expect(changed.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const recovered = await read(location).expect(200).expect('ETag', '"1"');
    expect(recovered.body).toEqual({
      data: {
        receiptId: location.split('/').at(-1),
        operationId: 'createAcademicPolicy',
        state: 'committed',
        committedAt: now.toISOString(),
        expiresAt: '2026-11-26T12:00:00.000Z',
        resourceIds: [first.body.data.id],
        result: first.body.data,
      },
      meta: { version: 1 },
    });
    await findReceipt(key).expect(200, recovered.body);
    await findReceipt(key, foreignMaster).expect(404);
    await read(location, administrator).expect(404);
    const laterReceipt = await read(later.headers['operation-receipt'])
      .expect(200)
      .expect('ETag', '"1"');
    expect(laterReceipt.body.meta.version).toBe(1);
    expect(laterReceipt.body.data.result).toEqual(later.body.data);
    expect(laterReceipt.body.data.result.version).toBe(2);
    await read(path + '/current').expect(200, later.body);
    const list = await read().expect(200);
    expect(list.body.data).toHaveLength(2);
  });

  // REGRESSION | replay order before validation of changed inputs
  it('conflicts for a previously committed key even when the changed body has invalid criteria', async () => {
    const key = randomUUID();
    const original = await create(noMinimum, master, key).expect(201);
    const invalid = { ...noMinimum, requireGrade: true };
    const conflict = await create(invalid, master, key).expect(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    await create(invalid).expect(422);
    const rawWithOverflow = (idempotencyKey: string) =>
      http()
        .post(path)
        .auth(master, { type: 'bearer' })
        .set('Idempotency-Key', idempotencyKey)
        .set('Content-Type', 'application/json')
        .send('{"requireGrade":true,"minimumGradePercent":1e500}');
    await rawWithOverflow(key).expect(409);
    await rawWithOverflow(randomUUID()).expect(422);
    await read(path + '/current').expect(200, original.body);
  });

  it('replays equivalent exact minimum percentages and returns the original representation', async () => {
    const key = randomUUID();
    const input = { ...noMinimum, requireGrade: true, minimumGradePercent: '60.000' };
    const original = await create(input, master, key).expect(201);
    await create({ ...input, minimumGradePercent: '60' }, master, key)
      .expect(201, original.body)
      .expect('Operation-Receipt', original.headers['operation-receipt']);
    const outOfRange = { ...input, minimumGradePercent: '60.0000000000000' };
    await create(outOfRange, master, key).expect(409);
  });

  it('returns the authorized current policy for each school even when versions match', async () => {
    const first = await create(noMinimum).expect(201).expect('ETag', '"1"');
    const second = await create(
      { ...noMinimum, recoveryMode: 'replace_lowest' },
      foreignMaster
    )
      .expect(201)
      .expect('ETag', '"1"');
    await read(path + '/current')
      .set('If-None-Match', '"1"')
      .expect(200, first.body);
    await read(path + '/current', foreignMaster)
      .set('If-None-Match', '"1"')
      .expect(200, second.body);
  });

  it('serializes concurrent publications and binds pagination to the authorized snapshot', async () => {
    const writes = await Promise.all([
      create(noMinimum).expect(201),
      create({ ...noMinimum, recoveryMode: 'replace_final' }, administrator).expect(201),
    ]);
    expect(writes.map(response => response.body.meta.version).sort()).toEqual([1, 2]);
    const first = await read().query({ 'page[size]': 1 }).expect(200);
    const cursor: string = first.body.page.next;
    expect(cursor).toEqual(expect.any(String));
    expect(first.body.data.map((policy: { version: number }) => policy.version)).toEqual([
      2,
    ]);
    const second = await read()
      .query({ 'page[size]': 1, 'page[after]': cursor })
      .expect(200);
    expect(second.body.data.map((policy: { version: number }) => policy.version)).toEqual(
      [1]
    );
    expect(second.body.page.next).toBeNull();
    await read(path, administrator)
      .query({ 'page[size]': 1, 'page[after]': cursor })
      .expect(400);
    await read(path, foreignMaster)
      .query({ 'page[size]': 1, 'page[after]': cursor })
      .expect(400);
    await read().query({ 'page[size]': 101 }).expect(400);
    await create(noMinimum).expect(201).expect('ETag', '"3"');
    const stale = await read()
      .query({ 'page[size]': 1, 'page[after]': cursor })
      .expect(409);
    expect(stale.body.error.code).toBe('CURSOR_STALE');
  });
});
