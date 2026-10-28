import request from 'supertest';
import { REFRESH_COOKIE } from '@/modules/authentication-authorization-management/interface/route/session.route';
process.env.JWT_SECRET = 'synthetic-onboarding-test-secret';
process.env.ENVIRONMENT = 'development';
const { createApplication } =
  jest.requireActual<typeof import('@/main/app')>('@/main/app');
const email = 'master@onboarding.example';
const password = 'Password123!';
const input = { email, password, role: 'master', cnpj: '12.345.678/0001-90' };

describe('FEAT-001 — real app onboarding', () => {
  let composition: ReturnType<typeof createApplication>;
  beforeEach(() => {
    composition = createApplication();
  });
  const post = (body: object) =>
    request(composition.http.getNativeServer()).post('/registerTenant').send(body);

  describe('PRD', () => {
    it('AC-FR-001-01 / D-023: creates credential and active master without session or profile', async () => {
      const result = await post(input);
      expect(result.status).toBe(201);
      expect(result.body).toEqual({ email, masterId: expect.any(String) });
      expect(result.headers['set-cookie']).toBeUndefined();
      const user = await composition.authUserRepository.find(email);
      expect(user?.password).not.toBe(password);
      expect(await user?.comparePassword(password)).toBe(true);
      const tenant = await composition.tenantRepository.find(result.body.masterId);
      const membership = tenant?.tenantUserRolesMap.get(email);
      expect(membership).toHaveLength(1);
      expect(membership?.[0].role).toBe('master');
      expect(membership?.[0].isActive).toBe(true);
      expect(membership?.[0].isPending).toBe(false);
    });
    it('AC-FR-001-01/03: reuses proven credential and preserves secret, previous membership and session', async () => {
      const first = await post(input);
      const before = await composition.authUserRepository.find(email);
      const tenantBefore = await composition.tenantRepository.find(first.body.masterId);
      const app = composition.http.getNativeServer();
      const session = await request(app)
        .post('/api/v1/auth/sessions')
        .set('Origin', 'http://localhost:4200')
        .send({ email, password, organizationId: first.body.masterId, role: 'master' });
      expect(session.status).toBe(201);
      const second = await post({ ...input, cnpj: '98765432000110' });
      expect(second.status).toBe(201);
      expect(second.body.masterId).not.toBe(first.body.masterId);
      expect(second.headers['set-cookie']).toBeUndefined();
      expect((await composition.authUserRepository.find(email))?.password).toBe(
        before?.password
      );
      expect(await composition.tenantRepository.find(first.body.masterId)).toEqual(
        tenantBefore
      );
      const refreshed = await request(app)
        .post('/api/v1/auth/sessions/refresh')
        .set('Origin', 'http://localhost:4200')
        .set('Cookie', session.headers['set-cookie'][0].split(';')[0]);
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.context.organizationId).toBe(first.body.masterId);
    });
    it('AC-FR-001-03: grants master only in the newly created organization', async () => {
      const first = await post(input);
      const other = 'other@onboarding.example';
      const second = await post({ ...input, email: other, cnpj: '98765432000110' });
      expect(second.status).toBe(201);
      expect(
        (
          await composition.tenantRepository.find(first.body.masterId)
        )?.tenantUserRolesMap.has(other)
      ).toBe(false);
      expect(await composition.tenantRepository.findByEmail(other)).toHaveLength(1);
    });
  });
  describe('EDGE CASES', () => {
    it.each([
      { email: undefined },
      { password: undefined },
      { cnpj: undefined },
      { role: undefined },
      { email: 'invalid' },
      { email: null },
      { email: 123 },
      { password: null },
      { password: 123 },
      { cnpj: null },
      { cnpj: 123 },
      { role: null },
      { role: 123 },
      { password: '' },
      { cnpj: '123' },
      { cnpj: '11111111111111' },
      // REGRESSION AC-FR-001-02: a non-master role is invalid public input, not a missing session.
      { role: 'administrator' },
      { role: 'student' },
      { role: 'unknown' },
    ])('AC-FR-001-02: refuses invalid input %j without publishing', async change => {
      const result = await post({ ...input, ...change });
      expect(result.status).toBe(Object.values(change).includes(undefined) ? 400 : 422);
      expect(result.body).toEqual(
        expect.objectContaining({ code: expect.any(String), message: expect.any(String) })
      );
      expect(await composition.authUserRepository.find(email)).toBeNull();
      expect(await composition.tenantRepository.findByEmail(email)).toEqual([]);
      expect(result.headers['set-cookie']).toBeUndefined();
    });
    it('AC-FR-001-01 / REGRESSION: extra creationMode does not enable authenticated registration modes', async () => {
      const result = await post({ ...input, creationMode: 'partial' });
      expect(result.status).toBe(201);
      expect(result.body).toEqual({ email, masterId: expect.any(String) });
      expect(result.headers['set-cookie']).toBeUndefined();
    });
    it('AC-FR-001-01: ignores invalid bearer/refresh cookie and creates no session', async () => {
      const result = await request(composition.http.getNativeServer())
        .post('/registerTenant')
        .set('Authorization', 'Bearer invalid')
        .set('Cookie', `${REFRESH_COOKIE}=invalid`)
        .send(input);
      expect(result.status).toBe(201);
      expect(Object.keys(result.body).sort()).toEqual(['email', 'masterId']);
      expect(result.headers['set-cookie']).toBeUndefined();
    });
  });
  describe('REGRESSION', () => {
    it('AC-FR-001-02: duplicate normalized CNPJ never publishes the new credential', async () => {
      await post(input);
      const other = 'duplicate@onboarding.example';
      const result = await post({ ...input, email: other, cnpj: '12345678000190' });
      expect(result.status).toBe(409);
      expect(result.body).toEqual(
        expect.objectContaining({ code: expect.any(String), message: expect.any(String) })
      );
      expect(await composition.authUserRepository.find(other)).toBeNull();
      expect(await composition.tenantRepository.findByEmail(other)).toEqual([]);
      expect(await composition.tenantRepository.findByEmail(email)).toHaveLength(1);
    });
    it('AC-FR-001-01/02: wrong existing password never creates organization or resets credential', async () => {
      await post(input);
      const before = await composition.authUserRepository.find(email);
      const result = await post({
        ...input,
        password: 'WrongPassword!',
        cnpj: '98765432000110',
      });
      expect(result.status).toBe(409);
      expect(result.body).toEqual(
        expect.objectContaining({ code: expect.any(String), message: expect.any(String) })
      );
      expect((await composition.authUserRepository.find(email))?.password).toBe(
        before?.password
      );
      expect(await composition.tenantRepository.findByEmail(email)).toHaveLength(1);
    });
  });
});
