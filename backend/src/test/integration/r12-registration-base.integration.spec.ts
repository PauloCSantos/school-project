import { provisionLegacyRole } from '../support/onboarding';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { createApplication as ApplicationFactory } from '@/main/app';
import type { StoredBaseUser } from '@/modules/user-management/application/dto/persistence-base-user.dto';

process.env.JWT_SECRET = 'r12-registration-base-test-secret';
process.env.ENVIRONMENT = 'development';
let createApplication: typeof ApplicationFactory;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const password = 'Synthetic-Only-42';
const person = {
  name: { firstName: 'aNa Maria', middleName: 'da Costa', lastName: 'do Vale' },
  birthday: '1990-01-30',
  address: {
    street: 'Rua do Vale',
    avenue: 'Centro',
    city: 'São Paulo',
    zip: '01001000',
    number: 12,
    state: 'SP',
  },
};
const profiles = {
  administrator: { graduation: 'Gestão', salary: { amount: 3200 } },
  teacher: {
    graduation: 'Pedagogia',
    academicTitle: 'Mestrado',
    salary: { amount: 3200 },
  },
  student: { paymentYear: 1200 },
  worker: { salary: { amount: 3200 } },
};

describe('D-076 — cadastro comum pela composição HTTP', () => {
  let application: ReturnType<typeof createApplication>;
  let access: string;
  let organization: string;
  const api = () => request(application.http.getNativeServer());
  const auth = () => 'Bearer ' + access;
  const login = (email: string, role: string, organizationId = organization) =>
    api()
      .post('/api/v1/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({ email, password, role, organizationId });
  const onboard = (email: string, cnpj: string) =>
    api().post('/registerTenant').send({ email, password, role: 'master', cnpj });
  const register = (body: object, key = randomUUID()) =>
    api()
      .post('/api/v1/people/registrations')
      .set('Authorization', auth())
      .set('Idempotency-Key', key)
      .send(body);
  const legacyRegistration = (body: object, key = randomUUID()) =>
    provisionLegacyRole(api(), access, body, key);
  const post = (path: string, body: object) =>
    api()
      .post('/api/v1/' + path)
      .set('Authorization', auth())
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const get = (path: string) =>
    api()
      .get('/api/v1/' + path)
      .set('Authorization', auth());
  const snapshot = (id: string) => get('memberships/' + id + '/registration-data');
  const patch = (path: string, value: object, version: number) =>
    api()
      .patch('/api/v1/' + path)
      .set('Authorization', auth())
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"' + version + '"')
      .send(value);
  const partial = (
    email: string,
    role: keyof typeof profiles = 'student',
    initial = true
  ) => ({
    mode: 'partial',
    role,
    person,
    credential: { email, ...(initial ? { initialPassword: password } : {}) },
  });

  beforeEach(async () => {
    application = createApplication();
    const tenant = await onboard('master@example.test', '12345678000111');
    expect(tenant.status).toBe(201);
    organization = tenant.body.masterId;
    const session = await login('master@example.test', 'master');
    expect(session.status).toBe(201);
    access = session.body.accessToken;
  });

  describe('PRD', () => {
    it.each(Object.keys(profiles) as Array<keyof typeof profiles>)(
      'FR-004/005/014: grava a base para %s e retoma os mesmos IDs',
      async role => {
        const email = role + '@example.test';
        const key = randomUUID();
        const seedRole = role === 'worker' ? 'student' : 'worker';
        expect((await legacyRegistration(partial(email, seedRole))).status).toBe(201);
        const body = partial(email.toUpperCase(), role, false);
        const pending = await register(body, key);
        expect(pending.status).toBe(201);
        const { personId, membershipId } = pending.body.data;
        expect(pending.body.data).toMatchObject({ state: 'pending', profileId: null });
        expect(pending.headers.location).toBe('/api/v1/memberships/' + membershipId);
        expect(pending.headers['cache-control']).toBe('no-store');
        expect(pending.headers['x-request-id']).toMatch(/^[\da-f-]{36}$/);
        expect((await get('people/' + personId)).status).toBe(200);
        const read = await snapshot(membershipId);
        expect(read.headers['cache-control']).toBe('no-store');
        expect(read.headers['x-request-id']).toMatch(/^[\da-f-]{36}$/);
        expect(read.body).toEqual({
          data: {
            personId,
            membershipId,
            email,
            role,
            person,
            baseState: 'complete',
            personVersion: 1,
          },
          meta: { version: 1 },
        });
        expect((await login(email, role)).status).toBe(403);
        const hash = (await application.authUserRepository.find(email))?.password;
        const completeBody = {
          ...partial(email, role, false),
          mode: 'complete',
          profile: profiles[role],
        };
        const completed = await register(completeBody);
        expect(completed.status).toBe(200);
        expect(completed.body.data).toMatchObject({
          personId,
          membershipId,
          state: 'active',
        });
        expect(completed.body.data.profileId).toEqual(expect.any(String));
        expect((await login(email, role)).status).toBe(201);
        expect((await application.authUserRepository.find(email))?.password).toBe(hash);
        const replay = await register(
          { ...body, credential: { ...body.credential, email: '  ' + email + '  ' } },
          key
        );
        expect(replay.status).toBe(201);
        expect(replay.body).toEqual(pending.body);
        expect(replay.headers.location).toBe(pending.headers.location);
        expect((await register(completeBody)).body.error.code).toBe(
          'REGISTRATION_ALREADY_ACTIVE'
        );
        const after = await snapshot(membershipId);
        expect(after.body.meta.version).toBe(2);
        expect(after.body.data.personVersion).toBe(1);
      }
    );

    it('D-023: o master inicial é consultável antes e depois de completar o próprio cadastro', async () => {
      const listed = await get('memberships');
      const member = listed.body.data.find(
        (row: { role: string }) => row.role === 'master'
      );
      expect((await snapshot(member.id)).body).toEqual({
        data: {
          personId: member.personId,
          membershipId: member.id,
          email: member.email,
          role: 'master',
          baseState: 'absent',
          person: null,
          personVersion: null,
        },
        meta: { version: member.version },
      });
      const response = await api()
        .post('/user-master')
        .set('Authorization', auth())
        .send({ creationMode: 'full', email: member.email, ...person });
      expect(response.status).toBe(201);
      expect((await snapshot(member.id)).body.data).toMatchObject({
        personId: member.personId,
        baseState: 'complete',
        person,
      });
    });
  });

  it('D-023: concluir o perfil master reutiliza a base já associada a outro papel sem alterar sua versão', async () => {
    const email = 'master@example.test';
    const registered = await legacyRegistration(partial(email, 'student', false));
    expect(registered.status).toBe(201);
    const { personId, membershipId } = registered.body.data;
    const people = application.database.collection(
      'people',
      () => new Map<string, StoredBaseUser>()
    );
    people.set(personId, {
      ...people.get(personId),
      name: { fullName: 'Nome de exibição histórico', shortName: 'Nome E' },
    });
    const before = (await snapshot(membershipId)).body;
    const completed = await api()
      .post('/user-master')
      .set('Authorization', auth())
      .send({ creationMode: 'full', email, ...person });
    expect(completed.status).toBe(201);
    expect((await get('people/' + personId)).body.data.name.fullName).toBe(
      'Nome de exibição histórico'
    );
    expect((await snapshot(membershipId)).body).toEqual(before);
  });

  describe('EDGE CASES', () => {
    it('distingue base ausente, objeto vazio e campos antigos incompletos sem reescrever dados', async () => {
      const initial = await legacyRegistration(partial('legacy@example.test'));
      expect(initial.status).toBe(201);
      const { personId, membershipId } = initial.body.data;
      const collection = () =>
        application.database.collection(
          'people',
          () => new Map<string, StoredBaseUser>()
        );
      collection().delete(personId);
      expect((await snapshot(membershipId)).body.data).toMatchObject({
        personId,
        baseState: 'absent',
        person: null,
        personVersion: null,
      });
      collection().set(personId, {});
      expect((await get('people')).body.data).toEqual([]);
      expect((await get('memberships/' + membershipId)).status).toBe(200);
      const empty = await snapshot(membershipId);
      expect(empty.body).toMatchObject({
        data: { baseState: 'incomplete', person: {}, personVersion: 1 },
      });
      const incompletePatch = await patch(
        'people/' + personId,
        { birthday: person.birthday },
        1
      );
      expect(incompletePatch.status).toBe(409);
      expect(incompletePatch.body.error.code).toBe('PERSON_DATA_INCOMPLETE');
      expect((await snapshot(membershipId)).body).toEqual(empty.body);
      const stored = {
        name: { fullName: 'Exibição histórica', shortName: 'Exibição H' },
        nameParts: { firstName: person.name.firstName, lastName: null },
        address: { zip: 'inválido', city: null },
        birthday: 'não é data',
      };
      collection().set(personId, stored);
      const legacy = await snapshot(membershipId);
      expect(legacy.body.data.person).toEqual({
        name: { firstName: person.name.firstName },
        address: { zip: 'inválido' },
        birthday: 'não é data',
      });
      expect(legacy.body.data.baseState).toBe('incomplete');
      expect(collection().get(personId)).toEqual(stored);
      expect(
        (await register(partial('legacy@example.test', 'student', false))).body.error.code
      ).toBe('SHARED_PERSON_DATA_MISMATCH');
      collection().set(personId, {
        ...stored,
        address: { street: person.address.street },
        birthday: null,
      });
      const incomplete = await register(partial('legacy@example.test', 'student', false));
      expect(incomplete.status).toBe(409);
      expect(incomplete.body.error.code).toBe('SHARED_PERSON_DATA_MISMATCH');
      const resumed = await register({
        ...partial('legacy@example.test', 'student', false),
        mode: 'complete',
        profile: profiles.student,
      });
      expect(resumed.status).toBe(200);
      expect(resumed.body.data).toMatchObject({
        personId,
        membershipId,
        state: 'active',
      });
      const filled = await snapshot(membershipId);
      expect((await get('people/' + personId)).body.data.name.fullName).toBe(
        'Exibição histórica'
      );
      expect(filled.body.data).toMatchObject({
        baseState: 'complete',
        personVersion: 2,
        person,
      });
      const change = { name: { ...person.name, middleName: 'dos Santos' } };
      expect((await patch('people/' + personId, change, 1)).status).toBe(409);
      expect((await patch('people/' + personId, change, 2)).status).toBe(200);
      expect((await snapshot(membershipId)).body.data).toMatchObject({
        personVersion: 3,
        person: change,
      });
    });

    it('preserva a data civil histórica que tem formato válido, mas falha na regra de domínio', async () => {
      const email = 'birthdate@example.test';
      const committed = await legacyRegistration(partial(email));
      expect(committed.status).toBe(201);
      const { personId, membershipId } = committed.body.data;
      const collection = application.database.collection(
        'people',
        () => new Map<string, StoredBaseUser>()
      );
      const prior = collection.get(personId)!;
      collection.set(personId, { ...prior, birthday: '2099-01-01' });
      const read = await snapshot(membershipId);
      const rejected = await patch(
        'people/' + personId,
        { birthday: '2098-01-01' },
        read.body.data.personVersion
      );
      expect(rejected.status).toBe(422);
      expect((await snapshot(membershipId)).body).toEqual(read.body);
      expect(read.status).toBe(200);
      expect(read.body.data).toMatchObject({
        baseState: 'incomplete',
        person: { ...person, birthday: '2099-01-01' },
      });
      expect(
        (
          await patch(
            'people/' + personId,
            { birthday: person.birthday },
            read.body.data.personVersion
          )
        ).status
      ).toBe(200);
      expect((await snapshot(membershipId)).body.data).toMatchObject({
        baseState: 'complete',
        person,
        personVersion: 2,
      });
    });

    it('recusa alterações implícitas, campos inválidos e conflito de chave sem alterar a base', async () => {
      const email = 'known@example.test';
      const key = randomUUID();
      expect((await legacyRegistration(partial(email, 'teacher'))).status).toBe(201);
      const body = partial(email, 'student', false);
      const committed = await register(body, key);
      expect(committed.status).toBe(201);
      const path = committed.body.data.membershipId;
      const before = (await snapshot(path)).body;
      const noMiddle = {
        ...person,
        name: { firstName: person.name.firstName, lastName: person.name.lastName },
      };
      const addRole = partial(email, 'worker', false);
      const changed = await register({ ...addRole, person: noMiddle });
      expect(changed.status).toBe(409);
      expect(changed.body.error.code).toBe('SHARED_PERSON_DATA_MISMATCH');
      expect((await register({ ...body, role: 'worker' }, key)).body.error.code).toBe(
        'IDEMPOTENCY_KEY_REUSED'
      );
      expect((await register({ ...addRole, person: undefined })).body.error.code).toBe(
        'INVALID_REQUEST'
      );
      expect(
        (await register({ ...addRole, profile: profiles.worker })).body.error.code
      ).toBe('INVALID_REQUEST');
      expect((await register(partial(email, 'worker'))).body.error.code).toBe(
        'INVALID_REQUEST'
      );
      expect(
        (await register(partial('new@example.test', 'worker', false))).body.error.code
      ).toBe('LOCAL_MEMBERSHIP_UNAVAILABLE');
      expect((await snapshot(path)).body).toEqual(before);
      const added = await register(addRole);
      expect(added.status).toBe(201);
      expect(added.body.data.personId).toBe(committed.body.data.personId);
    });

    it('rejeita enum fora do tipo JSON definido mesmo quando a conversão resulta no valor esperado', async () => {
      const email = 'invalid-enum@example.test';
      const proposed = partial(email, 'worker', false);
      for (const invalid of [
        { ...proposed, mode: ['complete'], profile: profiles.worker },
        {
          ...proposed,
          mode: 'complete',
          profile: { salary: { amount: 3200, currency: ['BRL'] } },
        },
      ]) {
        const response = await register(invalid);
        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe('INVALID_REQUEST');
      }
      expect(await application.authUserRepository.find(email)).toBeNull();
      expect((await get('memberships')).body.data).toHaveLength(1);
    });

    it('exige revisão explícita de vínculo inativo e conserva perfil e histórico de participação', async () => {
      const email = 'lifecycle@example.test';
      const full = { ...partial(email), mode: 'complete', profile: profiles.student };
      const created = await legacyRegistration(full);
      expect(created.status).toBe(201);
      const { membershipId, personId, profileId } = created.body.data;
      const currentProfile = await get('profiles/student/' + profileId);
      expect(
        (
          await patch(
            'memberships/' + membershipId,
            { state: 'inactive', reason: 'desligamento' },
            1
          )
        ).status
      ).toBe(200);
      const pending = partial(email, 'student', false);
      const invalid = await register(pending);
      expect(invalid.status).toBe(422);
      expect(invalid.body.error.code).toBe('MEMBERSHIP_REACTIVATION_REQUIRED');
      expect(
        (
          await patch(
            'memberships/' + membershipId,
            { state: 'pending', reason: 'revisão' },
            2
          )
        ).status
      ).toBe(200);
      const reopened = await register(pending);
      expect(reopened.status).toBe(200);
      expect(reopened.body.data).toEqual({
        membershipId,
        personId,
        profileId,
        role: 'student',
        state: 'pending',
      });
      expect((await login(email, 'student')).status).toBe(403);
      expect((await get('profiles/student/' + profileId)).body).toEqual(
        currentProfile.body
      );
      const concurrent = await Promise.all([
        register({ ...pending, mode: 'complete', profile: profiles.student }),
        register({ ...pending, mode: 'complete', profile: profiles.student }),
      ]);
      expect(concurrent.map(response => response.status).sort()).toEqual([200, 409]);
      expect(
        concurrent.find(response => response.status === 200)?.body.data
      ).toMatchObject({ profileId, membershipId, personId, state: 'active' });
    });
  });

  describe('REGRESSION', () => {
    it('AC-FR-005-03/04 e AC-FR-014-03: preserva a relação acadêmica quando o papel antigo é inativado e outro é adicionado', async () => {
      const email = 'historico@example.test';
      const student = await legacyRegistration({
        ...partial(email),
        mode: 'complete',
        profile: profiles.student,
      });
      const teacher = await legacyRegistration({
        ...partial('professor@example.test', 'teacher'),
        mode: 'complete',
        profile: profiles.teacher,
      });
      expect(student.status).toBe(201);
      expect(teacher.status).toBe(201);
      const studentSession = await login(email, 'student');
      expect(studentSession.status).toBe(201);
      const { membershipId, profileId, personId } = student.body.data;
      const subject = await post('subjects', {
        name: 'Matemática',
        description: 'Álgebra',
      });
      expect(subject.status).toBe(201);
      const lesson = await post('lessons', {
        name: 'Matemática',
        durationMinutes: 60,
        teacherId: teacher.body.data.profileId,
        subjectId: subject.body.data.id,
        semester: 1,
        studentIds: [profileId],
        meetings: [{ weekday: 'monday', startTime: '08:00' }],
      });
      expect(lesson.status).toBe(201);
      const lessonPath = 'lessons/' + lesson.body.data.id;
      const historical = await get(lessonPath);
      expect(historical.status).toBe(200);
      expect(historical.body.data.studentIds).toEqual([profileId]);
      expect(
        (
          await patch(
            'memberships/' + membershipId,
            { state: 'inactive', reason: 'mudança de papel' },
            1
          )
        ).status
      ).toBe(200);
      const newRole = await register({
        ...partial(email, 'worker', false),
        mode: 'complete',
        profile: profiles.worker,
      });
      expect(newRole.status).toBe(201);
      expect(newRole.body.data.personId).toBe(personId);
      expect(newRole.body.data.profileId).not.toBe(profileId);
      expect((await get(lessonPath)).body).toEqual(historical.body);
      const revoked = await api()
        .get('/api/v1/' + lessonPath)
        .set('Authorization', 'Bearer ' + studentSession.body.accessToken);
      expect(revoked.status).toBe(401);
      expect((await login(email, 'worker')).status).toBe(201);
    });

    it('descarta preenchimento da base e alterações do vínculo preexistente após falha na publicação', async () => {
      const email = 'pending-rollback@example.test';
      const initial = await legacyRegistration(partial(email));
      expect(initial.status).toBe(201);
      const { personId, membershipId } = initial.body.data;
      application.database
        .collection('people', () => new Map<string, StoredBaseUser>())
        .set(personId, { id: personId, email });
      const before = (await snapshot(membershipId)).body;
      const repository = application.tenantRepository;
      const update = repository.update.bind(repository);
      const fail = jest
        .spyOn(repository, 'update')
        .mockImplementationOnce(async (id, tenant) => {
          await update(id, tenant);
          throw new Error('falha privada depois de preparar o vínculo');
        });
      try {
        const response = await register({
          ...partial(email, 'student', false),
          mode: 'complete',
          profile: profiles.student,
        });
        expect(response.status).toBe(500);
        expect((await snapshot(membershipId)).body).toEqual(before);
        expect((await get('memberships/' + membershipId)).body.data.state).toBe(
          'pending'
        );
        expect((await get('profiles/student')).body.data).toEqual([]);
      } finally {
        fail.mockRestore();
      }
    });

    it('descarta a credencial mesmo após candidato gravado e deixa a mesma chave retomável', async () => {
      const body = partial('rollback@example.test');
      const key = randomUUID();
      const repository = application.authUserRepository;
      const create = repository.create.bind(repository);
      const fail = jest.spyOn(repository, 'create').mockImplementationOnce(async user => {
        await create(user);
        throw new Error('mensagem interna que não pode escapar');
      });
      try {
        const response = await legacyRegistration(body, key);
        expect(response.status).toBe(500);
        expect(response.body.error.code).toBe('INTERNAL_ERROR');
        expect(response.body.error.message).not.toContain(
          'mensagem interna que não pode escapar'
        );
        expect(await repository.find(body.credential.email)).toBeNull();
        expect((await get('people')).body.data).toEqual([]);
        expect((await get('memberships')).body.data).toHaveLength(1);
      } finally {
        fail.mockRestore();
      }
      expect((await legacyRegistration(body, key)).status).toBe(201);
    });

    it.each(['/register', '/authUser/add', '/user-student'])(
      'aplica a mesma obrigatoriedade da base parcial em %s',
      async path => {
        const traditional = path === '/user-student';
        const body = {
          email: 'alias@example.test',
          initialPassword: password,
          ...(traditional ? { creationMode: 'partial' } : { role: 'student' }),
        };
        const send = (data: object) =>
          api().post(path).set('Authorization', auth()).send(data);
        expect((await send(body)).status).toBe(400);
        expect((await send({ ...body, ...person, paymentYear: 1200 })).status).toBe(400);
        const accepted = await send({ ...body, ...person });
        expect(accepted.status).toBe(201);
        expect((await snapshot(accepted.body.membershipId)).body.data).toMatchObject({
          person,
          baseState: 'complete',
        });
      }
    );
  });
});
