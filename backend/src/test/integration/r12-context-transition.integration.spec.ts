import request from 'supertest';
import type { Application } from 'express';
import type MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';
import { RoleUsersEnum as Role } from '@/modules/@shared/enums/enums';
import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';

const email = 'master@transition.example';
const password = 'Password123!';
const allowedOrigin = 'http://localhost:4200';
const foreignOrigin = 'https://foreign.example';
const auth = '/api/v1/auth';
const operations = auth + '/context-transitions';
const proofHeader = 'X-Context-Transition-Proof';
const slotHeader = 'X-Context-Refresh-Slot';
const sharedCookie = '__Host-school_refresh';
const key = 'context-operation-key-01';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  process.env.JWT_SECRET = 'context-transition-test-secret';
  process.env.ENVIRONMENT = 'development';
  process.env.SESSION_ALLOWED_ORIGINS = allowedOrigin;
  ({ createApplication } = await import('@/main/app'));
});

describe('R1.2 authenticated context transitions', () => {
  let app: Application;
  let tenants: MemoryTenantRepository;
  let unitOfWork: ReturnType<typeof createApplication>['unitOfWork'];
  let first: string;
  let second: string;

  const register = async (cnpj: string) => {
    const response = await request(app)
      .post('/registerTenant')
      .send({ email, password, role: 'master', cnpj });
    expect(response.status).toBe(201);
    return response.body.masterId as string;
  };
  const login = (organizationId = first, credential = password) =>
    request(app)
      .post(auth + '/sessions')
      .set('Origin', allowedOrigin)
      .send({ email, password: credential, organizationId, role: 'master' });
  const prepare = (
    token: string,
    organizationId = second,
    operationKey = key,
    role = 'master'
  ) =>
    request(app)
      .post(operations)
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', operationKey)
      .send({ organizationId, role });
  const confirm = (token: string, id: string, proof: string, origin = allowedOrigin) =>
    request(app)
      .post(`${operations}/${id}/confirm`)
      .auth(token, { type: 'bearer' })
      .set(proofHeader, proof)
      .set('Origin', origin);
  const recover = (id: string, proof: string, origin?: string) => {
    const receipt = request(app).get(`${operations}/${id}`).set(proofHeader, proof);
    return origin ? receipt.set('Origin', origin) : receipt;
  };
  const access = (token: string) =>
    request(app).get('/api/v1/subjects').auth(token, { type: 'bearer' });
  const cookies = (response: request.Response) => response.get('Set-Cookie') ?? [];
  const cookie = (response: request.Response) => cookies(response)[0].split(';')[0];
  const expectPrivateReceipt = (response: request.Response) => {
    expect(response.header['cache-control']).toBe('no-store');
    expect(cookies(response)).toHaveLength(0);
    expect(response.body).not.toHaveProperty('session');
    expect(response.body).not.toHaveProperty('accessToken');
    expect(response.body).not.toHaveProperty('refreshSlot');
    expect(response.body).not.toHaveProperty('refreshToken');
  };
  const setSessionCookie = (operation: request.Test, value?: string, slot?: string) => {
    if (value) operation.set('Cookie', value);
    if (slot) operation.set(slotHeader, slot);
    return operation;
  };
  const refresh = (value?: string, slot?: string) =>
    setSessionCookie(
      request(app)
        .post(auth + '/sessions/refresh')
        .set('Origin', allowedOrigin),
      value,
      slot
    );
  const resume = (id: string, proof: string, value?: string, slot?: string) =>
    setSessionCookie(
      request(app)
        .post(`${operations}/${id}/session`)
        .set('Origin', allowedOrigin)
        .set(proofHeader, proof),
      value,
      slot
    );
  const revokeDestination = (id: string, proof: string) =>
    request(app).delete(`${operations}/${id}/session`).set(proofHeader, proof);
  const revokeCurrent = (token: string, value?: string, slot?: string) =>
    setSessionCookie(
      request(app)
        .delete(auth + '/sessions/current')
        .set('Origin', allowedOrigin)
        .auth(token, { type: 'bearer' }),
      value,
      slot
    );
  const selectUsing = (operation: request.Test, session: request.Response) =>
    setSessionCookie(
      operation.set('Origin', allowedOrigin),
      cookie(session),
      session.body.refreshSlot
    );
  const slotOptions = (session: request.Response) =>
    selectUsing(request(app).get(auth + '/context-options'), session);
  const slotPrepare = (
    session: request.Response,
    operationKey = key,
    organizationId = second
  ) =>
    selectUsing(request(app).post(operations), session)
      .set('Idempotency-Key', operationKey)
      .send({ organizationId, role: 'master' });
  const slotConfirm = (session: request.Response, preparation: request.Response) =>
    selectUsing(
      request(app).post(`${operations}/${preparation.body.operationId}/confirm`),
      session
    ).set(proofHeader, preparation.body.proof);
  const setOriginActive = async (active: boolean) => {
    const tenant = (await tenants.find(first))!;
    const membership = tenant.tenantUserRolesMap.get(email)![0];
    if (active) membership.reactivate();
    else membership.deactivate();
    await tenants.update(first, tenant);
  };
  const slotCookieWith = (slot: string, credential: request.Response) =>
    `${sharedCookie}-${slot}=${cookie(credential).split('=')[1]}`;
  const loseDestinationEligibility = (organizationId: string) => {
    const membershipOptions = PeopleReferencesService.prototype.membershipOptions;
    return jest
      .spyOn(PeopleReferencesService.prototype, 'membershipOptions')
      .mockImplementationOnce(async function (this: PeopleReferencesService, identity) {
        const options = await membershipOptions.call(this, identity);
        return options.map(option =>
          option.organizationId === organizationId
            ? { ...option, eligible: false }
            : option
        );
      });
  };

  beforeEach(async () => {
    const composition = createApplication();
    app = composition.http.getNativeServer();
    tenants = composition.tenantRepository;
    unitOfWork = composition.unitOfWork;
    first = await register('12345678000111');
    second = await register('12345678000122');
  });
  afterEach(() => jest.restoreAllMocks());

  describe('PRD', () => {
    it('AC-R12-003-01/02/03: lists own contexts, prepares idempotently and reads the committed receipt without credentials', async () => {
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      const loginResponse = await login();
      expect(loginResponse.status).toBe(201);
      const oldToken = loginResponse.body.accessToken as string;
      const options = await request(app)
        .get(auth + '/context-options')
        .auth(oldToken, { type: 'bearer' });
      expect(options.status).toBe(200);
      expect(options.body.data).toEqual(
        expect.arrayContaining([
          { organizationId: first, roles: ['master'] },
          { organizationId: second, roles: ['master'] },
        ])
      );
      expect(options.body.data).toHaveLength(2);
      const prepared = await prepare(oldToken);
      expect(prepared.status).toBe(201);
      const { operationId, proof, expiresAt, authExpiresAt, destination } = prepared.body;
      expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Date.parse(expiresAt)).toBe(now + 15 * 60 * 1000);
      expect((await prepare(oldToken)).body).toEqual(prepared.body);
      const conflict = await prepare(oldToken, first);
      expect(conflict.status).toBe(409);
      const pending = await recover(operationId, proof);
      expect(pending.status).toBe(200);
      expect(pending.body).toEqual({
        operationId,
        destination,
        expiresAt,
        state: 'prepared',
      });
      expectPrivateReceipt(pending);
      expect((await access(oldToken)).status).toBe(200);

      clock.mockReturnValue(now + 5_000);
      const committed = await confirm(oldToken, operationId, proof);
      expect(committed.status).toBe(200);
      expect(committed.header['cache-control']).toBe('no-store');
      const slot = committed.body.refreshSlot as string;
      expect(slot).toMatch(/^[0-9a-f-]{36}$/);
      expect(cookies(committed)).toHaveLength(1);
      expect(cookies(committed)[0]).toMatch(
        /; Path=\/; Max-Age=28795; HttpOnly; Secure; SameSite=Lax$/
      );
      expect(cookie(committed)).toMatch(`${sharedCookie}-${slot}=`);
      expect(committed.body.session).toMatchObject({
        context: { organizationId: second, role: 'master' },
        authExpiresAt,
      });
      expect(Date.parse(authExpiresAt)).toBe(now + 8 * 60 * 60 * 1000);
      expect((await access(oldToken)).status).toBe(401);
      expect((await access(committed.body.session.accessToken)).status).toBe(200);
      expect((await refresh(cookie(loginResponse))).status).toBe(401);
      expect((await access(proof)).status).toBe(401);
      const foreign = await recover(operationId, proof, foreignOrigin);
      expect(foreign.status).toBe(403);
      expectPrivateReceipt(foreign);

      clock.mockReturnValue(now + 10_000);
      const recovered = await recover(operationId, proof);
      expect(recovered.status).toBe(200);
      expectPrivateReceipt(recovered);
      expect(recovered.body).toEqual({
        operationId,
        state: 'committed',
        destination,
        committedAt: new Date(now + 5_000).toISOString(),
        expiresAt,
      });
      expect((await recover(operationId, proof)).body).toEqual(recovered.body);
      const repeatedConfirmation = await confirm(oldToken, operationId, proof);
      expect(repeatedConfirmation.status).toBe(409);
      expect(cookies(repeatedConfirmation)).toHaveLength(0);
      const missing = await resume(operationId, proof, undefined, slot);
      expect(missing.status).toBe(401);
      expectPrivateReceipt(missing);
      const wrong = await resume(
        operationId,
        proof,
        `${slotCookieWith(slot, loginResponse)}; ${cookie(loginResponse)}`,
        slot
      );
      expect(wrong.status).toBe(401);
      expectPrivateReceipt(wrong);
      const originResume = await resume(operationId, proof, cookie(loginResponse));
      expect(originResume.status).toBe(200);
      expect(cookie(originResume)).toBe(cookie(committed));
      expect(originResume.body.refreshSlot).toBe(slot);
      expect(originResume.body.session.accessToken).toBe(
        committed.body.session.accessToken
      );
      expect(originResume.body.session.expiresIn).toBe(
        committed.body.session.expiresIn - 5
      );
      const destinationResume = await resume(operationId, proof, cookie(committed), slot);
      expect(destinationResume.body).toEqual(originResume.body);
      expect(cookie(destinationResume)).toBe(cookie(committed));

      const slotAlone = await refresh(undefined, slot);
      expect(slotAlone.status).toBe(401);
      expectPrivateReceipt(slotAlone);
      const wrongSlot = await refresh(
        `${slotCookieWith(slot, loginResponse)}; ${cookie(loginResponse)}`,
        slot
      );
      expect(wrongSlot.status).toBe(401);
      expectPrivateReceipt(wrongSlot);
      const rotated = await refresh(cookie(committed), slot);
      expect(rotated.status).toBe(200);
      expect(rotated.body.refreshSlot).not.toBe(slot);
      expect(rotated.body.authExpiresAt).toBe(authExpiresAt);
      expect(cookies(rotated)).toHaveLength(1);
      expect(cookie(rotated)).toMatch(`${sharedCookie}-${rotated.body.refreshSlot}=`);
      const oldRotation = await refresh(cookie(committed), slot);
      expect(oldRotation.status).toBe(401);
      expectPrivateReceipt(oldRotation);
      expect((await access(rotated.body.accessToken)).status).toBe(200);
      expect((await access(committed.body.session.accessToken)).status).toBe(401);
      const outdatedRevocation = await revokeDestination(operationId, proof);
      expect(outdatedRevocation.status).toBe(409);
      expectPrivateReceipt(outdatedRevocation);
      expect((await access(rotated.body.accessToken)).status).toBe(200);
      const superseded = await recover(operationId, proof);
      expect(superseded.status).toBe(409);
      expect(superseded.body.error.code).toBe('TRANSITION_SUPERSEDED');
      expectPrivateReceipt(superseded);
    });

    it('AC-R12-017: only the holder can change the password and prior sessions and receipts stop working', async () => {
      const loginResponse = await login();
      const oldToken = loginResponse.body.accessToken as string;
      const { operationId, proof } = (await prepare(oldToken)).body;
      const committed = await confirm(oldToken, operationId, proof);
      expect(committed.status).toBe(200);
      const token = committed.body.session.accessToken as string;
      const slot = committed.body.refreshSlot as string;
      const change = (body: object, value = cookie(committed), selection = slot) =>
        setSessionCookie(
          request(app)
            .put(auth + '/credentials/password')
            .set('Origin', allowedOrigin)
            .auth(token, { type: 'bearer' })
            .send(body),
          value,
          selection
        );
      const newPassword = 'OtherPassword123!';
      expect(
        (await change({ currentPassword: password, newPassword, email })).status
      ).toBe(400);
      expect((await change({ currentPassword: 'incorrect', newPassword })).status).toBe(
        401
      );
      expect((await access(token)).status).toBe(200);
      const omitted = await change(
        { currentPassword: password, newPassword },
        cookie(committed),
        ''
      );
      expect(omitted.status).toBe(401);
      expectPrivateReceipt(omitted);
      const mismatch = await change(
        { currentPassword: password, newPassword },
        slotCookieWith(slot, loginResponse)
      );
      expect(mismatch.status).toBe(401);
      expectPrivateReceipt(mismatch);
      const changed = await change({ currentPassword: password, newPassword });
      expect(changed.status).toBe(204);
      expect(cookies(changed)).toHaveLength(1);
      expect(cookies(changed)[0]).toContain(
        `${sharedCookie}-${slot}=; Path=/; Max-Age=0`
      );
      expect((await access(token)).status).toBe(401);
      expect((await recover(operationId, proof)).status).toBe(409);
      expect((await login(first)).status).toBe(401);
      expect((await login(first, newPassword)).status).toBe(201);
    });
  });

  describe('EDGE CASES', () => {
    it('AC-002: treats the exact source as a reference and another eligible role as destination', async () => {
      const tenant = (await tenants.find(first))!;
      tenant.addTenantUserRole(email, Role.ADMINISTRATOR);
      await tenants.update(first, tenant);
      const token = (await login()).body.accessToken as string;
      const source = await prepare(token, first, 'exact-origin-key-01');
      expect(source.status).toBe(201);
      expect(
        (await confirm(token, source.body.operationId, source.body.proof)).status
      ).toBe(403);
      expect((await access(token)).status).toBe(200);
      const prepared = await prepare(token, first, key, 'administrator');
      expect(prepared.status).toBe(201);
      const { operationId, proof } = prepared.body;
      const committed = await confirm(token, operationId, proof);
      expect(committed.status).toBe(200);
      expect(committed.body.session.context).toEqual({
        organizationId: first,
        role: 'administrator',
      });
      const receipt = await recover(operationId, proof);
      expect(receipt.body.destination).toEqual(committed.body.session.context);
      expectPrivateReceipt(receipt);
    });

    it('AC-003: refuses a receipt after destination ineligibility without changing the committed session', async () => {
      const token = (await login()).body.accessToken as string;
      const { operationId, proof } = (await prepare(token)).body;
      const committed = await confirm(token, operationId, proof);
      expect(committed.status).toBe(200);

      // Exercise the receipt's own revalidation independently from membership invalidation events.
      const eligibility = loseDestinationEligibility(second);
      const refused = await recover(operationId, proof);
      expect(refused.status).toBe(403);
      expect(refused.body).toEqual({
        error: expect.objectContaining({ code: 'FORBIDDEN' }),
      });
      expectPrivateReceipt(refused);

      eligibility.mockRestore();
      expect((await access(committed.body.session.accessToken)).status).toBe(200);
      const receipt = await recover(operationId, proof);
      expect(receipt.status).toBe(200);
      expect(receipt.body.state).toBe('committed');
      expectPrivateReceipt(receipt);

      const tenant = (await tenants.find(second))!;
      tenant.tenantUserRolesMap.get(email)![0].deactivate();
      await tenants.update(second, tenant);
      const invalidated = await recover(operationId, proof);
      expect(invalidated.status).toBe(409);
      expect(invalidated.body.error.code).toBe('TRANSITION_SUPERSEDED');
      expectPrivateReceipt(invalidated);
    });

    it('AC-003: revalidates eligibility again on explicit resumption after a positive receipt', async () => {
      const origin = await login();
      const token = origin.body.accessToken as string;
      const { operationId, proof } = (await prepare(token)).body;
      const committed = await confirm(token, operationId, proof);
      expect(committed.status).toBe(200);
      const receipt = await recover(operationId, proof);
      expect(receipt.status).toBe(200);
      expect(receipt.body.state).toBe('committed');
      expectPrivateReceipt(receipt);

      const eligibility = loseDestinationEligibility(second);
      const refused = await resume(
        operationId,
        proof,
        cookie(committed),
        committed.body.refreshSlot
      );
      expect(refused.status).toBe(403);
      expectPrivateReceipt(refused);
      eligibility.mockRestore();
      const allowed = await resume(operationId, proof, cookie(origin));
      expect(allowed.status).toBe(200);
      expect(allowed.body.refreshSlot).toBe(committed.body.refreshSlot);
      expect(allowed.body.session.accessToken).toBe(committed.body.session.accessToken);
      expect(cookie(allowed)).toBe(cookie(committed));
    });

    it('AC-003: resumes through an isolated source slot after another authenticated switch', async () => {
      const origin = await login();
      const firstProof = (await prepare(origin.body.accessToken)).body;
      const switched = await confirm(
        origin.body.accessToken,
        firstProof.operationId,
        firstProof.proof
      );
      const token = switched.body.session.accessToken as string;
      const nextProof = (await prepare(token, first)).body;
      const next = await confirm(token, nextProof.operationId, nextProof.proof);
      const originalSlot = switched.body.refreshSlot as string;
      expect(next.status).toBe(200);
      const noFallback = await resume(
        nextProof.operationId,
        nextProof.proof,
        cookie(origin)
      );
      expect(noFallback.status).toBe(401);
      expectPrivateReceipt(noFallback);
      const recovered = await resume(
        nextProof.operationId,
        nextProof.proof,
        cookie(switched),
        originalSlot
      );
      expect(recovered.status).toBe(200);
      expect(recovered.body.session.accessToken).toBe(next.body.session.accessToken);
      expect(cookie(recovered)).toBe(cookie(next));
      expect(recovered.body.refreshSlot).not.toBe(originalSlot);
    });

    it('AC-003: clips slot cookie and access lifetime to the original authentication deadline', async () => {
      const now = Math.floor(Date.now() / 1000) * 1000;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      const origin = await login();
      const deadline = now + 8 * 60 * 60 * 1000;
      clock.mockReturnValue(deadline - 30_000);
      const freshSource = await refresh(cookie(origin));
      expect(freshSource.status).toBe(200);
      expect(freshSource.body).not.toHaveProperty('refreshSlot');
      const token = freshSource.body.accessToken as string;
      const prepared = await prepare(token);
      expect(prepared.status).toBe(201);
      const { operationId, proof } = prepared.body;
      const committed = await confirm(token, operationId, proof);
      expect(committed.status).toBe(200);
      expect(committed.body.session.expiresIn).toBe(30);
      expect(Date.parse(committed.body.session.authExpiresAt)).toBe(deadline);
      expect(cookies(committed)[0]).toContain('Max-Age=30');

      clock.mockReturnValue(deadline - 2_000);
      const rotated = await refresh(cookie(committed), committed.body.refreshSlot);
      expect(rotated.status).toBe(200);
      expect(rotated.body.expiresIn).toBe(2);
      expect(Date.parse(rotated.body.authExpiresAt)).toBe(deadline);
      expect(cookies(rotated)[0]).toContain('Max-Age=2');
      clock.mockReturnValue(deadline);
      const expired = await refresh(cookie(rotated), rotated.body.refreshSlot);
      expect(expired.status).toBe(401);
      expectPrivateReceipt(expired);
    });

    it('AC-003: revokes only the exact operation destination or the authenticated matching slot', async () => {
      const origin = await login();
      const { operationId, proof } = (await prepare(origin.body.accessToken)).body;
      const committed = await confirm(origin.body.accessToken, operationId, proof);
      expect(committed.status).toBe(200);
      const token = committed.body.session.accessToken as string;
      const slot = committed.body.refreshSlot as string;
      const withoutSlot = await revokeCurrent(token, cookie(committed));
      expect(withoutSlot.status).toBe(401);
      expectPrivateReceipt(withoutSlot);
      const mismatch = await revokeCurrent(token, slotCookieWith(slot, origin), slot);
      expect(mismatch.status).toBe(401);
      expectPrivateReceipt(mismatch);
      expect((await access(token)).status).toBe(200);

      const unrelated = await login();
      const revoked = await revokeDestination(operationId, proof);
      expect(revoked.status).toBe(204);
      expectPrivateReceipt(revoked);
      expect((await access(token)).status).toBe(401);
      expect((await access(unrelated.body.accessToken)).status).toBe(200);
      expect((await revokeDestination(operationId, proof)).status).toBe(409);

      const next = (await prepare(unrelated.body.accessToken)).body;
      const destination = await confirm(
        unrelated.body.accessToken,
        next.operationId,
        next.proof
      );
      const logout = await revokeCurrent(
        destination.body.session.accessToken,
        cookie(destination),
        destination.body.refreshSlot
      );
      expect(logout.status).toBe(204);
      expect(cookies(logout)).toHaveLength(1);
      expect(cookies(logout)[0]).toContain(
        `${sharedCookie}-${destination.body.refreshSlot}=; Path=/; Max-Age=0`
      );
      expect((await recover(next.operationId, next.proof)).status).toBe(409);
    });

    it('AC-002: preserves only isolated selection after losing the origin and requires a new choice', async () => {
      const session = await request(app)
        .post(auth + '/sessions')
        .set('Origin', allowedOrigin)
        .send({
          email,
          password,
          organizationId: first,
          role: 'master',
          sessionMode: 'slot',
        });
      expect(session.status).toBe(201);
      expect(cookies(session)).toHaveLength(1);
      expect(cookie(session)).toMatch(`${sharedCookie}-${session.body.refreshSlot}=`);
      expect((await slotOptions(session)).body.originStatus).toBe('eligible');
      const earlier = await slotPrepare(session);
      expect(earlier.status).toBe(201);

      await setOriginActive(false);
      const refused = await slotConfirm(session, earlier);
      expect(refused.status).toBe(409);
      expectPrivateReceipt(refused);
      expect((await slotPrepare(session)).body.error.code).toBe('TRANSITION_SUPERSEDED');
      expect((await access(session.body.accessToken)).status).toBe(401);
      const stale = await refresh(cookie(session), session.body.refreshSlot);
      expect(stale.status).toBe(401);
      expectPrivateReceipt(stale);
      const passwordChange = await selectUsing(
        request(app)
          .put(auth + '/credentials/password')
          .auth(session.body.accessToken, { type: 'bearer' }),
        session
      ).send({ currentPassword: password, newPassword: 'DifferentPassword123!' });
      expect(passwordChange.status).toBe(401);

      await setOriginActive(true);
      expect((await access(session.body.accessToken)).status).toBe(401);
      expect((await slotOptions(session)).body).toEqual({
        originStatus: 'ineligible',
        data: [{ organizationId: second, roles: ['master'] }],
      });
      const noReturn = await slotPrepare(
        session,
        'context-operation-key-no-return',
        first
      );
      expect(noReturn.status).toBe(403);
      const next = await slotPrepare(session, 'context-operation-key-new');
      expect(next.status).toBe(201);
      const pending = await recover(next.body.operationId, next.body.proof);
      expect(pending.body.state).toBe('prepared');
      expectPrivateReceipt(pending);
      const wrongMode = await confirm(
        session.body.accessToken,
        next.body.operationId,
        next.body.proof
      );
      expect(wrongMode.status).toBe(409);
      const switched = await slotConfirm(session, next);
      expect(switched.status).toBe(200);
      expect(switched.body.session.authExpiresAt).toBe(session.body.authExpiresAt);
      expect(switched.body.session.context).toEqual({
        organizationId: second,
        role: 'master',
      });
      expect((await access(switched.body.session.accessToken)).status).toBe(200);
      expect((await slotOptions(session)).status).toBe(401);
    });

    it('AC-002/003: migrates only the eligible family authority and allows restricted logout', async () => {
      const legacy = await login();
      await setOriginActive(false);
      const outage = jest
        .spyOn(PeopleReferencesService.prototype, 'membershipOptions')
        .mockRejectedValueOnce(new Error('read unavailable'));
      const unavailable = await refresh(cookie(legacy)).send({ sessionMode: 'slot' });
      expect(unavailable.status).toBe(503);
      expect(unavailable.body.error.code).toBe('CONTEXT_REVALIDATION_UNAVAILABLE');
      expectPrivateReceipt(unavailable);
      outage.mockRestore();

      const migration = await refresh(cookie(legacy)).send({ sessionMode: 'slot' });
      expect(migration.status).toBe(200);
      expect(migration.body).toEqual({
        originStatus: 'ineligible',
        authExpiresAt: expect.any(String),
        refreshSlot: expect.any(String),
      });
      expect(cookies(migration)).toHaveLength(1);
      const slot = migration.body.refreshSlot as string;
      expect(cookie(migration)).toMatch(`${sharedCookie}-${slot}=`);
      const noFallback = await setSessionCookie(
        request(app)
          .get(auth + '/context-options')
          .auth(legacy.body.accessToken, { type: 'bearer' }),
        cookie(legacy),
        slot
      );
      expect(noFallback.status).toBe(401);
      expectPrivateReceipt(noFallback);
      expect((await refresh(cookie(legacy)).send({ sessionMode: 'slot' })).status).toBe(
        401
      );
      const target = (await tenants.find(second))!;
      target.tenantUserRolesMap.get(email)![0].deactivate();
      await tenants.update(second, target);
      expect((await slotOptions(migration)).body).toEqual({
        originStatus: 'ineligible',
        data: [],
      });
      const logout = await selectUsing(
        request(app).delete(auth + '/sessions/current'),
        migration
      );
      expect(logout.status).toBe(204);
      expect(cookies(logout)[0]).toContain(`${sharedCookie}-${slot}=; Path=/; Max-Age=0`);
      expect((await slotOptions(migration)).status).toBe(401);
    });

    it('AC-002: serializes confirmation with a concurrent destination membership write', async () => {
      const origin = await login();
      const { operationId, proof } = (await prepare(origin.body.accessToken)).body;
      let releaseWrite!: () => void;
      let markWriteStarted!: () => void;
      const waitInWrite = new Promise<void>(resolve => {
        releaseWrite = resolve;
      });
      const writeStarted = new Promise<void>(resolve => {
        markWriteStarted = resolve;
      });
      const write = unitOfWork.write(async () => {
        const destination = (await tenants.find(second))!;
        destination.tenantUserRolesMap.get(email)![0].deactivate();
        await tenants.update(second, destination);
        markWriteStarted();
        await waitInWrite;
      });
      await writeStarted;
      let markConfirmationQueued!: () => void;
      const confirmationQueued = new Promise<void>(resolve => {
        markConfirmationQueued = resolve;
      });
      const writeThrough = unitOfWork.write.bind(unitOfWork);
      jest.spyOn(unitOfWork, 'write').mockImplementationOnce(work => {
        const queued = writeThrough(work);
        markConfirmationQueued();
        return queued;
      });
      const confirmation = confirm(origin.body.accessToken, operationId, proof).then(
        response => response
      );
      await confirmationQueued;
      releaseWrite();
      await write;
      const denied = await confirmation;
      expect(denied.status).toBe(403);
      expectPrivateReceipt(denied);
      expect((await access(origin.body.accessToken)).status).toBe(200);
    });

    it('AC-003: keeps transient revalidation separate from revocation of an ineligible destination', async () => {
      const origin = await login();
      const { operationId, proof } = (await prepare(origin.body.accessToken)).body;
      const committed = await confirm(origin.body.accessToken, operationId, proof);
      const slot = committed.body.refreshSlot as string;
      const unavailable = jest.spyOn(
        PeopleReferencesService.prototype,
        'membershipOptions'
      );
      const endpoints = [
        () => recover(operationId, proof),
        () => resume(operationId, proof, cookie(committed), slot),
        () =>
          selectUsing(
            request(app)
              .put(auth + '/credentials/password')
              .auth(committed.body.session.accessToken, { type: 'bearer' }),
            committed
          ).send({ currentPassword: password, newPassword: 'DifferentPassword123!' }),
      ];
      for (const invoke of endpoints) {
        unavailable.mockRejectedValueOnce(new Error('read unavailable'));
        const response = await invoke();
        expect(response.status).toBe(503);
        expect(response.body.error.code).toBe('CONTEXT_REVALIDATION_UNAVAILABLE');
        expectPrivateReceipt(response);
      }
      expect((await recover(operationId, proof)).body.state).toBe('committed');

      const destination = (await tenants.find(second))!;
      destination.tenantUserRolesMap.get(email)![0].deactivate();
      await tenants.update(second, destination);
      expect((await recover(operationId, proof)).status).toBe(409);
      expect((await resume(operationId, proof, cookie(committed), slot)).status).toBe(
        409
      );
      const revoked = await revokeDestination(operationId, proof);
      expect(revoked.status).toBe(204);
      expectPrivateReceipt(revoked);
      expect((await slotOptions(committed)).status).toBe(401);
    });

    it('AC-R12-003-02/04: revalidates destination after preparation and source after logout', async () => {
      const token = (await login()).body.accessToken as string;
      const { operationId, proof } = (await prepare(token)).body;
      const tenant = (await tenants.find(second))!;
      tenant.tenantUserRolesMap.get(email)![0].deactivate();
      await tenants.update(second, tenant);
      const denied = await confirm(token, operationId, proof);
      expect(denied.status).toBe(403);
      expect(cookies(denied)).toHaveLength(0);
      expect((await access(token)).status).toBe(200);

      tenant.tenantUserRolesMap.get(email)![0].reactivate();
      await tenants.update(second, tenant);
      const receipt = await recover(operationId, proof);
      expect(receipt.status).toBe(200);
      expect(receipt.body.state).toBe('rejected');
      expectPrivateReceipt(receipt);
      expect(receipt.body.error).toMatchObject({ code: 'FORBIDDEN' });
      expect(receipt.body.error.requestId).toBe(receipt.header['x-request-id']);
      expect((await confirm(token, operationId, proof)).status).toBe(403);
      expect(
        (
          await request(app)
            .delete(auth + '/sessions/current')
            .set('Origin', allowedOrigin)
            .auth(token, { type: 'bearer' })
        ).status
      ).toBe(204);
      expect((await recover(operationId, proof)).status).toBe(409);
    });

    it('AC-R12-003-03/04: only one of a confirmation and a concurrent refresh can advance the source', async () => {
      const started = await login();
      const token = started.body.accessToken as string;
      const { operationId, proof } = (await prepare(token)).body;
      const [confirmation, rotation] = await Promise.all([
        confirm(token, operationId, proof),
        refresh(cookie(started)),
      ]);
      if (confirmation.status === 200) {
        expect(rotation.status).toBe(401);
        expect((await recover(operationId, proof)).status).toBe(200);
      } else {
        expect(rotation.status).toBe(200);
        expect(confirmation.status).toBe(409);
        expect(confirmation.body.error.code).toBe('TRANSITION_SUPERSEDED');
      }
    });

    it('AC-R12-003-03/04: refuses confirmation after refresh and rejects expired proof', async () => {
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      const started = await login();
      const { operationId, proof } = (await prepare(started.body.accessToken)).body;
      const rotated = await refresh(cookie(started));
      expect(rotated.status).toBe(200);
      expect((await confirm(rotated.body.accessToken, operationId, proof)).status).toBe(
        409
      );
      clock.mockReturnValue(now + 15 * 60 * 1000);
      const expired = await recover(operationId, proof);
      expect(expired.status).toBe(401);
      expectPrivateReceipt(expired);
      expect((await login()).status).toBe(201);
      expect((await recover(operationId, proof)).status).toBe(401);
      clock.mockReturnValue(now + 8 * 60 * 60 * 1000);
      expect((await prepare(rotated.body.accessToken)).status).toBe(401);
    });
  });

  describe('REGRESSION', () => {
    it('preserves the full length of a new password, including multibyte characters', async () => {
      const original = await login();
      const base = '🔐'.repeat(123);
      const newPassword = base + 'Novo!';
      const change = (value: string) =>
        request(app)
          .put(auth + '/credentials/password')
          .set('Origin', allowedOrigin)
          .auth(original.body.accessToken, { type: 'bearer' })
          .send({ currentPassword: password, newPassword: value });
      expect((await change('🔐'.repeat(4))).status).toBe(400);
      expect((await change('🔐'.repeat(129))).status).toBe(400);
      expect((await change(newPassword)).status).toBe(204);
      expect((await login(first, newPassword)).status).toBe(201);
      expect((await login(first, base + 'Else!')).status).toBe(401);
    });

    it('AC-R12-003-03: permits only the configured CORS origin for confirmation and receipt', async () => {
      const token = (await login()).body.accessToken as string;
      const { operationId, proof } = (await prepare(token)).body;
      for (const [url, method, headers] of [
        [
          `${operations}/${operationId}/confirm`,
          'POST',
          'aUtHoRiZaTiOn,content-type,X-Context-Transition-Proof',
        ],
        [`${operations}/${operationId}`, 'GET', 'x-context-transition-proof'],
      ]) {
        const options = (origin: string) =>
          request(app)
            .options(url)
            .set('Origin', origin)
            .set('Access-Control-Request-Method', method)
            .set('Access-Control-Request-Headers', headers);
        const allowed = await options(allowedOrigin);
        expect(allowed.status).toBe(204);
        expect(allowed.header['access-control-allow-origin']).toBe(allowedOrigin);
        expect(allowed.header['access-control-allow-credentials']).toBe('true');
        expect(allowed.header['access-control-allow-methods'].split(',')).toContain(
          method
        );
        const allowedHeaders = allowed.header['access-control-allow-headers']
          .toLowerCase()
          .split(',');
        expect(allowedHeaders).toEqual(
          expect.arrayContaining(headers.toLowerCase().split(','))
        );
        expect(allowedHeaders).toEqual(
          expect.arrayContaining([
            'if-match',
            'idempotency-key',
            'x-context-refresh-slot',
            'x-assisted-first-access-proof',
          ])
        );
        expect(allowedHeaders).not.toContain('*');
        const foreign = await options(foreignOrigin);
        expect(foreign.header['access-control-allow-origin']).toBeUndefined();
      }
      const failed = await confirm(token, operationId, proof, foreignOrigin);
      expect(failed.status).toBe(403);
      expect(failed.header['access-control-allow-origin']).toBeUndefined();
      expect((await recover(operationId, proof)).body.state).toBe('prepared');
      const missing = await request(app)
        .get(`${operations}/${operationId}`)
        .set('Origin', allowedOrigin);
      expect(missing.status).toBe(401);
      expectPrivateReceipt(missing);
      const confirmed = await confirm(token, operationId, proof);
      expect(confirmed.status).toBe(200);
      expect(confirmed.header['access-control-expose-headers'].split(',')).toEqual([
        'ETag',
        'X-Request-Id',
      ]);
    });
  });
});
