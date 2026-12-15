import { provisionLegacyRole } from '../support/onboarding';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { createApplication as ApplicationFactory } from '@/main/app';

process.env.JWT_SECRET = 'r12-profile-authority-test-secret';
process.env.ENVIRONMENT = 'development';
let createApplication: typeof ApplicationFactory;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const password = 'Synthetic-Only-42';
const origin = 'http://localhost:4200';
const person = {
  name: { firstName: 'Ana', lastName: 'Martins' },
  birthday: '1990-01-30',
  address: {
    street: 'Rua Escola',
    avenue: 'Centro',
    city: 'São Paulo',
    zip: '01001000',
    number: 12,
    state: 'SP',
  },
};
const profiles = {
  administrator: { graduation: 'Gestão', salary: { amount: 3200 } },
  teacher: {
    graduation: 'Educação',
    academicTitle: 'Mestrado',
    salary: { amount: 3200 },
  },
  student: { paymentYear: 1200 },
  worker: { salary: { amount: 3200 } },
};

describe('R12-FR-017 — autoridade cadastral pela composição HTTP', () => {
  let app: ReturnType<typeof createApplication>, org: string, master: string;
  const api = () => request(app.http.getNativeServer());
  const onboard = (email: string, cnpj: string) =>
    api().post('/registerTenant').send({ email, cnpj, role: 'master', password });
  const login = (email: string, role: string, organizationId = org, secret = password) =>
    api()
      .post('/api/v1/auth/sessions')
      .set('Origin', origin)
      .send({ email, role, organizationId, password: secret });
  const bearer = (access: string) => 'Bearer ' + access;
  const get = (path: string, access = master) =>
    api()
      .get('/api/v1/' + path)
      .set('Authorization', bearer(access));
  const canonicalRegistration = (body: object, access = master, key = randomUUID()) =>
    api()
      .post('/api/v1/people/registrations')
      .set('Authorization', bearer(access))
      .set('Idempotency-Key', key)
      .send(body);
  const register = (body: object, access = master, key = randomUUID()) => {
    const input = body as { credential: { initialPassword?: string } };
    return input.credential.initialPassword !== undefined
      ? provisionLegacyRole(api(), access, body, key)
      : canonicalRegistration(body, access, key);
  };
  const patch = (path: string, value: object, access = master) =>
    api()
      .patch('/api/v1/' + path)
      .set('Authorization', bearer(access))
      .set('If-Match', '"1"')
      .set('Content-Type', 'application/merge-patch+json')
      .send(value);
  const remove = (id: string, access = master) =>
    api()
      .delete('/api/v1/people/' + id)
      .set('Authorization', bearer(access))
      .set('If-Match', '"1"');
  const registration = (role: keyof typeof profiles, email: string, initial = true) => ({
    mode: 'complete',
    role,
    person,
    profile: profiles[role],
    credential: { email, ...(initial ? { initialPassword: password } : {}) },
  });

  beforeEach(async () => {
    app = createApplication();
    const created = await onboard('master@example.test', '12345678000111');
    expect(created.status).toBe(201);
    org = created.body.masterId;
    master = (await login('master@example.test', 'master')).body.accessToken;
  });

  describe('PRD', () => {
    it.each(['student', 'teacher', 'worker'] as const)(
      'AC-R12-017-01/03: %s consulta os próprios dados, porém só o titular pode alterar a senha',
      async role => {
        const email = role + '@example.test';
        const created = await register(registration(role, email));
        expect(created.status).toBe(201);
        const { personId, profileId, membershipId } = created.body.data;
        const actor = (await login(email, role)).body.accessToken;
        const personBefore = (await get('people/' + personId)).body;
        const profilePath = 'profiles/' + role + '/' + profileId;
        const profileBefore = (await get(profilePath)).body;
        const credentialBefore = await app.authUserRepository.find(email);
        expect((await get('people/' + personId, actor)).status).toBe(200);
        expect((await get(profilePath, actor)).status).toBe(200);
        expect(
          (await get('memberships/' + membershipId + '/registration-data', actor)).status
        ).toBe(403);
        expect(
          (await patch('people/' + personId, { birthday: '1991-02-02' }, actor)).status
        ).toBe(403);
        expect((await patch(profilePath, profiles[role], actor)).status).toBe(403);
        expect(
          (await register(registration('administrator', 'other@example.test'), actor))
            .status
        ).toBe(403);
        expect((await remove(personId, actor)).status).toBe(403);
        expect(
          (
            await api()
              .patch('/user-' + role + '/' + profileId)
              .set('Authorization', bearer(actor))
              .send({ birthday: '1991-02-02' })
          ).status
        ).toBe(403);
        expect(
          (
            await api()
              .patch('/authUser')
              .set('Authorization', bearer(actor))
              .send({ email, authUserDataToUpdate: { email: 'changed@example.test' } })
          ).status
        ).toBe(403);
        expect((await get('people/' + personId)).body).toEqual(personBefore);
        expect((await get(profilePath)).body).toEqual(profileBefore);
        expect(await app.authUserRepository.find(email)).toEqual(credentialBefore);
        const changeByHolder = await api()
          .put('/api/v1/auth/credentials/password')
          .set('Origin', origin)
          .set('Authorization', bearer(actor))
          .send({ currentPassword: password, newPassword: 'Different-Password-2' });
        expect(changeByHolder.status).toBe(204);
        expect((await login(email, role, org, 'Different-Password-2')).status).toBe(201);
      }
    );

    it('AC-R12-017-02: administrador não altera pessoa master por outro papel; DELETE é integral', async () => {
      const adminEmail = 'admin@example.test';
      expect((await register(registration('administrator', adminEmail))).status).toBe(
        201
      );
      const admin = (await login(adminEmail, 'administrator')).body.accessToken;
      const masterEmail = 'master@example.test';
      const initialMaster = (await get('memberships')).body.data.find(
        (row: { role: string }) => row.role === 'master'
      );
      expect((await remove(initialMaster.personId)).status).toBe(403);
      const secondary = await register(registration('student', masterEmail, false));
      expect(secondary.status).toBe(201);
      const { personId, membershipId, profileId } = secondary.body.data;
      const before = (await get('memberships')).body;
      const profilePath = 'profiles/student/' + profileId;
      expect(
        (await patch('people/' + personId, { birthday: '1991-02-02' }, admin)).status
      ).toBe(403);
      const ordinary = await patch(profilePath, { paymentYear: 1300 }, admin);
      expect(ordinary.status).toBe(200);
      expect(ordinary.body.data.paymentYear).toBe(1300);
      expect(
        (
          await patch(
            'memberships/' + membershipId,
            { state: 'inactive', reason: 'saída' },
            admin
          )
        ).status
      ).toBe(403);
      expect(
        (await get('memberships/' + membershipId + '/registration-data', admin)).status
      ).toBe(403);
      expect(
        (
          await api()
            .patch('/user-student/' + profileId)
            .set('Authorization', bearer(admin))
            .send({ paymentYear: 1400 })
        ).status
      ).toBe(403);
      expect(
        (await register(registration('worker', masterEmail, false), admin)).status
      ).toBe(403);
      for (const token of [admin, master])
        expect((await remove(personId, token)).status).toBe(403);
      expect((await get('memberships')).body).toEqual(before);
      expect((await get(profilePath)).body.data.paymentYear).toBe(1300);
    });
  });

  describe('EDGE CASES', () => {
    it('vínculo estrangeiro e inexistente têm a mesma resposta sem projetar pessoa', async () => {
      const child = await register(registration('student', 'student@example.test'));
      expect(child.status).toBe(201);
      const other = await onboard('foreign@example.test', '12345678000122');
      const foreign = (await login('foreign@example.test', 'master', other.body.masterId))
        .body.accessToken;
      const path = (id: string) => 'memberships/' + id + '/registration-data';
      const a = await get(path(child.body.data.membershipId), foreign);
      const b = await get(path(randomUUID()), foreign);
      expect(a.status).toBe(404);
      expect(b.status).toBe(404);
      expect(a.body.error).toEqual({
        ...b.body.error,
        requestId: a.body.error.requestId,
      });
      expect(a.body).not.toHaveProperty('data');
    });

    it('nega replay ao perder vínculo ativo sem alterar registros publicados', async () => {
      const manager = await register(registration('administrator', 'admin@example.test'));
      expect(manager.status).toBe(201);
      const token = (await login('admin@example.test', 'administrator')).body.accessToken;
      const key = randomUUID();
      const body = registration('worker', 'worker@example.test');
      const committed = await register(body, token, key);
      expect(committed.status).toBe(201);
      expect(
        (
          await patch('memberships/' + manager.body.data.membershipId, {
            state: 'inactive',
            reason: 'fim de função',
          })
        ).status
      ).toBe(200);
      expect((await register(body, token, key)).status).toBe(401);
      expect(
        (await get('memberships/' + committed.body.data.membershipId)).body.data.state
      ).toBe('active');
    });
  });
});
