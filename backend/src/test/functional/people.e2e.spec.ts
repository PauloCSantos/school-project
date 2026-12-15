import { provisionLegacyRole } from '../support/onboarding';
import { PeopleCredentialCoordinator } from '@/application/coordination/people-credential.coordinator';
import { IdentityCredentials } from '@/modules/authentication-authorization-management/application/services/identity-credentials.facade';
import { MemoryPeopleStore } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-store.repository';
import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import {
  CryptoSessionSecrets,
  JwtSessionTokens,
  RepositorySessionCredentials,
  SystemSessionClock,
} from '@/modules/authentication-authorization-management/infrastructure/services/session-crypto.service';
import { MemorySessionRepository } from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/session.repository';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { ExpressAdapter } from '@/modules/@shared/infraestructure/http/express.adapter';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { PeopleService } from '@/modules/user-management/application/services/people.service';
import { PeopleRoute } from '@/modules/user-management/interface/route/people.route';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import MemoryAuthUserRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/user.repository';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';
import initializeAuthUser from '@/main/setups/authentication-authorization-management/auth-user.setup';
import { TenantService } from '@/modules/authentication-authorization-management/domain/service/tenant.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { Application } from 'express';

const password = 'Password123!',
  origin = 'http://localhost:4200';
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
const specific = {
  administrator: { graduation: 'Administração', salary: { amount: 5000 } },
  teacher: {
    graduation: 'Matemática',
    academicTitle: 'Mestrado',
    salary: { amount: 5000 },
  },
  student: { paymentYear: 1200 },
  worker: { salary: { amount: 3000 } },
};
describe('FEAT-003 HTTP', () => {
  let app: Application,
    organization: string,
    access: string,
    credentials: MemoryAuthUserRepository,
    service: PeopleCredentialCoordinator,
    database: MemoryDatabase,
    tenants: MemoryTenantRepository;
  beforeEach(async () => {
    database = new MemoryDatabase();
    const adapter = new ExpressAdapter(database),
      passwords = new AuthUserService(),
      tokens = new TokenService('people-test-secret');
    tenants = new MemoryTenantRepository([], database);
    credentials = new MemoryAuthUserRepository(passwords, undefined, database);
    const unitOfWork = new MemoryUnitOfWork(database);
    service = new PeopleCredentialCoordinator(
      new PeopleService(new MemoryPeopleStore(database), tenants, unitOfWork),
      new IdentityCredentials(credentials, passwords),
      tokens,
      unitOfWork
    );
    new PeopleRoute(adapter, service).routes();
    initializeAuthUser(
      adapter,
      tokens,
      tenants,
      new TenantService(tenants),
      passwords,
      new PoliciesService(),
      credentials,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      false,
      new PeopleReferencesService(
        new MemoryPeopleReferencesRepository(database),
        new MemoryUnitOfWork(database)
      ),
      (() => {
        const clock = new SystemSessionClock();
        const secrets = new CryptoSessionSecrets();
        return {
          clock,
          secrets,
          tokens: new JwtSessionTokens('people-test-secret', clock),
          credentials: new RepositorySessionCredentials(credentials, secrets),
          repository: new MemorySessionRepository(),
        };
      })(),
      [origin]
    );
    app = adapter.getNativeServer();
    const registered = await request(app).post('/registerTenant').send({
      email: 'master@example.test',
      password,
      role: 'master',
      cnpj: '12345678000111',
    });
    expect(registered.status).toBe(201);
    organization = registered.body.masterId;
    access = (await login('master@example.test', 'master')).body.accessToken;
  });
  const login = (email: string, role: string, org?: string) =>
    request(app)
      .post('/api/v1/auth/sessions')
      .set('Origin', origin)
      .send({ email, password, organizationId: org ?? organization, role });
  const canonicalRegistration = (body: object, key = randomUUID(), token?: string) =>
    request(app)
      .post('/api/v1/people/registrations')
      .set('Authorization', 'Bearer ' + (token ?? access))
      .set('Idempotency-Key', key)
      .send(body);
  const legacyRegistration = (body: object, key = randomUUID(), token = access) =>
    provisionLegacyRole(request(app), token, body, key);
  const register = (body: object, key = randomUUID(), token = access) => {
    const input = body as { role: string; credential: { initialPassword?: string } };
    return input.credential.initialPassword !== undefined && input.role !== 'master'
      ? legacyRegistration(body, key, token)
      : canonicalRegistration(body, key, token);
  };
  const get = (path: string, token?: string) =>
    request(app)
      .get('/api/v1/' + path)
      .set('Authorization', 'Bearer ' + (token ?? access));
  const patch = (path: string, body: object, version = 1, token?: string) =>
    request(app)
      .patch('/api/v1/' + path)
      .set('Authorization', 'Bearer ' + (token ?? access))
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"' + version + '"')
      .send(body);
  const complete = (
    role: keyof typeof specific,
    email = role + '@example.test',
    initial = true
  ) => ({
    mode: 'complete',
    role,
    credential: { email, ...(initial ? { initialPassword: password } : {}) },
    person,
    profile: specific[role],
  });
  describe('PRD', () => {
    it.each(Object.keys(specific) as Array<keyof typeof specific>)(
      'AC-FR-004-05/07: complete %s creates safe identity, profile and active membership',
      async role => {
        const r = await register(complete(role));
        expect(r.status).toBe(201);
        expect(r.body.data.state).toBe('active');
        expect(JSON.stringify(r.body)).not.toMatch(/password|hash/i);
        const p = await get('people/' + r.body.data.personId);
        expect(p.body.data.birthday).toBe(person.birthday);
        expect(p.headers.etag).toBe('"1"');
        expect(p.body.meta).toEqual({ version: 1 });
        const profile = await get('profiles/' + role + '/' + r.body.data.profileId);
        expect(profile.body.data.role).toBe(role);
        expect(profile.body.meta.version).toBe(1);
        expect((await login(role + '@example.test', role)).status).toBe(201);
      }
    );
    it('AC-FR-004-06/AC-FR-014-01/02: partial stores a shared person and defers the role profile', async () => {
      const partial = await register({
        mode: 'partial',
        role: 'teacher',
        credential: { email: 'teacher@example.test', initialPassword: password },
        person,
      });
      expect(partial.status).toBe(201);
      expect(partial.body.data).toMatchObject({ state: 'pending', profileId: null });
      expect((await get('people/' + partial.body.data.personId)).body.data).toMatchObject(
        { birthday: person.birthday }
      );
      expect((await get('profiles/teacher')).body.data).toEqual([]);
      expect((await login('teacher@example.test', 'teacher')).status).toBe(403);
      const invalid = await register({
        ...complete('teacher', 'teacher@example.test', false),
        profile: { salary: { amount: 5 } },
      });
      expect(invalid.status).toBe(400);
      expect(
        (await get('memberships/' + partial.body.data.membershipId)).body.data.state
      ).toBe('pending');
      const full = await register(complete('teacher', 'teacher@example.test', false));
      expect(full.status).toBe(200);
      expect(full.body.data.personId).toBe(partial.body.data.personId);
      expect(full.body.data.membershipId).toBe(partial.body.data.membershipId);
      expect(full.body.data.state).toBe('active');
      expect((await login('teacher@example.test', 'teacher')).status).toBe(201);
    });
    it('AC-FR-005-01/05/AC-FR-004-08: multiple roles share person and credential, but specific changes stay local', async () => {
      const first = await register(complete('teacher', 'shared@example.test'));
      const hash = (await credentials.find('shared@example.test'))!.password;
      const second = await register(complete('student', 'shared@example.test', false));
      expect(second.body).toHaveProperty('data');
      expect(second.body.data.personId).toBe(first.body.data.personId);
      expect((await credentials.find('shared@example.test'))!.password).toBe(hash);
      const id = first.body.data.personId;
      expect(
        (await patch('people/' + id, { address: { ...person.address, number: 42 } }))
          .status
      ).toBe(200);
      expect(
        (await get('people/' + second.body.data.personId)).body.data.address.number
      ).toBe(42);
      expect(
        (
          await patch('profiles/teacher/' + first.body.data.profileId, {
            salary: { amount: 6000 },
          })
        ).status
      ).toBe(200);
      expect(
        (await get('profiles/student/' + second.body.data.profileId)).body.data
          .paymentYear
      ).toBe(1200);
    });
    it('AC-FR-005-03/AC-FR-014-03: inactivation preserves IDs/history and revokes access/refresh only in the affected context', async () => {
      const r = await register(complete('student'));
      const session = await login('student@example.test', 'student');
      const token = session.body.accessToken;
      const result = await patch('memberships/' + r.body.data.membershipId, {
        state: 'inactive',
        reason: 'Saída da instituição',
      });
      expect(result.status).toBe(200);
      expect(result.body.data.endedAt).toBeTruthy();
      expect(result.body.data.id).toBe(r.body.data.membershipId);
      expect((await get('people/' + r.body.data.personId, token)).status).toBe(401);
      expect((await get('profiles/student/' + r.body.data.profileId)).status).toBe(200);
      expect(
        (
          await request(app)
            .post('/api/v1/auth/sessions/refresh')
            .set('Origin', origin)
            .set('Cookie', session.headers['set-cookie'][0].split(';')[0])
        ).status
      ).toBe(401);
      expect((await get('people')).status).toBe(200);
    });
    it('AC-FR-004-01/02/04/BR-001: own person/profile are readable, but cadastral edits require management', async () => {
      const own = await register(complete('teacher'));
      const peer = await register(complete('teacher', 'peer@example.test'));
      const token = (await login('teacher@example.test', 'teacher')).body.accessToken;
      expect((await get('people/' + own.body.data.personId, token)).status).toBe(200);
      expect(
        (
          await patch(
            'people/' + own.body.data.personId,
            { birthday: '1991-02-02' },
            1,
            token
          )
        ).status
      ).toBe(403);
      expect((await get('people/' + peer.body.data.personId, token)).status).toBe(404);
      expect(
        (await get('profiles/teacher/' + peer.body.data.profileId, token)).status
      ).toBe(404);
      expect((await get('memberships', token)).body.data).toHaveLength(1);
      expect((await register(complete('worker'), randomUUID(), token)).status).toBe(403);
      const other = await request(app).post('/registerTenant').send({
        email: 'other@example.test',
        password,
        role: 'master',
        cnpj: '22345678000111',
      });
      const outside = (await login('other@example.test', 'master', other.body.masterId))
        .body.accessToken;
      expect((await get('people/' + own.body.data.personId, outside)).status).toBe(404);
      expect(
        (
          await patch(
            'memberships/' + own.body.data.membershipId,
            { state: 'inactive', reason: 'x' },
            1,
            outside
          )
        ).status
      ).toBe(404);
    });
  });
  describe('EDGE CASES', () => {
    it('AC-FR-005-02/BR-011: same key concurrent replay converges; changed payload conflicts without exposing password', async () => {
      const key = randomUUID(),
        body = complete('worker');
      const results = await Promise.all([register(body, key), register(body, key)]);
      expect(results.map(r => r.status).sort()).toEqual([201, 201]);
      expect(results[0].body).toEqual(results[1].body);
      const result = await register(
        { ...body, profile: { salary: { amount: 3100 } } },
        key
      );
      expect(result.status).toBe(409);
      expect(result.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(
        (await get('memberships')).body.data.filter(
          (m: { role: string }) => m.role === 'worker'
        )
      ).toHaveLength(1);
    });
    it('AC-FR-005-06: injected persistence failure publishes none of the candidate; partial stays pending', async () => {
      const p = await register({
        mode: 'partial',
        role: 'student',
        credential: { email: 'student@example.test', initialPassword: password },
        person,
      });
      const create = jest
        .spyOn(credentials, 'create')
        .mockRejectedValueOnce(new Error('failure containing secret'));
      const failed = await register(complete('worker'));
      expect(failed.status).toBe(500);
      expect(JSON.stringify(failed.body)).not.toContain('secret');
      expect(await credentials.find('worker@example.test')).toBeNull();
      expect((await get('profiles/worker')).body.data).toEqual([]);
      create.mockRestore();
      expect((await get('memberships/' + p.body.data.membershipId)).body.data.state).toBe(
        'pending'
      );
      expect((await register(complete('worker'))).status).toBe(201);
    });
    it('AC-FR-004-03/05: domain-invalid complete input cannot publish unusable legacy entities', async () => {
      const input = complete('teacher');
      const failed = await register({
        ...input,
        person: { ...person, name: { firstName: 'J0hn', lastName: 'Martins' } },
      });
      expect(failed.status).toBe(400);
      expect(await credentials.find('teacher@example.test')).toBeNull();
      expect((await get('profiles/teacher')).body.data).toEqual([]);
    });
    it('AC-FR-004-03/08: rejects extra/forbidden fields, empty PATCH, wrong role fields, null, bad civil dates and stale versions', async () => {
      const r = await register(complete('student'));
      for (const data of [
        { role: 'teacher' },
        { password: 'secret' },
        {},
        { address: null },
        { birthday: '2026-02-30' },
      ])
        expect((await patch('people/' + r.body.data.personId, data)).status).toBe(400);
      expect(
        (
          await patch('profiles/student/' + r.body.data.profileId, {
            salary: { amount: 5 },
          })
        ).status
      ).toBe(400);
      expect(
        (await patch('profiles/student/' + r.body.data.profileId, { paymentYear: -1 }))
          .status
      ).toBe(400);
      expect(
        (await patch('profiles/student/' + r.body.data.profileId, { paymentYear: 1400 }))
          .status
      ).toBe(200);
      expect(
        (await patch('profiles/student/' + r.body.data.profileId, { paymentYear: 1600 }))
          .status
      ).toBe(409);
      expect(
        (
          await patch('memberships/' + r.body.data.membershipId, {
            state: 'active',
            reason: 'x',
          })
        ).status
      ).toBe(400);
    });
    it('AC-FR-004-01/06/AC-FR-005-04: partial extra fields and master are rejected; admin cannot target master', async () => {
      expect(
        (
          await register({
            mode: 'partial',
            role: 'teacher',
            credential: { email: 'x@example.test', initialPassword: password },
            profile: specific.teacher,
          })
        ).status
      ).toBe(400);
      expect(
        (
          await register({
            mode: 'partial',
            role: 'master',
            credential: { email: 'x@example.test', initialPassword: password },
          })
        ).status
      ).toBe(400);
      const admin = await register(complete('administrator'));
      const token = (await login('administrator@example.test', 'administrator')).body
        .accessToken;
      const master = (await get('memberships')).body.data.find(
        (m: { role: string }) => m.role === 'master'
      );
      expect(
        (
          await patch(
            'memberships/' + master.id,
            { state: 'inactive', reason: 'x' },
            1,
            token
          )
        ).status
      ).toBe(403);
      expect(
        (
          await register(
            complete('student', 'master@example.test', false),
            randomUUID(),
            token
          )
        ).status
      ).toBe(403);
      expect((await get('memberships/' + admin.body.data.membershipId)).status).toBe(200);
    });
    it('BR-001/AC-FR-004-02: pagination is applied after authorization and cursor is context bound', async () => {
      await register(complete('worker'));
      await register(complete('worker', 'otherworker@example.test'));
      const first = await get('people?page[size]=1');
      expect(first.body.data).toHaveLength(1);
      expect(first.body.page.next).toBeTruthy();
      const second = await get('people?page[size]=1&page[after]=' + first.body.page.next);
      expect(second.body.data).toHaveLength(1);
      expect(second.body.data[0].id).not.toBe(first.body.data[0].id);
      expect((await get('people?page[size]=101')).status).toBe(400);
      expect((await request(app).get('/api/v1/people')).status).toBe(401);
    });
  });
  describe('REGRESSION', () => {
    const legacyPatch = (email: string, updates: object, token = access) =>
      request(app)
        .patch('/authUser')
        .set('Authorization', 'Bearer ' + token)
        .send({ email, authUserDataToUpdate: updates });
    const otherOrganization = async (email = 'foreign-master@example.test') => {
      const result = await request(app).post('/registerTenant').send({
        email,
        password,
        role: 'master',
        cnpj: '12345678000122',
      });
      expect(result.status).toBe(201);
      const org = result.body.masterId;
      const session = await login(email, 'master', org);
      expect(session.status).toBe(201);
      return { org, token: session.body.accessToken };
    };
    it('AC-001: membership searches and cadastral reads stay within the active school', async () => {
      const foreign = await otherOrganization();
      await register(complete('administrator'));
      const admin = (await login('administrator@example.test', 'administrator')).body
        .accessToken;
      const filter = 'memberships?state=active&page[size]=5';
      const before = await get(filter, admin);
      expect(before.status).toBe(200);
      const external = await register(complete('teacher'), randomUUID(), foreign.token);
      expect(external.status).toBe(201);
      const after = await get(filter, admin);
      expect(after.status).toBe(200);
      expect(after.body).toEqual(before.body);
      expect(after.body.data.map((member: { id: string }) => member.id)).not.toContain(
        external.body.data.membershipId
      );
      const compareNotFound = async (externalPath: string, missingPath: string) => {
        const responses = await Promise.all([
          get(externalPath, admin),
          get(missingPath, admin),
        ]);
        for (const response of responses) {
          expect(response.status).toBe(404);
          expect(response.headers['cache-control']).toBe('no-store');
          expect(Object.keys(response.body)).toEqual(['error']);
          expect(response.body.error).toEqual({
            code: 'NOT_FOUND',
            message: 'Recurso não encontrado.',
            requestId: response.headers['x-request-id'],
          });
        }
      };
      await compareNotFound(
        'memberships/' + external.body.data.membershipId + '/registration-data',
        'memberships/' + randomUUID() + '/registration-data'
      );
      await compareNotFound(
        'profiles/teacher/' + external.body.data.profileId,
        'profiles/teacher/' + randomUUID()
      );
    });
    it('AC-002: legacy no-local protected master cannot be attached by an administrator', async () => {
      const protectedEmail = 'foreign-master@example.test';
      const foreign = await otherOrganization(protectedEmail);
      await register(complete('administrator'));
      const admin = (await login('administrator@example.test', 'administrator')).body
        .accessToken;
      const before = await get('memberships', admin);
      for (const email of [protectedEmail, 'absent@example.test']) {
        const unavailable = await legacyRegistration(
          complete('student', email, false),
          randomUUID(),
          admin
        );
        expect(unavailable.status).toBe(409);
        expect(unavailable.body).toEqual({
          error: {
            code: 'LOCAL_MEMBERSHIP_UNAVAILABLE',
            message:
              'Nenhum vínculo local autorizado está disponível para este cadastro.',
            requestId: unavailable.headers['x-request-id'],
          },
        });
      }
      expect((await get('memberships', admin)).body).toEqual(before.body);
      expect((await get('people', foreign.token)).body.data).toEqual([]);
    });
    it('AC-002: local and foreign master bases stay protected while the ordinary profile can be edited', async () => {
      const foreignEmail = 'foreign-master@example.test';
      const foreign = await otherOrganization(foreignEmail);
      await register(complete('administrator'));
      const admin = (await login('administrator@example.test', 'administrator')).body
        .accessToken;
      for (const [email, masterToken] of [
        ['master@example.test', access],
        [foreignEmail, foreign.token],
      ]) {
        const master = await request(app)
          .post('/user-master')
          .set('Authorization', 'Bearer ' + masterToken)
          .send({ creationMode: 'full', email, ...person });
        expect(master.status).toBe(201);
        const local = await legacyRegistration(complete('teacher', email, false));
        expect(local.status).toBe(201);
        const { personId, profileId, membershipId } = local.body.data;
        const sharedPath = 'people/' + personId;
        const masterPath = 'profiles/master/' + master.body.id;
        const commonPath = 'profiles/teacher/' + profileId;
        const shared = await get(sharedPath, access);
        const masterProfile = await get(masterPath, masterToken);
        expect(shared.status).toBe(200);
        expect(masterProfile.status).toBe(200);
        const snapshotPath = 'memberships/' + membershipId + '/registration-data';
        const blocked = [
          await get(snapshotPath, admin),
          await get(sharedPath, admin),
          await legacyPatch(email, { email: 'unavailable@example.test' }, admin),
          await legacyRegistration(complete('worker', email, false), randomUUID(), admin),
          await patch(
            sharedPath,
            { email: 'unavailable@example.test' },
            shared.body.meta.version,
            admin
          ),
        ];
        for (const response of blocked) {
          expect(response.status).toBe(403);
          expect(Object.keys(response.body)).toEqual(['error']);
          expect(response.body.error).toEqual({
            code: 'FORBIDDEN',
            message: 'Cadastro master protegido.',
            requestId: response.headers['x-request-id'],
          });
        }
        const listing = await get('people', admin);
        expect(listing.status).toBe(200);
        expect(listing.body.data.map((item: { id: string }) => item.id)).not.toContain(
          personId
        );
        const common = await get(commonPath, admin);
        expect(common.status).toBe(200);
        const updated = await patch(
          commonPath,
          { salary: { amount: 6000 } },
          common.body.meta.version,
          admin
        );
        expect(updated.status).toBe(200);
        expect(updated.body.data.salary.amount).toBe(6000);
        expect((await get(sharedPath, access)).body).toEqual(shared.body);
        expect((await get(masterPath, masterToken)).body).toEqual(masterProfile.body);
      }
    });
    it('D-027/AC-FR-005-03/AC-FR-014-03: legacy DELETE by administrator A preserves shared credential, teacher A and master B sessions', async () => {
      const foreign = await otherOrganization('shared@example.test');
      const student = await legacyRegistration(
        complete('student', 'shared@example.test', false)
      );
      await register(complete('teacher', 'shared@example.test', false));
      await register(complete('administrator'));
      const admin = (await login('administrator@example.test', 'administrator')).body
        .accessToken;
      const studentSession = (await login('shared@example.test', 'student')).body
        .accessToken;
      const teacherSession = (await login('shared@example.test', 'teacher')).body
        .accessToken;
      const before = await credentials.find('shared@example.test');
      const ambiguous = await request(app)
        .delete('/authUser/shared@example.test')
        .set('Authorization', 'Bearer ' + admin);
      expect(ambiguous.status).toBe(400);
      expect((await get('people', studentSession)).status).toBe(200);
      const result = await request(app)
        .delete('/authUser/shared@example.test?role=student')
        .set('Authorization', 'Bearer ' + admin);
      expect(result.status).toBe(200);
      expect(await credentials.find('shared@example.test')).toEqual(before);
      expect((await get('people', studentSession)).status).toBe(401);
      expect((await get('people', teacherSession)).status).toBe(200);
      expect((await get('people', foreign.token)).status).toBe(200);
      expect((await login('shared@example.test', 'master', foreign.org)).status).toBe(
        201
      );
      expect(
        (await get('memberships/' + student.body.data.membershipId)).body.data.state
      ).toBe('inactive');
    });
    it('D-027/AC-FR-005-03/AC-FR-014-03: legacy DELETE without role targets the single student A and preserves master B refresh', async () => {
      const foreign = await otherOrganization('shared@example.test');
      const student = await legacyRegistration(
        complete('student', 'shared@example.test', false)
      );
      await register(complete('administrator'));
      const admin = (await login('administrator@example.test', 'administrator')).body
        .accessToken;
      const a = await login('shared@example.test', 'student');
      const b = await login('shared@example.test', 'master', foreign.org);
      expect(
        (
          await request(app)
            .delete('/authUser/shared@example.test')
            .set('Authorization', 'Bearer ' + admin)
        ).status
      ).toBe(200);
      for (const [session, status] of [
        [a, 401],
        [b, 200],
      ] as const) {
        expect(
          (
            await request(app)
              .post('/api/v1/auth/sessions/refresh')
              .set('Origin', origin)
              .set('Cookie', session.headers['set-cookie'][0].split(';')[0])
          ).status
        ).toBe(status);
      }
      expect((await credentials.find('shared@example.test'))!.isActive).toBe(true);
      expect(
        (await get('memberships/' + student.body.data.membershipId)).body.data.state
      ).toBe('inactive');
    });
    it('D-027/AC-FR-005-03/AC-FR-014-03: legacy DELETE refuses local master and foreign target without mutation', async () => {
      const foreign = await otherOrganization();
      await register(complete('administrator'));
      const admin = (await login('administrator@example.test', 'administrator')).body
        .accessToken;
      for (const [email, status] of [
        ['master@example.test', 403],
        ['foreign-master@example.test', 404],
      ] as const) {
        const before = await credentials.find(email);
        expect(
          (
            await request(app)
              .delete('/authUser/' + email)
              .set('Authorization', 'Bearer ' + admin)
          ).status
        ).toBe(status);
        expect(await credentials.find(email)).toEqual(before);
      }
      expect((await get('people', foreign.token)).status).toBe(200);
      expect((await get('people')).status).toBe(200);
    });
    it.each(['legacy', 'canonical'])(
      'AC-FR-004-08/AC-FR-005-05: %s rename preserves person/profile/membership IDs and secret across A/B and roles',
      async entry => {
        const foreign = await otherOrganization();
        const student = await register(complete('student', 'shared@example.test'));
        const teacher = await register(complete('teacher', 'shared@example.test', false));
        const external = await legacyRegistration(
          complete('teacher', 'shared@example.test', false),
          randomUUID(),
          foreign.token
        );
        const externalBefore = await get(
          'profiles/teacher/' + external.body.data.profileId,
          foreign.token
        );
        const secret = (await credentials.find('shared@example.test'))!.password;
        const response =
          entry === 'legacy'
            ? await legacyPatch('SHARED@EXAMPLE.TEST', { email: 'renamed@example.test' })
            : await patch('people/' + student.body.data.personId, {
                email: 'renamed@example.test',
              });
        expect(response.status).toBe(200);
        expect(await credentials.find('shared@example.test')).toBeNull();
        expect((await credentials.find('renamed@example.test'))!.password).toBe(secret);
        expect((await get('people/' + student.body.data.personId)).body.data.email).toBe(
          'renamed@example.test'
        );
        expect(
          (await get('profiles/teacher/' + external.body.data.profileId, foreign.token))
            .body
        ).toEqual(externalBefore.body);
        expect(
          (await get('profiles/teacher/' + teacher.body.data.profileId)).body.data
            .personId
        ).toBe(student.body.data.personId);
        expect(
          (await get('memberships/' + student.body.data.membershipId)).body.data.personId
        ).toBe(student.body.data.personId);
        for (const [role, org] of [
          ['student', organization],
          ['teacher', organization],
          ['teacher', foreign.org],
        ])
          expect((await login('renamed@example.test', role, org)).status).toBe(201);
      }
    );
    it('AC-FR-004-08: legacy rename collision or publication failure rolls back all identity indexes', async () => {
      const foreign = await otherOrganization();
      const student = await register(complete('student', 'shared@example.test'));
      await legacyRegistration(
        complete('teacher', 'shared@example.test', false),
        randomUUID(),
        foreign.token
      );
      const before = await credentials.find('shared@example.test');
      expect(
        (
          await legacyPatch('shared@example.test', {
            email: 'foreign-master@example.test',
          })
        ).status
      ).toBe(409);
      const self = (await login('shared@example.test', 'student')).body.accessToken;
      expect(
        (
          await legacyPatch(
            'shared@example.test',
            { email: 'foreign-master@example.test', password: 'Changed123!' },
            self
          )
        ).status
      ).toBe(403);
      expect(await credentials.find('shared@example.test')).toEqual(before);
      expect((await get('people', self)).status).toBe(200);
      const update = jest
        .spyOn(tenants, 'update')
        .mockRejectedValueOnce(new Error('synthetic publication failure'));
      expect(
        (await legacyPatch('shared@example.test', { email: 'renamed@example.test' }))
          .status
      ).toBe(500);
      update.mockRestore();
      expect(await credentials.find('shared@example.test')).toEqual(before);
      expect(await credentials.find('renamed@example.test')).toBeNull();
      expect((await get('people/' + student.body.data.personId)).body.data.email).toBe(
        'shared@example.test'
      );
      expect((await login('shared@example.test', 'student')).status).toBe(201);
      expect((await login('shared@example.test', 'teacher', foreign.org)).status).toBe(
        201
      );
    });
    it('AC-FR-005-04/AC-FR-004-08: legacy role mutation cannot promote a participant, including a request made by master', async () => {
      await register(complete('student'));
      const before = await credentials.find('student@example.test');
      expect((await legacyPatch('student@example.test', { role: 'master' })).status).toBe(
        403
      );
      expect(await credentials.find('student@example.test')).toEqual(before);
      expect((await login('student@example.test', 'student')).status).toBe(201);
    });
    it('D-027/AC-FR-004-07: administrative password change refuses the entire legacy request without mutation', async () => {
      const student = await register(complete('student'));
      const before = await credentials.find('student@example.test');
      const response = await legacyPatch('student@example.test', {
        email: 'renamed@example.test',
        password: 'Changed123!',
      });
      expect(response.status).toBe(403);
      expect(await credentials.find('student@example.test')).toEqual(before);
      expect(await credentials.find('renamed@example.test')).toBeNull();
      expect((await get('people/' + student.body.data.personId)).body.data.email).toBe(
        'student@example.test'
      );
      const session = (await login('student@example.test', 'student')).body.accessToken;
      expect(
        (await legacyPatch('student@example.test', { password: 'Changed123!' }, session))
          .status
      ).toBe(200);
      expect((await get('people', session)).status).toBe(401);
    });
    it('AC-FR-014-02/D-032: profile PATCH cannot activate inactive membership; review then complete preserves IDs', async () => {
      const full = await register(complete('teacher'));
      const id = full.body.data.membershipId;
      expect(
        (
          await patch('memberships/' + id, {
            state: 'inactive',
            reason: 'synthetic leave',
          })
        ).status
      ).toBe(200);
      expect(
        (
          await patch('profiles/teacher/' + full.body.data.profileId, {
            academicTitle: 'Doutorado',
          })
        ).status
      ).toBe(200);
      expect((await get('memberships/' + id)).body.data.state).toBe('inactive');
      const input = complete('teacher', 'teacher@example.test', false);
      const invalid = await register({
        ...input,
        profile: { ...input.profile, salary: { amount: -1 } },
      });
      expect(invalid.status).toBe(400);
      expect((await get('memberships/' + id)).body.data.state).toBe('inactive');
      expect((await register(input)).status).toBe(422);
      expect(
        (
          await patch(
            'memberships/' + id,
            {
              state: 'pending',
              reason: 'Revisão para reativação',
            },
            2
          )
        ).status
      ).toBe(200);
      const reactivated = await register({
        ...input,
        profile: { ...input.profile, academicTitle: 'Doutorado' },
      });
      expect(reactivated.status).toBe(200);
      expect(reactivated.body.data).toEqual(full.body.data);
      expect((await login('teacher@example.test', 'teacher')).status).toBe(201);
    });

    it('AC-FR-004-08: changing e-mail moves credential index, keeps hash and invalidates old session', async () => {
      const r = await register(complete('teacher'));
      const hash = (await credentials.find('teacher@example.test'))!.password;
      const token = (await login('teacher@example.test', 'teacher')).body.accessToken;
      const updated = await patch('people/' + r.body.data.personId, {
        email: 'new@example.test',
      });
      expect(updated.status).toBe(200);
      expect(await credentials.find('teacher@example.test')).toBeNull();
      expect((await credentials.find('new@example.test'))!.password).toBe(hash);
      expect((await login('new@example.test', 'teacher')).status).toBe(201);
      expect((await get('people/' + r.body.data.personId, token)).status).toBe(401);
    });
    it('AC-FR-005-03/AC-FR-014-03: changing one role does not revoke another active role session', async () => {
      const teacher = await register(complete('teacher', 'dual@example.test'));
      const student = await register(complete('student', 'dual@example.test', false));
      const teacherSession = await login('dual@example.test', 'teacher');
      const studentSession = await login('dual@example.test', 'student');
      expect(
        (
          await patch('memberships/' + student.body.data.membershipId, {
            state: 'inactive',
            reason: 'Fim do vínculo aluno',
          })
        ).status
      ).toBe(200);
      expect(
        (
          await get(
            'people/' + teacher.body.data.personId,
            teacherSession.body.accessToken
          )
        ).status
      ).toBe(200);
      expect(
        (
          await get(
            'people/' + teacher.body.data.personId,
            studentSession.body.accessToken
          )
        ).status
      ).toBe(401);
    });
    it('D-023: master initial logs in without personal profile', async () => {
      expect(
        (await get('memberships')).body.data.find(
          (m: { role: string }) => m.role === 'master'
        ).state
      ).toBe('active');
      expect((await login('master@example.test', 'master')).status).toBe(201);
    });
    it('AC-FR-004-06/AC-FR-014-03: legacy writes delegate and cannot create partial profile or leave active session when removing', async () => {
      const partial = await request(app)
        .post('/user-teacher')
        .set('Authorization', 'Bearer ' + access)
        .send({
          creationMode: 'partial',
          email: 'teacher@example.test',
          initialPassword: password,
          ...person,
        });
      expect(partial.status).toBe(201);
      expect(partial.body.profileId).toBeNull();
      const full = await register(complete('teacher', 'teacher@example.test', false));
      const session = (await login('teacher@example.test', 'teacher')).body.accessToken;
      expect(
        (
          await request(app)
            .delete('/user-teacher/' + full.body.data.profileId)
            .set('Authorization', 'Bearer ' + access)
        ).status
      ).toBe(200);
      expect((await get('people', session)).status).toBe(401);
    });
  });
});
