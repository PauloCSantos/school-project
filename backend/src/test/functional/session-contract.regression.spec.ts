import request from 'supertest';
import { Application } from 'express';
import { RoleUsersEnum, StatesEnum } from '@/modules/@shared/enums/enums';
import { ContextualSessionService } from '@/modules/authentication-authorization-management/application/services/contextual-session.service';
import { TenantUserRole } from '@/modules/authentication-authorization-management/domain/entity/tenant-user.entity';
import Tenant from '@/modules/authentication-authorization-management/domain/entity/tenant.entity';
import AuthUser from '@/modules/authentication-authorization-management/domain/entity/user.entity';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import Id from '@/modules/@shared/domain/value-object/id.value-object';

process.env.JWT_SECRET = 'session-contract-test-secret';
process.env.ENVIRONMENT = 'development';
let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});
const origin = 'http://localhost:4200';
const email = 'shared@contract.example';
const password = 'Password123!';
const base = '/api/v1/auth';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('FEAT-002 real application session contract — D-031 / D-027', () => {
  let composition: ReturnType<typeof createApplication>;
  let app: Application;
  let organizationId: string;
  let foreignId: string;
  beforeEach(async () => {
    composition = createApplication();
    app = composition.http.getNativeServer();
    const service = new AuthUserService();
    for (const address of [email, 'admin@contract.example']) {
      const user = new AuthUser({ email: address, password }, service);
      await user.hashPassword();
      await composition.authUserRepository.create(user);
    }
    const a = new Tenant({ id: new Id().value, cnpj: '12345678000111' });
    const b = new Tenant({ id: new Id().value, cnpj: '12345678000122' });
    a.addTenantUserRole(email, RoleUsersEnum.STUDENT);
    a.addTenantUserRole('admin@contract.example', RoleUsersEnum.ADMINISTRATOR);
    b.addTenantUserRole(email, RoleUsersEnum.MASTER);
    organizationId = a.id;
    foreignId = b.id;
    await composition.tenantRepository.create(a);
    await composition.tenantRepository.create(b);
  });
  afterEach(() => jest.restoreAllMocks());
  const cookie = (response: request.Response) =>
    response.headers['set-cookie'][0].split(';')[0];
  function session(address = email, tenant = organizationId, role = 'student') {
    return request(app)
      .post(base + '/sessions')
      .set('Origin', origin)
      .send({ email: address, password, organizationId: tenant, role });
  }
  function envelope(response: request.Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(Object.keys(response.body)).toEqual(['error']);
    expect(response.body.error).toEqual({
      code,
      message: expect.any(String),
      requestId: expect.stringMatching(uuid),
    });
    expect(response.headers['x-request-id']).toBe(response.body.error.requestId);
    expect(response.headers['cache-control']).toBe('no-store');
  }
  function protectedCookie(response: request.Response, removed = false) {
    const value = response.headers['set-cookie'][0];
    expect(value).toMatch(/^__Host-school_refresh=/);
    for (const flag of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax'])
      expect(value.split('; ').slice(1)).toContain(flag);
    expect(value).not.toMatch(/Domain=/i);
    if (removed) expect(value).toContain('Max-Age=0');
  }
  it('AC-FR-002-01/02, D-031: discover, create, rotate and remove canonical browser cookie', async () => {
    const discovery = await request(app)
      .post(base + '/context-options')
      .send({ email, password });
    expect(discovery.body.data).toEqual([
      { organizationId, roles: ['student'] },
      { organizationId: foreignId, roles: ['master'] },
    ]);
    expect(discovery.headers['set-cookie']).toBeUndefined();
    const created = await session();
    expect(created.status).toBe(201);
    protectedCookie(created);
    const refreshed = await request(app)
      .post(base + '/sessions/refresh')
      .set('Origin', origin)
      .set('Cookie', cookie(created));
    expect(refreshed.status).toBe(200);
    protectedCookie(refreshed);
    expect(cookie(refreshed)).not.toBe(cookie(created));
    const logout = await request(app)
      .delete(base + '/sessions/current')
      .set('Origin', origin)
      .auth(refreshed.body.accessToken, { type: 'bearer' });
    expect(logout.status).toBe(204);
    protectedCookie(logout, true);
    envelope(
      await request(app)
        .post(base + '/sessions/refresh')
        .set('Origin', origin)
        .set('Cookie', cookie(refreshed)),
      401,
      'UNAUTHORIZED'
    );
  });
  it('AC-FR-002-03, D-031: all four operations use ErrorEnvelope; legacy cookie is rejected', async () => {
    const responses = [
      await request(app)
        .post(base + '/context-options')
        .send({ email, password: 'Wrong123!' }),
      await session(email, new Id().value),
      await request(app)
        .post(base + '/sessions/refresh')
        .set('Origin', origin)
        .set('Cookie', 'schoolproject_refresh=obsolete'),
      await request(app)
        .delete(base + '/sessions/current')
        .set('Origin', origin),
    ];
    responses.forEach((response, index) =>
      envelope(
        response,
        index === 1 ? 403 : 401,
        index === 1 ? 'FORBIDDEN' : 'UNAUTHORIZED'
      )
    );
    envelope(
      await request(app)
        .post(base + '/context-options')
        .send({ email, password, extra: true }),
      400,
      'BAD_REQUEST'
    );
    expect(new Set(responses.map(r => r.body.error.requestId)).size).toBe(4);
  });
  it.each(['discover', 'create', 'refresh', 'revoke'] as const)(
    'D-031: unexpected %s failure is safe and canonical',
    async operation => {
      jest
        .spyOn(ContextualSessionService.prototype, operation)
        .mockRejectedValueOnce(new Error('secret-stack-password'));
      const response =
        operation === 'discover'
          ? await request(app)
              .post(base + '/context-options')
              .send({ email, password })
          : operation === 'create'
            ? await session()
            : operation === 'refresh'
              ? await request(app)
                  .post(base + '/sessions/refresh')
                  .set('Origin', origin)
                  .set('Cookie', '__Host-school_refresh=opaque')
              : await request(app)
                  .delete(base + '/sessions/current')
                  .set('Origin', origin)
                  .auth('opaque', { type: 'bearer' });
      envelope(response, 500, 'INTERNAL_ERROR');
      expect(JSON.stringify(response.body)).not.toContain('secret-stack-password');
    }
  );
  it.each(['legacy', 'canonical'])(
    'AC-FR-003-01/02, D-027: %s local block preserves global credential and B session',
    async variant => {
      const local = await session();
      const foreign = await session(email, foreignId, 'master');
      const admin = await session(
        'admin@contract.example',
        organizationId,
        'administrator'
      );
      const before = await composition.authUserRepository.find(email);
      const refused = await request(app)
        .patch('/authUser')
        .auth(admin.body.accessToken, { type: 'bearer' })
        .send({ email, authUserDataToUpdate: { password: 'Changed123!' } });
      expect(refused.status).toBe(403);
      expect(await composition.authUserRepository.find(email)).toEqual(before);
      const memberships = await request(app)
        .get('/api/v1/memberships')
        .auth(admin.body.accessToken, { type: 'bearer' });
      const membership = memberships.body.data.find(
        (m: { role: string }) => m.role === 'student'
      );
      const blocked =
        variant === 'legacy'
          ? await request(app)
              .delete('/authUser/' + email)
              .auth(admin.body.accessToken, { type: 'bearer' })
          : await request(app)
              .patch('/api/v1/memberships/' + membership.id)
              .auth(admin.body.accessToken, { type: 'bearer' })
              .set('Content-Type', 'application/merge-patch+json')
              .set('If-Match', '"' + membership.version + '"')
              .send({ state: 'inactive', reason: 'Local block' });
      expect(blocked.status).toBe(200);
      expect(await composition.authUserRepository.find(email)).toEqual(before);
      expect(
        (
          await request(app)
            .post(base + '/sessions/refresh')
            .set('Origin', origin)
            .set('Cookie', cookie(local))
        ).status
      ).toBe(401);
      expect(
        (
          await request(app)
            .post(base + '/sessions/refresh')
            .set('Origin', origin)
            .set('Cookie', cookie(foreign))
        ).status
      ).toBe(200);
    }
  );
  it.each(['context-options', 'sessions', 'sessions/refresh', 'sessions/current'])(
    'D-031: malformed JSON at %s still uses the canonical error',
    async operation => {
      const query =
        operation === 'sessions/current'
          ? request(app).delete(base + '/' + operation)
          : request(app).post(base + '/' + operation);
      envelope(
        await query.set('Content-Type', 'application/json').send('{'),
        400,
        'BAD_REQUEST'
      );
    }
  );
  it('D-031: transaction failure outside the route is canonical and hides internals', async () => {
    jest
      .spyOn(composition.database, 'write')
      .mockRejectedValueOnce(new Error('transaction-secret'));
    const response = await session();
    envelope(response, 500, 'INTERNAL_ERROR');
    expect(JSON.stringify(response.body)).not.toContain('transaction-secret');
  });
  it('AC-FR-002-03: confirmation revalidates membership after discovery', async () => {
    expect(
      (
        await request(app)
          .post(base + '/context-options')
          .send({ email, password })
      ).body.data
    ).toHaveLength(2);
    const tenant = (await composition.tenantRepository.find(organizationId))!;
    tenant.tenantUserRolesMap.get(email)![0].deactivate();
    await composition.tenantRepository.update(organizationId, tenant);
    envelope(await session(), 403, 'FORBIDDEN');
    const discovery = await request(app)
      .post(base + '/context-options')
      .send({ email, password });
    expect(discovery.body.data).toEqual([
      { organizationId: foreignId, roles: ['master'] },
    ]);
  });
  it('AC-FR-002-03, NFR-001: access expiry and absolute refresh expiry use controlled time', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now());
    const now = Date.now();
    const created = await session();
    clock.mockReturnValue(now + 901000);
    envelope(
      await request(app)
        .delete(base + '/sessions/current')
        .set('Origin', origin)
        .auth(created.body.accessToken, { type: 'bearer' }),
      401,
      'UNAUTHORIZED'
    );
    const rotated = await request(app)
      .post(base + '/sessions/refresh')
      .set('Origin', origin)
      .set('Cookie', cookie(created));
    expect(rotated.status).toBe(200);
    clock.mockReturnValue(now + 8 * 60 * 60 * 1000 + 1000);
    envelope(
      await request(app)
        .post(base + '/sessions/refresh')
        .set('Origin', origin)
        .set('Cookie', cookie(rotated)),
      401,
      'UNAUTHORIZED'
    );
  });
  it('AC-FR-003-02/03: real composition denies other identity and foreign credential without mutation', async () => {
    const foreignEmail = 'foreign-only@contract.example';
    const user = new AuthUser({ email: foreignEmail, password }, new AuthUserService());
    await user.hashPassword();
    await composition.authUserRepository.create(user);
    const tenant = (await composition.tenantRepository.find(foreignId))!;
    tenant.addTenantUserRole(foreignEmail, RoleUsersEnum.STUDENT);
    await composition.tenantRepository.update(foreignId, tenant);
    const admin = await session(
      'admin@contract.example',
      organizationId,
      'administrator'
    );
    const student = await session();
    const before = await composition.authUserRepository.find(foreignEmail);
    for (const target of [foreignEmail, 'missing@contract.example']) {
      const response = await request(app)
        .get('/authUser/' + target)
        .auth(admin.body.accessToken, { type: 'bearer' });
      expect(response.status).toBe(404);
    }
    const other = await request(app)
      .get('/authUser/admin@contract.example')
      .auth(student.body.accessToken, { type: 'bearer' });
    expect(other.status).toBe(403);
    expect(await composition.authUserRepository.find(foreignEmail)).toEqual(before);
  });
  describe('EDGE CASES — current eligibility and credential state', () => {
    it('AC-FR-002-02/03: same-organization roles exclude pending links and require the confirmed role', async () => {
      const tenant = (await composition.tenantRepository.find(organizationId))!;
      tenant.tenantUserRolesMap.get(email)!.push(
        new TenantUserRole({ email, role: RoleUsersEnum.WORKER }),
        new TenantUserRole({
          email,
          role: RoleUsersEnum.TEACHER,
          state: StatesEnum.PENDING,
        })
      );
      await composition.tenantRepository.update(organizationId, tenant);
      const discovery = await request(app)
        .post(base + '/context-options')
        .send({ email, password });
      expect(discovery.status).toBe(200);
      expect(discovery.body).toEqual({
        data: [
          { organizationId, roles: ['student', 'worker'] },
          { organizationId: foreignId, roles: ['master'] },
        ],
      });
      expect(discovery.headers['set-cookie']).toBeUndefined();
      const selected = await session(email, organizationId, 'worker');
      expect(selected.status).toBe(201);
      expect(selected.body.context).toEqual({ organizationId, role: 'worker' });
      envelope(await session(email, organizationId, 'teacher'), 403, 'FORBIDDEN');
    });
    it.each([StatesEnum.INACTIVE, StatesEnum.PENDING])(
      'AC-FR-002-03: %s credential cannot discover or start a session',
      async state => {
        const before = (await composition.authUserRepository.find(email))!;
        const credential = new AuthUser(
          { email, password: before.password, isHashed: true, state },
          new AuthUserService()
        );
        await composition.authUserRepository.update(credential, email);
        const discovery = await request(app)
          .post(base + '/context-options')
          .send({ email, password });
        envelope(discovery, 401, 'UNAUTHORIZED');
        expect(discovery.body.data).toBeUndefined();
        const created = await session();
        envelope(created, 401, 'UNAUTHORIZED');
        expect(created.body.accessToken).toBeUndefined();
        expect(await composition.authUserRepository.find(email)).toEqual(credential);
      }
    );
    it('AC-FR-002-03, D-027: holder password change invalidates prior access and refresh in all organizations', async () => {
      const local = await session();
      const foreign = await session(email, foreignId, 'master');
      const updated = await request(app)
        .patch('/authUser')
        .auth(local.body.accessToken, { type: 'bearer' })
        .send({ email, authUserDataToUpdate: { password: 'Changed123!' } });
      expect(updated.status).toBe(200);
      for (const created of [local, foreign]) {
        expect(
          (
            await request(app)
              .get('/authUser/' + email)
              .auth(created.body.accessToken, { type: 'bearer' })
          ).status
        ).toBe(401);
        envelope(
          await request(app)
            .post(base + '/sessions/refresh')
            .set('Origin', origin)
            .set('Cookie', cookie(created)),
          401,
          'UNAUTHORIZED'
        );
      }
      envelope(await session(), 401, 'UNAUTHORIZED');
      const fresh = await request(app)
        .post(base + '/sessions')
        .set('Origin', origin)
        .send({ email, password: 'Changed123!', organizationId, role: 'student' });
      expect(fresh.status).toBe(201);
      expect(fresh.body.context).toEqual({ organizationId, role: 'student' });
    });
  });
  it('D-031 preserves the public onboarding exception', async () => {
    const response = await request(app).post('/registerTenant').send({});
    expect(response.status).toBe(400);
    expect(response.body.error).toBeUndefined();
  });
});
