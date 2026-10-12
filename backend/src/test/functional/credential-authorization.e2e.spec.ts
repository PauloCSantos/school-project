import request from 'supertest';
import { PeopleService } from '@/modules/user-management/application/services/people.service';
import { PeopleRoute } from '@/modules/user-management/interface/route/people.route';
import { ExpressAdapter } from '@/modules/@shared/infraestructure/http/express.adapter';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import initializeAuthUser from '@/main/setups/authentication-authorization-management/auth-user.setup';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import MemoryAuthUserRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/user.repository';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';
import { TenantService } from '@/modules/authentication-authorization-management/domain/service/tenant.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import AuthUser from '@/modules/authentication-authorization-management/domain/entity/user.entity';
import Tenant from '@/modules/authentication-authorization-management/domain/entity/tenant.entity';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import { RoleUsers } from '@/modules/@shared/type/sharedTypes';

const password = 'Password123!';
const email = (name: string) => name + '@credential.example';
describe('REGRESSION — FEAT-002 FR-018 legacy credential authorization HTTP', () => {
  let app: any, users: MemoryAuthUserRepository, tenants: MemoryTenantRepository;
  let tenantId: string;
  beforeEach(async () => {
    const database = new MemoryDatabase();
    const adapter = new ExpressAdapter(database),
      service = new AuthUserService();
    users = new MemoryAuthUserRepository(service, [], database);
    tenants = new MemoryTenantRepository([], database);
    const tokens = new TokenService('credential-test-secret');
    new PeopleRoute(
      adapter,
      new PeopleService(database, users, tenants, service, tokens)
    ).routes();
    initializeAuthUser(
      adapter,
      tokens,
      tenants,
      new TenantService(tenants),
      service,
      new PoliciesService(),
      users,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      false
    );
    app = adapter.getNativeServer();
    const local = new Tenant({ id: new Id().value, cnpj: '12345678000111' });
    const foreign = new Tenant({ id: new Id().value, cnpj: '12345678000122' });
    tenantId = local.id;
    for (const [name, role, tenant] of [
      ['master', 'master', local],
      ['admin', 'administrator', local],
      ['student', 'student', local],
      ['other', 'student', local],
      ['foreign', 'student', foreign],
      ['multi', 'student', local],
      ['multi', 'master', local],
      ['shared', 'student', local],
      ['shared', 'master', foreign],
    ] as [string, RoleUsers, Tenant][]) {
      if (!(await users.find(email(name)))) {
        const user = new AuthUser({ email: email(name), password }, service);
        await user.hashPassword();
        await users.create(user);
      }
      tenant.addTenantUserRole(email(name), role);
    }
    await tenants.create(local);
    await tenants.create(foreign);
  });
  async function token(name: string, role: string) {
    const response = await request(app)
      .post('/api/v1/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({ email: email(name), password, organizationId: tenantId, role });
    expect(response.status).toBe(201);
    return response.body.accessToken;
  }
  function operate(
    action: string,
    target: string,
    access: string,
    updates: any = { password: 'Changed123!' }
  ) {
    const operation =
      action === 'patch'
        ? request(app)
            .patch('/authUser')
            .send({ email: target, authUserDataToUpdate: updates })
        : action === 'get'
          ? request(app).get('/authUser/' + target)
          : request(app).delete('/authUser/' + target);
    return operation.set('Authorization', 'Bearer ' + access);
  }
  it.each(['get', 'patch', 'delete'])(
    'AC-FR-018-01/04/05: %s hides foreign and missing credentials, even from master',
    async action => {
      const access = await token('master', 'master');
      const before = await users.find(email('foreign'));
      const response = await operate(action, email('foreign'), access);
      const absent = await operate(action, email('missing'), access);
      expect(response.status).toBe(404);
      expect(response.body.error?.code ?? response.body.code).toBe(
        absent.body.error?.code ?? absent.body.code
      );
      expect(response.body.error?.message ?? response.body.message).toBe(
        absent.body.error?.message ?? absent.body.message
      );
      expect(await users.find(email('foreign'))).toEqual(before);
    }
  );
  it.each(['get', 'patch', 'delete'])(
    'AC-FR-018-02/04: administrator %s cannot target a master or conceal its role',
    async action => {
      const access = await token('admin', 'administrator');
      for (const name of ['master', 'multi']) {
        const before = await users.find(email(name));
        const response = await operate(action, email(name), access);
        expect(response.status).toBe(403);
        expect(await users.find(email(name))).toEqual(before);
      }
    }
  );
  it('AC-FR-018-02/04: self-service cannot promote a student or administrator to master', async () => {
    for (const [name, role, desired] of [
      ['student', 'student', 'administrator'],
      ['admin', 'administrator', 'master'],
    ] as [string, RoleUsers, RoleUsers][]) {
      const access = await token(name, role);
      const before = await tenants.find(tenantId);
      const response = await operate('patch', email(name), access, { role: desired });
      expect(response.status).toBe(403);
      expect(await tenants.find(tenantId)).toEqual(before);
    }
  });
  it('AC-FR-018-04: forged organization and role do not grant authority over a master', async () => {
    const access = await token('admin', 'administrator');
    const before = await users.find(email('master'));
    const response = await request(app)
      .patch('/authUser')
      .set('Authorization', 'Bearer ' + access)
      .send({
        email: email('master'),
        masterId: new Id().value,
        role: 'student',
        authUserDataToUpdate: { password: 'Changed123!', role: 'student' },
      });
    expect(response.status).toBe(400);
    expect(await users.find(email('master'))).toEqual(before);
  });
  it('AC-FR-018-02: self password maintenance and normalized lookup remain available', async () => {
    const access = await token('student', 'student');
    expect((await operate('get', email('student').toUpperCase(), access)).status).toBe(
      200
    );
    expect((await operate('patch', email('student'), access)).status).toBe(200);
    expect(
      (await tenants.find(tenantId))?.tenantUserRolesMap
        .get(email('student'))
        ?.map(r => r.role)
    ).toEqual(['student']);
  });
  it('AC-FR-018-02: student may read self but cannot read or change another participant', async () => {
    const access = await token('student', 'student');
    expect((await operate('get', email('student'), access)).body).toEqual({
      email: email('student'),
    });
    for (const action of ['get', 'patch', 'delete'])
      expect((await operate(action, email('other'), access)).status).toBe(403);
  });
  it('AC-FR-018-01/02: authorized local credential operations remain available', async () => {
    const access = await token('admin', 'administrator');
    expect((await operate('get', email('other'), access)).status).toBe(200);
    expect((await operate('patch', email('other'), access)).status).toBe(403); // D-027: password belongs to its holder.
    expect(
      (await operate('patch', email('other'), access, { email: email('renamed') })).status
    ).toBe(200);
    expect((await operate('delete', email('renamed'), access)).status).toBe(200);
    expect((await users.find(email('renamed')))?.isActive).toBe(true);
    expect(
      (await tenants.find(tenantId))?.tenantUserRolesMap.get(email('renamed'))?.[0]
        .isActive
    ).toBe(false);
  });
});
