import { ContextualSessionService } from '@/modules/authentication-authorization-management/application/services/contextual-session.service';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { ExpressAdapter } from '@/modules/@shared/infraestructure/http/express.adapter';
import initializeAuthUser from '@/main/setups/authentication-authorization-management/auth-user.setup';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import MemoryAuthUserRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/user.repository';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';
import { TenantService } from '@/modules/authentication-authorization-management/domain/service/tenant.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import AuthUserMiddleware from '@/modules/@shared/application/middleware/authUser.middleware';
const email = 'master@session.example',
  password = 'Password123!',
  origin = 'http://localhost:4200',
  path = '/api/v1/auth';
describe('FEAT-002 contextual sessions HTTP', () => {
  let app: any, tenantId: string, tenants: MemoryTenantRepository, tokens: TokenService;
  const cookie = (r: any) => r.headers['set-cookie'][0].split(';')[0];
  const create = () =>
    request(app)
      .post(path + '/sessions')
      .set('Origin', origin)
      .send({ email, password, organizationId: tenantId, role: 'master' });
  const refresh = (c: string) =>
    request(app)
      .post(path + '/sessions/refresh')
      .set('Origin', origin)
      .set('Cookie', c);
  const access = (t: string) =>
    request(app)
      .get('/protected')
      .set('Authorization', 'Bearer ' + t);
  beforeEach(async () => {
    const adapter = new ExpressAdapter(),
      service = new AuthUserService();
    tokens = new TokenService('session-test-secret');
    tenants = new MemoryTenantRepository();
    initializeAuthUser(
      adapter,
      tokens,
      tenants,
      new TenantService(tenants),
      service,
      new PoliciesService(),
      new MemoryAuthUserRepository(service),
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      false
    );
    adapter.get('/protected', async req => ({ statusCode: 200, body: req.tokenData }), [
      new AuthUserMiddleware(tokens),
    ]);
    app = adapter.getNativeServer();
    const r = await request(app)
      .post('/registerTenant')
      .send({ email, password, role: 'master', cnpj: '12345678000111' });
    expect(r.status).toBe(201);
    tenantId = r.body.masterId;
  });
  describe('PRD', () => {
    it('AC-FR-017-04/06/07 and AC-FR-020-06: canonical discovery, initial master and protected cookie', async () => {
      const d = await request(app)
        .post(path + '/context-options')
        .send({ email, password });
      expect(d.status).toBe(200);
      expect(d.body).toEqual({ data: [{ organizationId: tenantId, roles: ['master'] }] });
      const r = await create();
      expect(r.status).toBe(201);
      expect(r.body.context).toEqual({ organizationId: tenantId, role: 'master' });
      expect(r.body.expiresIn).toBe(900);
      expect(Object.keys(r.body).sort()).toEqual(['accessToken', 'context', 'expiresIn']);
      const c = jwt.decode(r.body.accessToken) as jwt.JwtPayload;
      expect(c.exp! - c.iat!).toBe(900);
      for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax'])
        expect(r.headers['set-cookie'][0]).toContain(flag);
      expect((await access(r.body.accessToken)).status).toBe(200);
    });
    it('AC-FR-020-03: logout revokes access and refresh and clears cookie', async () => {
      const r = await create();
      const out = await request(app)
        .delete(path + '/sessions/current')
        .set('Origin', origin)
        .set('Authorization', 'Bearer ' + r.body.accessToken);
      expect(out.status).toBe(204);
      expect(out.headers['set-cookie'][0]).toContain('Max-Age=0');
      expect((await access(r.body.accessToken)).status).toBe(401);
      expect((await refresh(cookie(r))).status).toBe(401);
    });
    it('AC-FR-020-04: rotate refresh; reuse revokes family', async () => {
      const r = await create(),
        next = await refresh(cookie(r));
      expect(next.status).toBe(200);
      expect(cookie(next)).not.toBe(cookie(r));
      expect((await refresh(cookie(r))).status).toBe(401);
      expect((await access(next.body.accessToken)).status).toBe(401);
    });
  });
  describe('EDGE CASES', () => {
    it('AC-FR-017-02/09: bad credentials, invalid input and unavailable context', async () => {
      expect(
        (
          await request(app)
            .post(path + '/context-options')
            .send({ email, password: 'Wrong123!' })
        ).status
      ).toBe(401);
      expect(
        (
          await request(app)
            .post(path + '/context-options')
            .send({ email, password, role: 'master' })
        ).status
      ).toBe(400);
      expect(
        (
          await request(app)
            .post(path + '/context-options')
            .send({ email, password: 'short' })
        ).status
      ).toBe(400);
      expect(
        (
          await request(app)
            .post(path + '/sessions')
            .set('Origin', origin)
            .send({
              email,
              password,
              organizationId: '00000000-0000-4000-8000-000000000001',
              role: 'master',
            })
        ).status
      ).toBe(403);
    });
    it('AC-FR-020-04: concurrent refresh has one winner', async () => {
      const r = await create();
      const results = await Promise.all([refresh(cookie(r)), refresh(cookie(r))]);
      expect(results.map(x => x.status).sort()).toEqual([200, 401]);
    });
    it('cookie operations reject missing and foreign origins', async () => {
      const r = await create();
      for (const o of ['', 'https://foreign.example']) {
        const q = request(app)
          .post(path + '/sessions/refresh')
          .set('Cookie', cookie(r));
        if (o) q.set('Origin', o);
        expect((await q).status).toBe(403);
      }
    });
  });
  describe('REGRESSION', () => {
    it('AC-FR-020-05: inactivation stops existing access', async () => {
      const r = await create(),
        t = (await tenants.find(tenantId))!;
      t.tenantUserRolesMap.get(email)![0].deactivate();
      await tenants.update(tenantId, t);
      expect((await access(r.body.accessToken)).status).toBe(401);
    });
    it('AC-FR-020-08: a restarted store rejects previously valid access and legacy JWT', async () => {
      const r = await create();
      const restarted = new ContextualSessionService(
        new MemoryAuthUserRepository(new AuthUserService()),
        tenants,
        'session-test-secret'
      );
      restarted.bind(tokens);
      expect((await access(r.body.accessToken)).status).toBe(401);
      const legacy = jwt.sign(
        { email, masterId: tenantId, role: 'master' },
        'session-test-secret',
        { expiresIn: 1800 }
      );
      expect((await access(legacy)).status).toBe(401);
    });
    it('AC-FR-018-04: signed claims cannot substitute the stored contextual authority', async () => {
      const r = await create(),
        claims = jwt.decode(r.body.accessToken) as jwt.JwtPayload;
      const forged = jwt.sign(
        { ...claims, masterId: '00000000-0000-4000-8000-000000000001' },
        'session-test-secret'
      );
      expect((await access(forged)).status).toBe(401);
    });
    it('AC-FR-020-05: reactivation requires a new session instead of restoring old access', async () => {
      const r = await create(),
        t = (await tenants.find(tenantId))!;
      t.tenantUserRolesMap.get(email)![0].deactivate();
      await tenants.update(tenantId, t);
      t.tenantUserRolesMap.get(email)![0].reactivate();
      await tenants.update(tenantId, t);
      expect((await access(r.body.accessToken)).status).toBe(401);
      expect((await refresh(cookie(r))).status).toBe(401);
    });
    it('AC-FR-017-02: no eligible role means no organization option', async () => {
      const t = (await tenants.find(tenantId))!;
      t.tenantUserRolesMap.get(email)![0].deactivate();
      await tenants.update(tenantId, t);
      const r = await request(app)
        .post(path + '/context-options')
        .send({ email, password });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ data: [] });
    });
  });
});
