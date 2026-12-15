import { provisionLegacyRole } from '../support/onboarding';
import request from 'supertest';
import { randomUUID } from 'crypto';
import type { createApplication as ApplicationFactory } from '@/main/app';
process.env.JWT_SECRET = 'people-lifecycle-test-secret';
process.env.ENVIRONMENT = 'development';
let createApplication: typeof ApplicationFactory;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});
const password = 'Password123!';
const person = {
  name: { firstName: 'Ana', lastName: 'Martins' },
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
describe('FEAT-003 lifecycle through app.ts', () => {
  let a: ReturnType<typeof createApplication>, token: string, org: string;
  const server = () => a.http.getNativeServer();
  const login = (email: string, role: string, organizationId = org) =>
    request(server())
      .post('/api/v1/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({ email, password, organizationId, role });
  const get = (path: string, access = token) =>
    request(server())
      .get('/api/v1/' + path)
      .set('Authorization', 'Bearer ' + access);
  const reg = (email: string, role = 'student', initial = true, mode = 'complete') => {
    const body = {
      mode,
      role,
      credential: { email, ...(initial ? { initialPassword: password } : {}) },
      person,
      ...(mode === 'complete'
        ? {
            profile:
              role === 'student' ? { paymentYear: 1200 } : { salary: { amount: 3000 } },
          }
        : {}),
    };
    const key = randomUUID();
    return initial
      ? provisionLegacyRole(request(server()), token, body, key)
      : request(server())
          .post('/api/v1/people/registrations')
          .set('Authorization', 'Bearer ' + token)
          .set('Idempotency-Key', key)
          .send(body);
  };
  const patch = (id: string, state: string, version: number) =>
    request(server())
      .patch('/api/v1/memberships/' + id)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"' + version + '"')
      .send({ state, reason: 'Revisão institucional' });
  const remove = (id: string, version = 1) =>
    request(server())
      .delete('/api/v1/people/' + id)
      .set('Authorization', 'Bearer ' + token)
      .set('If-Match', '"' + version + '"');
  const master = (extra: object = {}) =>
    request(server())
      .post('/user-master')
      .set('Authorization', 'Bearer ' + token)
      .send({ creationMode: 'full', email: 'master@example.test', ...person, ...extra });
  beforeEach(async () => {
    a = createApplication();
    const r = await request(server()).post('/registerTenant').send({
      email: 'master@example.test',
      password,
      role: 'master',
      cnpj: '12345678000111',
    });
    expect(r.status).toBe(201);
    org = r.body.masterId;
    token = (await login('master@example.test', 'master')).body.accessToken;
  });
  it('AC-FR-014-01/005-05: pending email resumes identical person and membership', async () => {
    const p = await reg('PENDING@example.test', 'student', true, 'partial');
    expect(p.status).toBe(201);
    const m = await get('memberships/' + p.body.data.membershipId);
    expect(m.body.data.email).toBe('pending@example.test');
    const full = await reg(m.body.data.email, 'student', false);
    expect(full.status).toBe(200);
    expect(full.body.data).toMatchObject({
      personId: p.body.data.personId,
      membershipId: p.body.data.membershipId,
      state: 'active',
    });
  });
  it('D-032: inactive requires pending review before complete activation', async () => {
    const r = await reg('student@example.test'),
      id = r.body.data.membershipId;
    expect((await patch(id, 'inactive', 1)).status).toBe(200);
    expect((await reg('student@example.test', 'student', false)).status).toBe(422);
    expect((await reg('student@example.test', 'student', false, 'partial')).status).toBe(
      422
    );
    expect((await get('memberships/' + id)).body.data.state).toBe('inactive');
    expect((await patch(id, 'pending', 2)).body.data.state).toBe('pending');
    expect((await login('student@example.test', 'student')).status).toBe(403);
    const full = await reg('student@example.test', 'student', false);
    expect(full.status).toBe(200);
    expect(full.body.data).toEqual(r.body.data);
  });
  it('D-033: DELETE preserves external master, secret/profile/history and revokes only local sessions', async () => {
    const b = await request(server()).post('/registerTenant').send({
      email: 'shared@example.test',
      password,
      role: 'master',
      cnpj: '12345678000122',
    });
    const bt = (await login('shared@example.test', 'master', b.body.masterId)).body
      .accessToken;
    const r = await provisionLegacyRole(
        request(server()),
        token,
        {
          mode: 'complete',
          role: 'student',
          credential: { email: 'shared@example.test' },
          person,
          profile: { paymentYear: 1200 },
        },
        randomUUID()
      ),
      w = await reg('shared@example.test', 'worker', false);
    const at = (await login('shared@example.test', 'student')).body.accessToken;
    const secret = await a.authUserRepository.find('shared@example.test');
    expect((await remove(r.body.data.personId, 9)).status).toBe(409);
    expect((await remove(r.body.data.personId)).status).toBe(204);
    const history = (await get('memberships/' + r.body.data.membershipId)).body.data;
    expect(history).toMatchObject({ state: 'inactive', endedAt: expect.any(String) });
    expect((await get('memberships/' + w.body.data.membershipId)).body.data.state).toBe(
      'inactive'
    );
    expect((await get('people', at)).status).toBe(401);
    expect((await get('people', bt)).status).toBe(200);
    expect(await a.authUserRepository.find('shared@example.test')).toEqual(secret);
    expect((await get('profiles/student/' + r.body.data.profileId)).status).toBe(200);
    expect((await remove(r.body.data.personId)).status).toBe(204);
    expect((await get('memberships/' + r.body.data.membershipId)).body.data).toEqual(
      history
    );
  });
  it('D-033: failure after candidate persistence rolls back all roles and session revocation', async () => {
    const r = await reg('shared@example.test');
    const worker = await reg('shared@example.test', 'worker', false);
    const session = (await login('shared@example.test', 'student')).body.accessToken;
    const original = a.tenantRepository.update.bind(a.tenantRepository);
    const spy = jest
      .spyOn(a.tenantRepository, 'update')
      .mockImplementationOnce(original)
      .mockImplementationOnce(async (id, t) => {
        await original(id, t);
        throw Error('candidate failure');
      });
    expect((await remove(r.body.data.personId)).status).toBe(500);
    spy.mockRestore();
    expect((await get('memberships/' + r.body.data.membershipId)).body.data.state).toBe(
      'active'
    );
    expect(
      (await get('memberships/' + worker.body.data.membershipId)).body.data.state
    ).toBe('active');
    expect((await get('people', session)).status).toBe(200);
  });
  it('D-023/D-033: own completion reuses reservation and local master blocks whole DELETE', async () => {
    const m = (await get('memberships')).body.data[0];
    expect((await get('people/' + m.personId)).status).toBe(404);
    const r = await master();
    expect(r.status).toBe(201);
    expect((await get('profiles/master/' + r.body.id)).body.data).toMatchObject({
      personId: m.personId,
      cnpj: '12345678000111',
    });
    await reg('master@example.test', 'student', false);
    expect((await remove(m.personId)).status).toBe(403);
    expect(
      (await get('memberships')).body.data.every(
        (x: { state: string }) => x.state === 'active'
      )
    ).toBe(true);
    expect((await master()).status).toBe(409);
  });
  it('D-023: refuses foreign target, password/CNPJ override and future birth without partial publication', async () => {
    expect((await master({ email: 'other@example.test' })).status).toBe(403);
    for (const extra of [{ cnpj: '12345678000122' }, { password }, { role: 'master' }])
      expect((await master(extra)).status).toBe(400);
    const m = (await get('memberships')).body.data[0];
    expect((await master({ birthday: '2099-01-01' })).status).toBe(422);
    expect((await get('people/' + m.personId)).status).toBe(404);
    expect((await get('profiles/master')).body.data).toEqual([]);
    expect((await master()).status).toBe(201);
  });
  it('D-033/BR-001: collective deletion ignores page limits, refuses own/foreign targets and inactivates a pending local person', async () => {
    for (let n = 0; n < 26; n++)
      expect(
        (await reg(`pending${n}@example.test`, 'student', true, 'partial')).status
      ).toBe(201);
    const r = await reg('last@example.test');
    const worker = await reg('last@example.test', 'worker', false);
    const first = await get('memberships');
    expect(first.body.data).toHaveLength(25);
    expect(first.body.page.next).toBeTruthy();
    const own = (await login('last@example.test', 'student')).body.accessToken;
    expect(
      (
        await request(server())
          .delete('/api/v1/people/' + r.body.data.personId)
          .set('Authorization', 'Bearer ' + own)
          .set('If-Match', '"1"')
      ).status
    ).toBe(403);
    expect((await remove(randomUUID())).status).toBe(404);
    const pending = (await get('memberships?state=pending')).body.data[0];
    expect((await remove(pending.personId)).status).toBe(204);
    expect((await get('memberships/' + pending.id)).body.data.state).toBe('inactive');
    expect((await remove(r.body.data.personId)).status).toBe(204);
    expect(
      (await get('memberships/' + worker.body.data.membershipId)).body.data.state
    ).toBe('inactive');
    expect((await get('memberships/' + pending.id)).body.data.state).toBe('inactive');
  });
  it('D-023: shared person mismatch and intermediate profile failure never publish a partial master', async () => {
    const existing = await reg('master@example.test', 'student', false);
    expect(
      (await master({ name: { firstName: 'Maria', lastName: 'Silva' } })).status
    ).toBe(409);
    expect(
      (await get('people/' + existing.body.data.personId)).body.data.name.fullName
    ).toBe('Ana Martins');
    // Fail after person was assigned inside the candidate, at profile persistence.
    const originalSet = Map.prototype.set;
    const spy = jest.spyOn(Map.prototype, 'set').mockImplementation(function (
      this: Map<unknown, unknown>,
      key: unknown,
      value: unknown
    ) {
      if (value && typeof value === 'object' && 'cnpj' in value && 'userId' in value)
        throw Error('synthetic secret failure');
      return originalSet.call(this, key, value);
    });
    const failed = await master();
    spy.mockRestore();
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain('secret');
    expect((await get('profiles/master')).body.data).toEqual([]);
    expect((await master()).status).toBe(201);
  });
  it('D-033: administrator may collectively deactivate their own multiple roles in one authorized operation', async () => {
    const admin = await provisionLegacyRole(
      request(server()),
      token,
      {
        mode: 'complete',
        role: 'administrator',
        credential: { email: 'admin@example.test', initialPassword: password },
        person,
        profile: { graduation: 'Administração', salary: { amount: 5000 } },
      },
      randomUUID()
    );
    expect(admin.status).toBe(201);
    const student = await reg('admin@example.test', 'student', false);
    const session = await login('admin@example.test', 'administrator');
    const result = await request(server())
      .delete('/api/v1/people/' + admin.body.data.personId)
      .set('Authorization', 'Bearer ' + session.body.accessToken)
      .set('If-Match', '"1"');
    expect(result.status).toBe(204);
    for (const membershipId of [
      admin.body.data.membershipId,
      student.body.data.membershipId,
    ])
      expect((await get('memberships/' + membershipId)).body.data.state).toBe('inactive');
    expect((await get('people', session.body.accessToken)).status).toBe(401);
  });
  describe('REGRESSION FR-015 — authorized person labels', () => {
    it('AC-FR-015-01/04: list/detail/write labels follow stable person IDs across roles and rename', async () => {
      const student = await reg('dual@example.test');
      const worker = await reg('dual@example.test', 'worker', false);
      const expected = { id: student.body.data.personId, displayName: 'Ana Martins' };
      for (const registration of [student, worker]) {
        const { membershipId, profileId, role } = registration.body.data;
        expect((await get('memberships/' + membershipId)).body.data.person).toEqual(
          expected
        );
        expect(
          (await get('profiles/' + role + '/' + profileId)).body.data.person
        ).toEqual(expected);
      }
      const renamed = await request(server())
        .patch('/api/v1/people/' + expected.id)
        .set('Authorization', 'Bearer ' + token)
        .set('Content-Type', 'application/merge-patch+json')
        .set('If-Match', '"1"')
        .send({ name: { firstName: 'Ána', middleName: 'Maria', lastName: 'Ávila' } });
      expect(renamed.status).toBe(200);
      expected.displayName = 'Ána Maria Ávila';
      const updated = await request(server())
        .patch('/api/v1/profiles/student/' + student.body.data.profileId)
        .set('Authorization', 'Bearer ' + token)
        .set('Content-Type', 'application/merge-patch+json')
        .set('If-Match', '"1"')
        .send({ paymentYear: 1500 });
      expect(updated.status).toBe(200);
      expect(updated.body.data.person).toEqual(expected);
      const inactive = await patch(worker.body.data.membershipId, 'inactive', 1);
      expect(inactive.status).toBe(200);
      expect(inactive.body.data.person).toEqual(expected);
      const listed = await get('memberships');
      for (const member of listed.body.data.filter(
        (m: { personId: string }) => m.personId === expected.id
      ))
        expect(member.person).toEqual(expected);
      expect((await get('profiles/worker')).body.data[0].person).toEqual(expected);
      expect(
        (await get('profiles/student/' + student.body.data.profileId)).body.data.person
      ).toEqual(expected);
    });
    it('AC-FR-015-01/04: a partial with person has a label and the initial master resolves its label on completion', async () => {
      const initial = (await get('memberships')).body.data[0];
      expect(initial.person).toEqual({ id: initial.personId, displayName: null });
      const pending = await reg('pending@example.test', 'student', true, 'partial');
      const id = pending.body.data.membershipId;
      expect((await get('memberships/' + id)).body.data.person).toEqual({
        id: pending.body.data.personId,
        displayName: 'Ana Martins',
      });
      const completed = await reg('pending@example.test', 'student', false);
      expect(completed.body.data.personId).toBe(pending.body.data.personId);
      expect((await get('memberships/' + id)).body.data.person).toEqual({
        id: pending.body.data.personId,
        displayName: 'Ana Martins',
      });
      expect((await master()).status).toBe(201);
      expect((await get('profiles/master')).body.data[0].person).toEqual({
        id: initial.personId,
        displayName: 'Ana Martins',
      });
    });
    it('AC-FR-015-02/05: pagination preserves homonym pairs and filters without widening self access', async () => {
      const first = await reg('first@example.test');
      const second = await reg('second@example.test');
      const ids = [first.body.data.personId, second.body.data.personId].sort();
      const observed: string[] = [];
      let path = 'profiles/student?page%5Bsize%5D=1';
      while (path) {
        const page = await get(path);
        expect(page.status).toBe(200);
        for (const profile of page.body.data) {
          expect(profile.person).toEqual({
            id: profile.personId,
            displayName: 'Ana Martins',
          });
          observed.push(profile.personId);
        }
        path = page.body.page.next
          ? 'profiles/student?page%5Bsize%5D=1&page%5Bafter%5D=' + page.body.page.next
          : '';
      }
      expect(observed.sort()).toEqual(ids);
      const self = (await login('first@example.test', 'student')).body.accessToken;
      for (const path of ['memberships', 'profiles/student']) {
        const response = await get(path, self);
        expect(response.body.data).toHaveLength(1);
        expect(response.body.data[0].person).toEqual({
          id: first.body.data.personId,
          displayName: 'Ana Martins',
        });
      }
      expect(
        (await get('memberships/' + second.body.data.membershipId, self)).status
      ).toBe(404);
      expect(
        (await get('profiles/student/' + second.body.data.profileId, self)).status
      ).toBe(404);
      await patch(second.body.data.membershipId, 'inactive', 1);
      const inactive = await get('memberships?state=inactive&page%5Bsize%5D=1');
      expect(inactive.body.data).toHaveLength(1);
      expect(inactive.body.data[0].person.id).toBe(second.body.data.personId);
    });
    it('AC-FR-015-02/06: labels never authorize derived writes or expose foreign resources', async () => {
      const local = await reg('local@example.test');
      const other = await request(server()).post('/registerTenant').send({
        email: 'foreign@example.test',
        password,
        role: 'master',
        cnpj: '98765432000199',
      });
      expect(other.status).toBe(201);
      const foreign = (await login('foreign@example.test', 'master', other.body.masterId))
        .body.accessToken;
      expect(
        (await get('memberships/' + local.body.data.membershipId, foreign)).status
      ).toBe(404);
      expect(
        (await get('profiles/student/' + local.body.data.profileId, foreign)).status
      ).toBe(404);
      for (const path of [
        'memberships/' + local.body.data.membershipId,
        'profiles/student/' + local.body.data.profileId,
      ]) {
        const before = await get(path);
        const response = await request(server())
          .patch('/api/v1/' + path)
          .set('Authorization', 'Bearer ' + token)
          .set('If-Match', before.headers.etag)
          .set('Content-Type', 'application/merge-patch+json')
          .send({ person: { id: local.body.data.personId, displayName: 'Injected' } });
        expect(response.status).toBe(400);
        expect((await get(path)).body).toEqual(before.body);
        expect(Object.keys(before.body.data.person).sort()).toEqual([
          'displayName',
          'id',
        ]);
      }
    });
  });
  describe('REGRESSION canonical HTTP errors — B1-HTTP-001/002', () => {
    const assertError = (response: request.Response, code: string) => {
      expect(response.headers['content-type']).toMatch(/application\/json/);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toEqual({
        error: {
          code,
          message: expect.any(String),
          requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        },
      });
      expect(response.headers['x-request-id']).toBe(response.body.error.requestId);
      expect(JSON.stringify(response.body)).not.toMatch(
        /stack|SyntaxError|synthetic|password/i
      );
    };
    it.each([
      ['post', 'people/registrations', 'application/json', 'INVALID_REQUEST'],
      ['patch', 'people/' + randomUUID(), 'application/merge-patch+json', 'BAD_REQUEST'],
      ['patch', 'memberships/' + randomUUID(), 'application/merge-patch+json', 'BAD_REQUEST'],
      ['patch', 'profiles/student/' + randomUUID(), 'application/merge-patch+json', 'BAD_REQUEST'],
    ] as const)(
      'invalid JSON in %s %s follows ErrorEnvelope before the handler',
      async (method, path, type, code) => {
        const response = await request(server())
          [method]('/api/v1/' + path)
          .set('Authorization', 'Bearer ' + token)
          .set('Content-Type', type)
          .send('{"mode":');
        expect(response.status).toBe(400);
        assertError(response, code);
      }
    );
    it.each(['people', 'memberships', 'profiles/student'])(
      'publication boundary failure for %s follows ErrorEnvelope',
      async path => {
        const failure = jest
          .spyOn(a.database, 'write')
          .mockRejectedValueOnce(new Error('synthetic publication failure'));
        try {
          const response = await get(path);
          expect(response.status).toBe(500);
          assertError(response, 'INTERNAL_ERROR');
        } finally {
          failure.mockRestore();
        }
      }
    );
  });
});
