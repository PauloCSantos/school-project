import type { Replay } from '@/modules/user-management/application/dto/people.dto';
import { provisionLegacyRole } from '../support/onboarding';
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
    provisionLegacyRole(
      request(server()),
      token,
      {
        mode: 'complete',
        role: 'student',
        credential: { email, initialPassword: password },
        person,
        profile: { paymentYear: 1200 },
      },
      key
    );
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
    expect(failed.body.error.code).toBe('INTERNAL_ERROR');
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
  const submit = (path: string, body: object, key: string, access = token) =>
    request(server())
      .post('/api/v1/people/registrations' + path)
      .set('Authorization', 'Bearer ' + access)
      .set('Idempotency-Key', key)
      .send(body);
  const get = (path: string) =>
    request(server())
      .get('/api/v1/' + path)
      .set('Authorization', 'Bearer ' + token);
  const partialWorker = (email: string) => ({
    mode: 'partial',
    role: 'worker',
    credential: { email },
    person,
  });

  it('R1.3: ausência local e credencial exclusivamente externa têm a mesma resposta pública', async () => {
    const external = 'external@example.test';
    const onboarded = await request(server()).post('/registerTenant').send({
      email: external,
      password,
      role: 'master',
      cnpj: '12345678000122',
    });
    expect(onboarded.status).toBe(201);
    const before = await get('memberships');
    const credentials = application.authUserRepository;
    const find = jest.spyOn(credentials, 'find');
    try {
      for (const email of ['new@example.test', external]) {
        const body = {
          ...partialWorker(email),
          mode: 'complete',
          profile: { salary: { amount: 2500 } },
        };
        const refused = await submit('', body, randomUUID());
        expect(refused.status).toBe(409);
        expect(refused.body).toEqual({
          error: {
            code: 'LOCAL_MEMBERSHIP_UNAVAILABLE',
            message:
              'Nenhum vínculo local autorizado está disponível para este cadastro.',
            requestId: refused.headers['x-request-id'],
          },
        });
        expect(find).not.toHaveBeenCalledWith(email);
      }
    } finally {
      find.mockRestore();
    }
    expect(await credentials.find('new@example.test')).toBeNull();
    expect((await get('memberships')).body).toEqual(before.body);
  });

  it('R1.3: undisclosed external reservations and existing credentials give the same rename refusal', async () => {
    const existing = 'existing@example.test';
    const reserved = 'reserved@example.test';
    const shared = 'shared@example.test';
    const otherSchool = await request(server()).post('/registerTenant').send({
      email: existing,
      password,
      role: 'master',
      cnpj: '12345678000122',
    });
    expect(otherSchool.status).toBe(201);
    const otherSession = await request(server())
      .post('/api/v1/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({
        email: existing,
        password,
        role: 'master',
        organizationId: otherSchool.body.masterId,
      });
    expect(otherSession.status).toBe(201);
    const registered = await register(shared);
    expect(registered.status).toBe(201);
    const inOtherSchool = await provisionLegacyRole(
      request(server()),
      otherSession.body.accessToken,
      {
        mode: 'complete',
        role: 'student',
        credential: { email: shared },
        person,
        profile: { paymentYear: 1200 },
      },
      randomUUID()
    );
    expect(inOtherSchool.status).toBe(201);
    const reservation = await request(server())
      .post('/api/v1/people/assisted-registrations')
      .set('Authorization', 'Bearer ' + otherSession.body.accessToken)
      .set('Idempotency-Key', randomUUID())
      .send({ role: 'student', email: reserved, person, profile: { paymentYear: 1000 } });
    expect(reservation.status).toBe(201);

    const path = 'people/' + registered.body.data.personId;
    const initial = await get(path);
    const credential = await application.authUserRepository.find(shared);
    const update = (email: string) =>
      request(server())
        .patch('/api/v1/' + path)
        .set('Authorization', 'Bearer ' + token)
        .set('Content-Type', 'application/merge-patch+json')
        .set('If-Match', initial.headers.etag)
        .send({ email });
    const occupied = await update(existing);
    const claimed = await update(reserved);
    expect(occupied.status).toBe(409);
    expect(claimed.status).toBe(409);
    expect(claimed.body).toEqual({
      error: { ...occupied.body.error, requestId: claimed.headers['x-request-id'] },
    });
    expect((await get(path)).body).toEqual(initial.body);
    expect(await application.authUserRepository.find(shared)).toEqual(credential);

    const changed = await update('free@example.test');
    expect(changed.status).toBe(200);
    expect(changed.body.data).toMatchObject({
      id: registered.body.data.personId,
      email: 'free@example.test',
    });
    expect(
      (await application.authUserRepository.find('free@example.test'))?.password
    ).toBe(credential?.password);
    expect((await get('profiles/student/' + registered.body.data.profileId)).status).toBe(
      200
    );
  });

  it('R1.3: recupera o 201 e o 200 originais sem nova publicação nem prorrogação', async () => {
    const email = 'known@example.test';
    expect((await register(email)).status).toBe(201);
    const credentialBefore = await application.authUserRepository.find(email);
    const partial = partialWorker(email);
    const complete = {
      ...partial,
      mode: 'complete',
      profile: { salary: { amount: 2500 } },
    };
    const partialKey = randomUUID(),
      completeKey = randomUUID();
    const first = await submit('', partial, partialKey);
    expect(first.status).toBe(201);
    expect(first.body.data.state).toBe('pending');
    const activated = await submit('', complete, completeKey);
    expect(activated.status).toBe(200);
    expect(activated.body.data.state).toBe('active');
    expect(activated.body.data.membershipId).toBe(first.body.data.membershipId);
    const before = await get('memberships/' + first.body.data.membershipId);
    const replays = () =>
      application.database.collection(
        'registrationReplays',
        () => new Map<string, Replay>()
      );
    const retained = structuredClone(replays());
    const write = jest.spyOn(application.tenantRepository, 'update');
    try {
      for (const [original, command, key] of [
        [first, partial, partialKey],
        [activated, complete, completeKey],
      ] as const) {
        const recovered = await submit('/replay', command, key);
        expect(recovered.status).toBe(original.status);
        expect(recovered.body).toEqual(original.body);
        expect(recovered.headers.location).toBe(original.headers.location);
        expect(recovered.headers['cache-control']).toBe('no-store');
      }
      const conflict = await submit(
        '/replay',
        { ...partial, role: 'teacher' },
        partialKey
      );
      expect(conflict.status).toBe(409);
      expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
    expect(replays()).toEqual(retained);
    expect((await get('memberships/' + first.body.data.membershipId)).body).toEqual(
      before.body
    );
    expect(await application.authUserRepository.find(email)).toEqual(credentialBefore);
  });

  it('R1.3: recibo ausente, expirado ou inacessível tem o mesmo 404 e o vínculo pendente fica intacto', async () => {
    const email = 'authorized@example.test',
      adminEmail = 'admin@example.test';
    expect((await register(email)).status).toBe(201);
    expect(
      (
        await provisionLegacyRole(
          request(server()),
          token,
          {
            mode: 'complete',
            role: 'administrator',
            credential: { email: adminEmail, initialPassword: password },
            person,
            profile: { graduation: 'Administração', salary: { amount: 2500 } },
          },
          randomUUID()
        )
      ).status
    ).toBe(201);
    const admin = await request(server())
      .post('/api/v1/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({
        email: adminEmail,
        organizationId: organization,
        role: 'administrator',
        password,
      });
    expect(admin.status).toBe(201);
    const access = admin.body.accessToken;
    const body = partialWorker(email),
      key = randomUUID();
    const created = await submit('', body, key, access);
    expect(created.status).toBe(201);
    const path = 'memberships/' + created.body.data.membershipId;
    const before = await get(path);
    const receipts = () =>
      application.database.collection(
        'registrationReplays',
        () => new Map<string, Replay>()
      );
    const [entry, receipt] = [...receipts()].find(([name]) => name.endsWith(key + '"]'))!;
    const missing = await submit('/replay', body, randomUUID(), access);
    receipt.expiresAt = 0;
    const expired = await submit('/replay', body, key, access);
    expect(receipts().get(entry)?.expiresAt).toBe(0);
    receipts().delete(entry);
    expect((await get(path)).body).toEqual(before.body);
    const second = await submit('', body, key, access);
    expect(second.status).toBe(200);
    const onboarded = await request(server()).post('/registerTenant').send({
      email,
      password,
      role: 'master',
      cnpj: '12345678000122',
    });
    expect(onboarded.status).toBe(201);
    const inaccessible = await submit('/replay', body, key, access);
    for (const unavailable of [missing, expired, inaccessible]) {
      expect(unavailable.status).toBe(404);
      expect(unavailable.headers['cache-control']).toBe('no-store');
      expect(unavailable.body).toEqual({
        error: {
          code: 'NOT_FOUND',
          message: 'Recurso não encontrado.',
          requestId: unavailable.headers['x-request-id'],
        },
      });
    }
    expect((await get(path)).body).toEqual(before.body);
  });

  it('R1.3: o recibo segue a identidade após renomear sem passar ao novo titular do endereço', async () => {
    const sourceEmail = 'admin@example.test';
    const renamedEmail = 'renamed-admin@example.test';
    const targetEmail = 'authorized@example.test';
    expect((await register(targetEmail)).status).toBe(201);
    const newAdministrator = (email: string) =>
      provisionLegacyRole(
        request(server()),
        token,
        {
          mode: 'complete',
          role: 'administrator',
          credential: { email, initialPassword: password },
          person,
          profile: { graduation: 'Administração', salary: { amount: 2500 } },
        },
        randomUUID()
      );
    const loginAdministrator = (email: string) =>
      request(server())
        .post('/api/v1/auth/sessions')
        .set('Origin', 'http://localhost:4200')
        .send({ email, organizationId: organization, role: 'administrator', password });
    const source = await newAdministrator(sourceEmail);
    expect(source.status).toBe(201);
    const before = await loginAdministrator(sourceEmail);
    expect(before.status).toBe(201);
    const body = partialWorker(targetEmail),
      key = randomUUID();
    const created = await submit('', body, key, before.body.accessToken);
    expect(created.status).toBe(201);
    const renamed = await request(server())
      .patch('/api/v1/people/' + source.body.data.personId)
      .set('Authorization', 'Bearer ' + token)
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"1"')
      .send({ email: renamedEmail });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.id).toBe(source.body.data.personId);
    const resumed = await loginAdministrator(renamedEmail);
    expect(resumed.status).toBe(201);
    expect((await submit('/replay', body, key, resumed.body.accessToken)).body).toEqual(
      created.body
    );
    const successor = await newAdministrator(sourceEmail);
    expect(successor.status).toBe(201);
    expect(successor.body.data.personId).not.toBe(source.body.data.personId);
    const other = await loginAdministrator(sourceEmail);
    expect(other.status).toBe(201);
    const unavailable = await submit('/replay', body, key, other.body.accessToken);
    expect(unavailable.status).toBe(404);
    expect(unavailable.body.error.code).toBe('NOT_FOUND');
  });

  it('R1.3: consultar durante a unidade de escrita não revela um recibo ainda sem commit', async () => {
    const email = 'known@example.test';
    expect((await register(email)).status).toBe(201);
    const body = partialWorker(email),
      key = randomUUID();
    const update = application.tenantRepository.update.bind(application.tenantRepository);
    let releaseWrite!: () => void;
    const paused = new Promise<void>(resolve => {
      releaseWrite = resolve;
    });
    let candidatePrepared!: () => void;
    const prepared = new Promise<void>(resolve => {
      candidatePrepared = resolve;
    });
    const hold = jest
      .spyOn(application.tenantRepository, 'update')
      .mockImplementationOnce(async (id, tenant) => {
        await update(id, tenant);
        candidatePrepared();
        await paused;
      });
    const writer = Promise.resolve(submit('', body, key));
    try {
      await Promise.race([
        prepared,
        writer.then(() => {
          throw new Error('A escrita terminou antes de montar o candidato.');
        }),
      ]);
      const pending = await submit('/replay', body, key).timeout({ deadline: 2000 });
      expect(pending.status).toBe(404);
      expect(pending.body.error.code).toBe('NOT_FOUND');
    } finally {
      releaseWrite();
      await writer;
      hold.mockRestore();
    }
    const committed = await writer;
    expect(committed.status).toBe(201);
    const recovered = await submit('/replay', body, key);
    expect(recovered.status).toBe(201);
    expect(recovered.body).toEqual(committed.body);
  });

  it('R1.3: falha no candidato parcial descartado preserva dados, segredo, vínculo e disponibilidade do recibo', async () => {
    const email = 'known@example.test';
    const seed = await register(email);
    expect(seed.status).toBe(201);
    const secret = await application.authUserRepository.find(email);
    const before = await get('memberships');
    const body = partialWorker(email),
      key = randomUUID();
    const update = application.tenantRepository.update.bind(application.tenantRepository);
    const fault = jest
      .spyOn(application.tenantRepository, 'update')
      .mockImplementationOnce(async (id, tenant) => {
        await update(id, tenant);
        throw new Error('private write error');
      });
    try {
      const failed = await submit('', body, key);
      expect(failed.status).toBe(500);
      expect(failed.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      expect(failed.body.error.message).not.toContain('private write error');
      expect((await submit('/replay', body, key)).status).toBe(404);
      expect((await get('memberships')).body).toEqual(before.body);
      expect(await application.authUserRepository.find(email)).toEqual(secret);
    } finally {
      fault.mockRestore();
    }
    const retry = await submit('', body, key);
    expect(retry.status).toBe(201);
    expect(retry.body.data.state).toBe('pending');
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
    const addRole = (role: 'student' | 'worker', name: object, initial = false) => {
      const body = {
        mode: 'complete',
        role,
        credential: {
          email: 'named@example.test',
          ...(initial ? { initialPassword: password } : {}),
        },
        person: { ...person, name },
        profile:
          role === 'student' ? { paymentYear: 1200 } : { salary: { amount: 3000 } },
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
      const registration = await provisionLegacyRole(
        request(server()),
        token,
        {
          mode: 'complete',
          role: 'student',
          credential: { email: 'named@example.test', initialPassword: password },
          person: { ...person, name: { firstName: 'Ana Maria', lastName: 'Martins' } },
          profile: { paymentYear: 1200 },
        },
        randomUUID()
      );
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
