import request from 'supertest';
import { randomUUID } from 'crypto';
import type { createApplication as ApplicationFactory } from '@/main/app';
import { IdentityCredentials } from '@/modules/authentication-authorization-management/application/services/identity-credentials.facade';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import type { IdentityMaintenanceFacade } from '@/modules/authentication-authorization-management/application/public';
process.env.JWT_SECRET = 'people-coordinator-test-secret';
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

describe('FEAT-003 — coordinated Identity/People publication', () => {
  let application: ReturnType<typeof createApplication>,
    token: string,
    organization: string;
  const server = () => application.http.getNativeServer();
  const register = (email: string, key = randomUUID()) =>
    request(server())
      .post('/api/v1/people/registrations')
      .set('Authorization', 'Bearer ' + token)
      .set('Idempotency-Key', key)
      .send({
        mode: 'complete',
        role: 'student',
        credential: { email, initialPassword: password },
        person,
        profile: { paymentYear: 1200 },
      });
  beforeEach(async () => {
    application = createApplication();
    const onboarding = await request(server()).post('/registerTenant').send({
      email: 'master@example.test',
      password,
      role: 'master',
      cnpj: '12345678000111',
    });
    expect(onboarding.status).toBe(201);
    organization = onboarding.body.masterId;
    const session = await request(server())
      .post('/api/v1/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({
        email: 'master@example.test',
        password,
        role: 'master',
        organizationId: organization,
      });
    expect(session.status).toBe(201);
    token = session.body.accessToken;
  });
  it('REGRESSION: Identity publication failure discards People/person/profile/membership and replay together', async () => {
    const key = randomUUID();
    const fail = jest
      .spyOn(application.authUserRepository, 'create')
      .mockRejectedValueOnce(new Error('private storage detail'));
    const failed = await register('student@example.test', key);
    expect(failed.status).toBe(500);
    expect(failed.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(failed.body)).not.toContain('private storage detail');
    expect(await application.authUserRepository.find('student@example.test')).toBeNull();
    const members = await request(server())
      .get('/api/v1/memberships')
      .set('Authorization', 'Bearer ' + token);
    expect(
      members.body.data.some(
        (member: { email: string }) => member.email === 'student@example.test'
      )
    ).toBe(false);
    const profiles = await request(server())
      .get('/api/v1/profiles/student')
      .set('Authorization', 'Bearer ' + token);
    expect(profiles.body.data).toEqual([]);
    fail.mockRestore();
    const retry = await register('student@example.test', key);
    expect(retry.status).toBe(201);
    expect(retry.body.data.state).toBe('active');
    expect(
      await application.authUserRepository.find('student@example.test')
    ).not.toBeNull();
  });
  it('REGRESSION: rename failure preserves shared Person, credential hash, membership and existing session', async () => {
    const registration = await register('student@example.test');
    expect(registration.status).toBe(201);
    const personId = registration.body.data.personId;
    const before = await request(server())
      .get('/api/v1/people/' + personId)
      .set('Authorization', 'Bearer ' + token);
    const hash = (await application.authUserRepository.find('student@example.test'))!
      .password;
    const fail = jest
      .spyOn(application.authUserRepository, 'update')
      .mockRejectedValueOnce(new Error('private rename failure'));
    const failed = await request(server())
      .patch('/api/v1/people/' + personId)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', before.headers.etag)
      .send({ email: 'renamed@example.test' });
    expect(failed.status).toBe(500);
    fail.mockRestore();
    const after = await request(server())
      .get('/api/v1/people/' + personId)
      .set('Authorization', 'Bearer ' + token);
    expect(after.status).toBe(200);
    expect(after.body).toEqual(before.body);
    expect(after.headers.etag).toBe(before.headers.etag);
    expect(await application.authUserRepository.find('renamed@example.test')).toBeNull();
    expect(
      (await application.authUserRepository.find('student@example.test'))!.password
    ).toBe(hash);
    const member = await request(server())
      .get('/api/v1/memberships/' + registration.body.data.membershipId)
      .set('Authorization', 'Bearer ' + token);
    expect(member.body.data.email).toBe('student@example.test');
  });
  it('REGRESSION: adding another role cannot rewrite the stored short name when full names coincide', async () => {
    const originalName = { firstName: 'Ana Maria', lastName: 'Martins' };
    const addRole = (role: 'student' | 'worker', name: object, initial = false) =>
      request(server())
        .post('/api/v1/people/registrations')
        .set('Authorization', 'Bearer ' + token)
        .set('Idempotency-Key', randomUUID())
        .send({
          mode: 'complete',
          role,
          credential: {
            email: 'named@example.test',
            ...(initial ? { initialPassword: password } : {}),
          },
          person: { ...person, name },
          profile:
            role === 'student' ? { paymentYear: 1200 } : { salary: { amount: 3000 } },
        });
    const student = await addRole('student', originalName, true);
    expect(student.status).toBe(201);
    const personId = student.body.data.personId;
    const before = await request(server())
      .get('/api/v1/people/' + personId)
      .set('Authorization', 'Bearer ' + token);
    expect(before.body.data.name).toEqual({
      fullName: 'Ana Maria Martins',
      shortName: 'Ana Maria M',
    });
    const hash = (await application.authUserRepository.find('named@example.test'))!
      .password;
    const divergent = await addRole('worker', {
      firstName: 'Ana',
      middleName: 'Maria',
      lastName: 'Martins',
    });
    expect(divergent.status).toBe(409);
    expect(divergent.body.error.code).toBe('SHARED_PERSON_DATA_MISMATCH');
    const afterRefusal = await request(server())
      .get('/api/v1/people/' + personId)
      .set('Authorization', 'Bearer ' + token);
    expect(afterRefusal.body).toEqual(before.body);
    expect(afterRefusal.headers.etag).toBe(before.headers.etag);
    const worker = await addRole('worker', originalName);
    expect(worker.status).toBe(201);
    expect(worker.body.data.personId).toBe(personId);
    const afterReuse = await request(server())
      .get('/api/v1/people/' + personId)
      .set('Authorization', 'Bearer ' + token);
    expect(afterReuse.body).toEqual(before.body);
    expect(afterReuse.headers.etag).toBe(before.headers.etag);
    expect(
      (await application.authUserRepository.find('named@example.test'))!.password
    ).toBe(hash);
  });
  it.each(['email', 'name'] as const)(
    'REGRESSION: PATCH %s preserves the stored or explicitly supplied name representation',
    async field => {
      const registration = await request(server())
        .post('/api/v1/people/registrations')
        .set('Authorization', 'Bearer ' + token)
        .set('Idempotency-Key', randomUUID())
        .send({
          mode: 'complete',
          role: 'student',
          credential: { email: 'named@example.test', initialPassword: password },
          person: { ...person, name: { firstName: 'Ana Maria', lastName: 'Martins' } },
          profile: { paymentYear: 1200 },
        });
      expect(registration.status).toBe(201);
      const personId = registration.body.data.personId;
      const before = await request(server())
        .get('/api/v1/people/' + personId)
        .set('Authorization', 'Bearer ' + token);
      expect(before.body.data.name).toEqual({
        fullName: 'Ana Maria Martins',
        shortName: 'Ana Maria M',
      });
      const hash = (await application.authUserRepository.find('named@example.test'))!
        .password;
      const patch =
        field === 'email'
          ? { email: 'renamed@example.test' }
          : { name: { firstName: 'Maria Clara', lastName: 'Souza' } };
      const updated = await request(server())
        .patch('/api/v1/people/' + personId)
        .set('Authorization', 'Bearer ' + token)
        .set('Content-Type', 'application/merge-patch+json')
        .set('If-Match', before.headers.etag)
        .send(patch);
      expect(updated.status).toBe(200);
      const nextVersion = before.body.meta.version + 1;
      const expectedName =
        field === 'email'
          ? before.body.data.name
          : {
              fullName: 'Maria Clara Souza',
              shortName: 'Maria Clara S',
            };
      const expectedEmail =
        field === 'email' ? 'renamed@example.test' : 'named@example.test';
      expect(updated.body).toEqual({
        data: {
          ...before.body.data,
          email: expectedEmail,
          name: expectedName,
          version: nextVersion,
        },
        meta: { version: nextVersion },
      });
      expect(updated.headers.etag).toBe('"' + nextVersion + '"');
      const after = await request(server())
        .get('/api/v1/people/' + personId)
        .set('Authorization', 'Bearer ' + token);
      expect(after.body).toEqual(updated.body);
      expect(after.headers.etag).toBe(updated.headers.etag);
      expect((await application.authUserRepository.find(expectedEmail))!.password).toBe(
        hash
      );
      if (field === 'email')
        expect(
          await application.authUserRepository.find('named@example.test')
        ).toBeNull();
    }
  );
  it('PRD: maintenance facade returns only identity references and preserves secret when renaming', async () => {
    await register('student@example.test');
    const facade: IdentityMaintenanceFacade = new IdentityCredentials(
      application.authUserRepository,
      new AuthUserService()
    );
    const hash = (await application.authUserRepository.find('student@example.test'))!
      .password;
    expect(await facade.lookup('student@example.test')).toEqual({
      email: 'student@example.test',
    });
    await application.unitOfWork.write(() =>
      facade.rename('student@example.test', 'renamed@example.test')
    );
    expect(await facade.lookup('renamed@example.test')).toEqual({
      email: 'renamed@example.test',
    });
    expect(
      (await application.authUserRepository.find('renamed@example.test'))!.password
    ).toBe(hash);
    await expect(
      facade.changeOwnPassword(
        { email: 'master@example.test' },
        'renamed@example.test',
        'DifferentPassword123!'
      )
    ).rejects.toMatchObject({ kind: 'FORBIDDEN' });
    expect(
      (await application.authUserRepository.find('renamed@example.test'))!.password
    ).toBe(hash);
  });
});
