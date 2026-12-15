import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { createApplication as ApplicationFactory } from '@/main/app';
import { MemoryAssistedRegistrationStore } from '@/modules/user-management/infrastructure/repositories/memory-repository/assisted-registration-store.repository';

const attempts = '/api/v1/auth/assisted-first-access/attempts';
const registrations = '/api/v1/people/assisted-registrations';
const origin = 'http://localhost:4200';
const password = 'Password123!';
const proofHeader = 'X-Assisted-First-Access-Proof';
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
const submission = (email = 'holder@example.test') => ({
  email,
  role: 'student',
  person,
  profile: { paymentYear: 1200 },
});

let createApplication: typeof ApplicationFactory;
beforeAll(async () => {
  process.env.JWT_SECRET = 'assisted-first-access-test-secret';
  process.env.ENVIRONMENT = 'development';
  ({ createApplication } = await import('@/main/app'));
});

describe('FEAT-019 assisted first access through the application', () => {
  let application: ReturnType<typeof ApplicationFactory>;
  let now: number;
  let manager: string;
  let schoolId: string;

  const http = () => request(application.http.getNativeServer());
  const auth = (token: string) => 'Bearer ' + token;
  const registerSchool = (email: string, cnpj: string) =>
    http().post('/registerTenant').send({ email, cnpj, password, role: 'master' });
  const login = (email: string, organizationId: string, role = 'master') =>
    http()
      .post('/api/v1/auth/sessions')
      .set('Origin', origin)
      .send({ email, password, organizationId, role });
  const discover = (email: string) =>
    http().post('/api/v1/auth/context-options').set('Origin', origin).send({ email, password });
  const publish = (data = submission()) =>
    http()
      .post(registrations)
      .set('Authorization', auth(manager))
      .set('Idempotency-Key', randomUUID())
      .send(data);
  const start = () => http().post(attempts).set('Origin', origin);
  const deliver = (id: string, attemptId: string, version: number, actor = manager) =>
    http()
      .post(registrations + '/' + id + '/handover')
      .set('Authorization', auth(actor))
      .set('If-Match', '"' + version + '"')
      .send({ attemptId, confirmed: true });
  const review = (
    id: string,
    proof: string,
    temporaryPassword: string,
    accountPassword?: string
  ) =>
    http()
      .post(attempts + '/' + id + '/review')
      .set('Origin', origin)
      .set(proofHeader, proof)
      .send({
        temporaryPassword,
        ...(accountPassword === undefined ? {} : { accountPassword }),
      });
  const reissue = (id: string, version: number) =>
    http()
      .post(registrations + '/' + id + '/temporary-password-reissues')
      .set('Authorization', auth(manager))
      .set('Idempotency-Key', randomUUID())
      .set('If-Match', '"' + version + '"')
      .send({ confirmed: true });

  const confirm = (
    id: string,
    proof: string,
    key: string,
    body: object,
    recover = false
  ) => {
    const response = http()
      .post(attempts + '/' + id + '/confirmation')
      .set('Origin', origin)
      .set(proofHeader, proof)
      .set('Idempotency-Key', key)
      .send(body);
    return recover ? response.set('Idempotency-Mode', 'replay-only') : response;
  };
  const enroll = async (email: string, existingPassword?: string) => {
    const registered = await publish(submission(email));
    expect(registered.status).toBe(201);
    const { state, temporaryPassword } = registered.body.data;
    const opened = await start();
    const { attemptId, attemptProof } = opened.body.data;
    expect((await deliver(state.id, attemptId, 1)).status).toBe(204);
    const reviewed = await review(
      attemptId,
      attemptProof,
      temporaryPassword,
      existingPassword
    );
    expect(reviewed.status).toBe(200);
    return {
      registrationId: state.id as string,
      attemptId,
      attemptProof,
      temporaryPassword,
      reviewProof: reviewed.body.data.reviewProof,
    };
  };
  const membershipList = () =>
    http().get('/api/v1/memberships').set('Authorization', auth(manager));
  const managed = (id: string) =>
    http()
      .get(registrations + '/' + id)
      .set('Authorization', auth(manager));

  beforeEach(async () => {
    now = Date.now();
    application = createApplication({ clock: () => new Date(now) });
    const school = await registerSchool('manager@example.test', '12345678000111');
    expect(school.status).toBe(201);
    schoolId = school.body.masterId;
    const session = await login('manager@example.test', schoolId);
    expect(session.status).toBe(201);
    manager = session.body.accessToken;
  });

  it('only exposes information to the bound private proof and the current issuance', async () => {
    const published = await publish();
    expect(published.status).toBe(201);
    const { state, temporaryPassword } = published.body.data;
    const opened = await start();
    const another = await start();
    expect(opened.status).toBe(201);
    expect(opened.headers['cache-control']).toBe('no-store');
    expect(opened.headers['set-cookie']).toBeUndefined();
    const { attemptId, attemptProof } = opened.body.data;
    expect(attemptProof).not.toBe(attemptId);
    expect((await review(attemptId, attemptProof, temporaryPassword)).status).toBe(404);

    const outside = await registerSchool('outside@example.test', '12345678000122');
    const outsideSession = await login('outside@example.test', outside.body.masterId);
    expect(
      (await deliver(state.id, attemptId, 1, outsideSession.body.accessToken)).status
    ).toBe(404);
    expect((await deliver(state.id, attemptId, 2)).status).toBe(409);
    const delivered = await deliver(state.id, attemptId, 1);
    expect(delivered.status).toBe(204);
    expect(delivered.headers['cache-control']).toBe('no-store');
    expect((await deliver(state.id, attemptId, 1)).status).toBe(204);
    expect((await deliver(state.id, another.body.data.attemptId, 1)).status).toBe(409);

    for (const denied of [
      await review(attemptId, attemptId, temporaryPassword),
      await review(attemptId, another.body.data.attemptProof, temporaryPassword),
      await review(
        another.body.data.attemptId,
        another.body.data.attemptProof,
        temporaryPassword
      ),
      await review(attemptId, attemptProof, 'wrong-password'),
    ]) {
      expect(denied.status).toBe(404);
      expect(denied.headers['cache-control']).toBe('no-store');
      expect(denied.body.error).toMatchObject({
        code: 'NOT_FOUND',
        message: 'Primeiro acesso indisponível.',
      });
      expect(denied.body.data).toBeUndefined();
    }

    const reviewed = await review(attemptId, attemptProof, temporaryPassword);
    expect(reviewed.status).toBe(200);
    expect(reviewed.headers['set-cookie']).toBeUndefined();
    expect(reviewed.body).toEqual({
      data: {
        submitted: submission(),
        reviewProof: expect.any(String),
        accountAction: 'define-password',
      },
    });
    expect(reviewed.body.data.reviewProof).not.toBe(attemptProof);
    expect(await application.authUserRepository.find(submission().email)).toBeNull();

    const replaced = await reissue(state.id, 1);
    expect(replaced.status).toBe(201);
    expect((await review(attemptId, attemptProof, temporaryPassword)).status).toBe(404);
    expect((await deliver(state.id, another.body.data.attemptId, 2)).status).toBe(204);
    expect(
      (
        await review(
          another.body.data.attemptId,
          another.body.data.attemptProof,
          temporaryPassword
        )
      ).status
    ).toBe(404);
    expect(
      (
        await review(
          another.body.data.attemptId,
          another.body.data.attemptProof,
          replaced.body.data.temporaryPassword
        )
      ).status
    ).toBe(200);
  });

  it('asks a bound holder to authenticate the existing account before releasing the submitted data', async () => {
    const external = 'external@example.test';
    expect((await registerSchool(external, '12345678000122')).status).toBe(201);
    const accountBefore = await application.authUserRepository.find(external);
    const published = await publish(submission(external));
    expect(published.status).toBe(201);
    const { state, temporaryPassword } = published.body.data;
    const started = await start();
    const { attemptId, attemptProof, expiresAt } = started.body.data;
    expect((await deliver(state.id, attemptId, 1)).status).toBe(204);
    const requiresAccount = await review(attemptId, attemptProof, temporaryPassword);
    expect(requiresAccount.status).toBe(200);
    expect(requiresAccount.body).toEqual({ data: { action: 'authenticate-account' } });
    expect(
      (await review(attemptId, attemptProof, temporaryPassword, 'incorrect')).status
    ).toBe(404);
    const reviewed = await review(attemptId, attemptProof, temporaryPassword, password);
    expect(reviewed.body).toEqual({
      data: {
        submitted: submission(external),
        reviewProof: expect.any(String),
        accountAction: 'reuse-account',
      },
    });
    expect(reviewed.headers['set-cookie']).toBeUndefined();
    expect(await application.authUserRepository.find(external)).toEqual(accountBefore);
    now = Date.parse(expiresAt);
    const expired = await review(attemptId, attemptProof, temporaryPassword, password);
    expect(expired.status).toBe(404);
    expect(expired.body.data).toBeUndefined();
  });

  it('rate-limits the private attempt without invalidating the outstanding issuance', async () => {
    const registered = await publish();
    const opened = await start();
    const { attemptId, attemptProof } = opened.body.data;
    expect((await deliver(registered.body.data.state.id, attemptId, 1)).status).toBe(204);
    for (let index = 0; index < 12; index++)
      expect((await review(attemptId, attemptProof, 'incorrect')).status).toBe(404);
    expect(
      (await review(attemptId, attemptProof, registered.body.data.temporaryPassword))
        .status
    ).toBe(429);
    now += 5 * 60 * 1000;
    expect(
      (await review(attemptId, attemptProof, registered.body.data.temporaryPassword))
        .status
    ).toBe(200);
  });

  it('publishes the authorized membership and new account without creating or replacing a contextual session', async () => {
    const newEmail = 'holder@example.test';
    const enrolled = await enroll(newEmail);
    const { registrationId, attemptId, attemptProof, temporaryPassword, reviewProof } =
      enrolled;
    const key = randomUUID();
    const body = { confirmed: true, reviewProof, newAccountPassword: password };
    expect(
      (await confirm(attemptId, attemptProof, key, { confirmed: true, reviewProof }))
        .status
    ).toBe(400);
    const replayWrites = jest.spyOn(application.database, 'write');
    try {
      const absent = await confirm(attemptId, attemptProof, key, body, true);
      expect(absent.status).toBe(404);
      expect(replayWrites).not.toHaveBeenCalled();
    } finally {
      replayWrites.mockRestore();
    }
    expect(await application.authUserRepository.find(newEmail)).toBeNull();

    const activated = await confirm(attemptId, attemptProof, key, body);
    expect(activated.status).toBe(200);
    const memberId = activated.body.data.membershipId;
    expect(activated.body).toEqual({
      data: { membershipId: expect.any(String), eligible: true },
    });
    expect(activated.headers['set-cookie']).toBeUndefined();
    expect(activated.headers['cache-control']).toBe('no-store');
    expect((await managed(registrationId)).body.data.state.status).toBe('activated');
    expect(
      (await membershipList()).body.data.find(
        (member: { id: string }) => member.id === memberId
      )
    ).toMatchObject({ role: 'student', state: 'active', email: newEmail });
    const options = await discover(newEmail);
    expect(options.status).toBe(200);
    expect(options.body.data).toEqual([{ organizationId: schoolId, roles: ['student'] }]);
    expect((await login(newEmail, schoolId, 'student')).status).toBe(201);
    expect((await review(attemptId, attemptProof, temporaryPassword)).status).toBe(404);

    const committedReplayWrites = jest.spyOn(application.database, 'write');
    try {
      expect((await confirm(attemptId, attemptProof, key, body, true)).body).toEqual(
        activated.body
      );
      expect(
        (
          await confirm(
            attemptId,
            attemptProof,
            key,
            { ...body, newAccountPassword: 'Different123!' },
            true
          )
        ).status
      ).toBe(404);
      expect(
        (await confirm(attemptId, attemptProof, randomUUID(), body, true)).status
      ).toBe(404);
      expect((await confirm(attemptId, randomUUID(), key, body, true)).status).toBe(404);
      expect(committedReplayWrites).not.toHaveBeenCalled();
    } finally {
      committedReplayWrites.mockRestore();
    }
    const revoked = await http()
      .patch('/api/v1/memberships/' + memberId)
      .set('Authorization', auth(manager))
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"1"')
      .send({ state: 'inactive', reason: 'Conclusão revogada' });
    expect(revoked.status).toBe(200);
    expect((await confirm(attemptId, attemptProof, key, body, true)).status).toBe(404);
  });

  it.each([false, true])(
    'discards failed publication of holder eligibility and allows retry (existing account %s)',
    async existing => {
      const email = 'holder@example.test';
      let otherSchoolId: string | undefined;
      if (existing) {
        const otherSchool = await registerSchool(email, '12345678000122');
        expect(otherSchool.status).toBe(201);
        otherSchoolId = otherSchool.body.masterId;
        const ownSession = await login(email, otherSchool.body.masterId);
        expect(ownSession.status).toBe(201);
        const complete = await http()
          .post('/user-master')
          .set('Authorization', auth(ownSession.body.accessToken))
          .send({ creationMode: 'full', email, ...person });
        expect(complete.status).toBe(201);
      }
      const credential = await application.authUserRepository.find(email);
      const enrolled = await enroll(email, existing ? password : undefined);
      const { registrationId, attemptId, attemptProof, reviewProof } = enrolled;
      const initialMembers = (await membershipList()).body;
      const initialProfile = (await managed(registrationId)).body;
      const body = {
        confirmed: true,
        reviewProof,
        ...(existing ? {} : { newAccountPassword: password }),
      };
      if (existing)
        expect(
          (
            await confirm(attemptId, attemptProof, randomUUID(), {
              ...body,
              newAccountPassword: 'Changed123!',
            })
          ).status
        ).toBe(400);
      const key = randomUUID();
      const save = jest
        .spyOn(MemoryAssistedRegistrationStore.prototype, 'saveAttempt')
        .mockImplementationOnce(() => {
          throw new Error('private storage failure');
        });
      try {
        const failed = await confirm(attemptId, attemptProof, key, body);
        expect(failed.status).toBe(500);
        expect(failed.headers['set-cookie']).toBeUndefined();
        expect(JSON.stringify(failed.body)).not.toContain('private storage failure');
      } finally {
        save.mockRestore();
      }
      expect(await application.authUserRepository.find(email)).toEqual(credential);
      expect((await membershipList()).body).toEqual(initialMembers);
      expect((await managed(registrationId)).body).toEqual(initialProfile);
      expect((await confirm(attemptId, attemptProof, key, body, true)).status).toBe(404);
      expect((await confirm(attemptId, attemptProof, key, body)).status).toBe(200);
      const options = await discover(email);
      expect(options.status).toBe(200);
      expect(options.body.data).toHaveLength(otherSchoolId ? 2 : 1);
      expect(options.body.data).toContainEqual({ organizationId: schoolId, roles: ['student'] });
      if (otherSchoolId) {
        expect(options.body.data).toContainEqual({ organizationId: otherSchoolId, roles: ['master'] });
        const current = await application.authUserRepository.find(email);
        expect(current?.password).toBe(credential?.password);
        expect((await login(email, otherSchoolId)).status).toBe(201);
      }
      expect((await login(email, schoolId, 'student')).status).toBe(201);
    }
  );

  it('rejects reviewed activation after the issuance or credential association changes', async () => {
    const oldEmail = 'old@example.test';
    const old = await enroll(oldEmail);
    expect((await reissue(old.registrationId, 1)).status).toBe(201);
    expect(
      (
        await confirm(old.attemptId, old.attemptProof, randomUUID(), {
          confirmed: true,
          reviewProof: old.reviewProof,
          newAccountPassword: password,
        })
      ).status
    ).toBe(404);
    expect(await application.authUserRepository.find(oldEmail)).toBeNull();

    const changedEmail = 'holder@example.test';
    const changed = await enroll(changedEmail);
    expect((await registerSchool(changedEmail, '12345678000122')).status).toBe(201);
    expect(
      (
        await confirm(changed.attemptId, changed.attemptProof, randomUUID(), {
          confirmed: true,
          reviewProof: changed.reviewProof,
          newAccountPassword: 'Otherpassword1!',
        })
      ).status
    ).toBe(404);
    const reviewed = await review(
      changed.attemptId,
      changed.attemptProof,
      changed.temporaryPassword,
      password
    );
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.data.accountAction).toBe('reuse-account');
    expect(
      (
        await confirm(changed.attemptId, changed.attemptProof, randomUUID(), {
          confirmed: true,
          reviewProof: reviewed.body.data.reviewProof,
        })
      ).status
    ).toBe(200);
    expect((await login(changedEmail, schoolId, 'student')).status).toBe(201);
  });

  it('discards a candidate that crosses the review deadline while preparing the account', async () => {
    const email = 'deadline@example.test';
    const enrollment = await enroll(email);
    const initialMembers = (await membershipList()).body;
    const command = {
      confirmed: true,
      reviewProof: enrollment.reviewProof,
      newAccountPassword: password,
    };
    const credential = application.authUserRepository;
    const create = credential.create.bind(credential);
    const publish = jest
      .spyOn(credential, 'create')
      .mockImplementationOnce(async user => {
        const result = await create(user);
        now += 10 * 60 * 1000;
        return result;
      });
    const key = randomUUID();
    try {
      const expired = await confirm(
        enrollment.attemptId,
        enrollment.attemptProof,
        key,
        command
      );
      expect(expired.status).toBe(404);
      expect(expired.headers['set-cookie']).toBeUndefined();
      expect(publish).toHaveBeenCalledTimes(1);
    } finally {
      publish.mockRestore();
    }
    expect(await credential.find(email)).toBeNull();
    expect((await membershipList()).body).toEqual(initialMembers);
    expect((await managed(enrollment.registrationId)).body.data.state.status).toBe(
      'awaiting-first-access'
    );
    expect(
      (await confirm(enrollment.attemptId, enrollment.attemptProof, key, command, true))
        .status
    ).toBe(404);
    const refreshed = await review(
      enrollment.attemptId,
      enrollment.attemptProof,
      enrollment.temporaryPassword
    );
    expect(refreshed.status).toBe(200);
    expect(
      (
        await confirm(enrollment.attemptId, enrollment.attemptProof, key, {
          ...command,
          reviewProof: refreshed.body.data.reviewProof,
        })
      ).status
    ).toBe(200);
  });

  it('permits the effective first-access replay preflight only from the configured origins', async () => {
    const path = attempts + '/' + randomUUID() + '/confirmation';
    const preflight = (requestedOrigin: string) =>
      http()
        .options(path)
        .set('Origin', requestedOrigin)
        .set('Access-Control-Request-Method', 'POST')
        .set(
          'Access-Control-Request-Headers',
          proofHeader + ', Idempotency-Mode, Idempotency-Key, Content-Type'
        );
    const allowed = await preflight(origin);
    expect(allowed.status).toBe(204);
    expect(allowed.headers['access-control-allow-origin']).toBe(origin);
    const headers = String(allowed.headers['access-control-allow-headers'])
      .toLowerCase()
      .split(/,\s*/);
    expect(headers).toEqual(
      expect.arrayContaining([
        proofHeader.toLowerCase(),
        'idempotency-mode',
        'idempotency-key',
        'content-type',
      ])
    );
    expect(
      (await preflight('http://invalid.example.test')).headers[
        'access-control-allow-origin'
      ]
    ).toBeUndefined();
  });
});
