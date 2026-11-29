import request from 'supertest';
import type { Application } from 'express';
import type MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';

const email = 'master@transition.example';
const password = 'Password123!';
const allowedOrigin = 'http://localhost:4200';
const foreignOrigin = 'https://foreign.example';
const auth = '/api/v1/auth';
const operations = auth + '/context-transitions';
const proofHeader = 'X-Context-Transition-Proof';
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
  const prepare = (token: string, organizationId = second, operationKey = key) =>
    request(app)
      .post(operations)
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', operationKey)
      .send({ organizationId, role: 'master' });
  const confirm = (token: string, id: string, proof: string, origin = allowedOrigin) =>
    request(app)
      .post(`${operations}/${id}/confirm`)
      .auth(token, { type: 'bearer' })
      .set(proofHeader, proof)
      .set('Origin', origin);
  const recover = (id: string, proof: string, origin = allowedOrigin) =>
    request(app).get(`${operations}/${id}`).set(proofHeader, proof).set('Origin', origin);
  const access = (token: string) =>
    request(app).get('/api/v1/subjects').auth(token, { type: 'bearer' });
  const cookies = (response: request.Response) => response.get('Set-Cookie') ?? [];
  const cookie = (response: request.Response) => cookies(response)[0].split(';')[0];
  const refresh = (value: string) =>
    request(app)
      .post(auth + '/sessions/refresh')
      .set('Origin', allowedOrigin)
      .set('Cookie', value);

  beforeEach(async () => {
    const composition = createApplication();
    app = composition.http.getNativeServer();
    tenants = composition.tenantRepository;
    first = await register('12345678000111');
    second = await register('12345678000122');
  });
  afterEach(() => jest.restoreAllMocks());

  describe('PRD', () => {
    it('AC-R12-003-01/02/03: lists own contexts, prepares idempotently and returns the exact committed credentials', async () => {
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
      expect(cookies(pending)).toHaveLength(0);
      expect((await access(oldToken)).status).toBe(200);

      clock.mockReturnValue(now + 5_000);
      const committed = await confirm(oldToken, operationId, proof);
      expect(committed.status).toBe(200);
      expect(committed.header['cache-control']).toBe('no-store');
      expect(cookies(committed)[0]).toMatch(
        /; Path=\/; Max-Age=28795; HttpOnly; Secure; SameSite=Lax$/
      );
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
      expect(cookies(foreign)).toHaveLength(0);

      clock.mockReturnValue(now + 10_000);
      const recovered = await recover(operationId, proof);
      expect(recovered.status).toBe(200);
      expect(cookie(recovered)).toBe(cookie(committed));
      expect(recovered.body.session.accessToken).toBe(committed.body.session.accessToken);
      expect(recovered.body.session.expiresIn).toBe(committed.body.session.expiresIn - 5);
      expect((await confirm(oldToken, operationId, proof)).body).toEqual(recovered.body);
      expect((await refresh(cookie(recovered))).status).toBe(200);
      const superseded = await recover(operationId, proof);
      expect(superseded.status).toBe(409);
      expect(superseded.body.error.code).toBe('TRANSITION_SUPERSEDED');
      expect(cookies(superseded)).toHaveLength(0);
    });

    it('AC-R12-017: only the holder can change the password and prior sessions and receipts stop working', async () => {
      const loginResponse = await login();
      const oldToken = loginResponse.body.accessToken as string;
      const { operationId, proof } = (await prepare(oldToken)).body;
      const committed = await confirm(oldToken, operationId, proof);
      expect(committed.status).toBe(200);
      const token = committed.body.session.accessToken as string;
      const change = (body: object) =>
        request(app)
          .put(auth + '/credentials/password')
          .set('Origin', allowedOrigin)
          .auth(token, { type: 'bearer' })
          .send(body);
      const newPassword = 'OtherPassword123!';
      expect(
        (await change({ currentPassword: password, newPassword, email })).status
      ).toBe(400);
      expect((await change({ currentPassword: 'incorrect', newPassword })).status).toBe(
        401
      );
      expect((await access(token)).status).toBe(200);
      const changed = await change({ currentPassword: password, newPassword });
      expect(changed.status).toBe(204);
      expect(cookies(changed)[0]).toContain('Max-Age=0');
      expect((await access(token)).status).toBe(401);
      expect((await recover(operationId, proof)).status).toBe(409);
      expect((await login(first)).status).toBe(401);
      expect((await login(first, newPassword)).status).toBe(201);
    });
  });

  describe('EDGE CASES', () => {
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
      expect(cookies(expired)).toHaveLength(0);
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
          expect.arrayContaining(['if-match', 'idempotency-key'])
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
      expect(cookies(missing)).toHaveLength(0);
      const confirmed = await confirm(token, operationId, proof);
      expect(confirmed.status).toBe(200);
      expect(confirmed.header['access-control-expose-headers'].split(',')).toEqual([
        'ETag',
        'X-Request-Id',
      ]);
    });
  });
});
