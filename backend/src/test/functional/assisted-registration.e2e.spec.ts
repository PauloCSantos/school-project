import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { createApplication as ApplicationFactory } from '@/main/app';
import { provisionLegacyRole } from '../support/onboarding';
import { MemoryAssistedRegistrationStore } from '@/modules/user-management/infrastructure/repositories/memory-repository/assisted-registration-store.repository';

const password = 'Password123!';
const origin = 'http://localhost:4200';
const drafts = '/api/v1/people/pre-registrations';
const assisted = '/api/v1/people/assisted-registrations';
const submission = (email: string, paymentYear = 1200) => ({
  email,
  role: 'student',
  person,
  profile: { paymentYear },
});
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
let createApplication: typeof ApplicationFactory;

beforeAll(async () => {
  process.env.JWT_SECRET = 'assisted-registration-test-secret';
  process.env.ENVIRONMENT = 'development';
  ({ createApplication } = await import('@/main/app'));
});

describe('FEAT-019 assisted registration through the application', () => {
  let application: ReturnType<typeof ApplicationFactory>;
  let now: number;
  let organization: string;
  let manager: string;

  const http = () => request(application.http.getNativeServer());
  const auth = (token: string) => 'Bearer ' + token;
  const login = (email: string, role: string, organizationId = organization) =>
    http()
      .post('/api/v1/auth/sessions')
      .set('Origin', origin)
      .send({ email, password, organizationId, role });
  const registerSchool = (email: string, cnpj: string) =>
    http().post('/registerTenant').send({ email, cnpj, password, role: 'master' });
  const createDraft = (data: object, token = manager, key = randomUUID()) =>
    http()
      .post(drafts)
      .set('Authorization', auth(token))
      .set('Idempotency-Key', key)
      .send(data);
  const listDrafts = (token = manager) =>
    http().get(drafts).set('Authorization', auth(token));
  const readDraft = (id: string, token = manager) =>
    http()
      .get(drafts + '/' + id)
      .set('Authorization', auth(token));
  const replaceDraft = (id: string, version: number, data: object, token = manager) =>
    http()
      .put(drafts + '/' + id)
      .set('Authorization', auth(token))
      .set('If-Match', '"' + version + '"')
      .send(data);
  const publish = (data: object, key = randomUUID(), token = manager) =>
    http()
      .post(assisted)
      .set('Authorization', auth(token))
      .set('Idempotency-Key', key)
      .send(data);
  const memberships = () =>
    http().get('/api/v1/memberships').set('Authorization', auth(manager));

  const addAdministrator = async (email: string) => {
    const registered = await provisionLegacyRole(
      http(),
      manager,
      {
        mode: 'complete',
        role: 'administrator',
        credential: { email, initialPassword: password },
        person,
        profile: { graduation: 'Administração', salary: { amount: 5000 } },
      },
      randomUUID()
    );
    expect(registered.status).toBe(201);
    const session = await login(email, 'administrator');
    expect(session.status).toBe(201);
    return {
      token: session.body.accessToken as string,
      id: registered.body.data.membershipId as string,
    };
  };

  beforeEach(async () => {
    now = Date.now();
    application = createApplication({ clock: () => new Date(now) });
    const school = await registerSchool('master@example.test', '12345678000111');
    expect(school.status).toBe(201);
    organization = school.body.masterId;
    const session = await login('master@example.test', 'master');
    expect(session.status).toBe(201);
    manager = session.body.accessToken;
  });

  it('saves, paginates and replaces incomplete preparations without publishing academic access', async () => {
    const draft = {
      email: 'New@example.test',
      mode: 'complete',
      role: 'teacher',
      person: { name: { firstName: 'Joana' } },
      profile: { graduation: 'Matemática' },
    };
    const key = randomUUID();
    const created = await createDraft(draft, manager, key);
    expect(created.status).toBe(201);
    expect(created.headers).toMatchObject({ 'cache-control': 'no-store', etag: '"1"' });
    expect(created.body).toEqual({
      id: expect.any(String),
      version: 1,
      expiresAt: expect.any(String),
      state: 'draft',
      draft: { ...draft, email: 'new@example.test' },
    });
    expect(
      await application.authUserRepository.find(draft.email.toLowerCase())
    ).toBeFalsy();
    const people = await http().get('/api/v1/people').set('Authorization', auth(manager));
    expect(people.status).toBe(200);
    expect(JSON.stringify(people.body)).not.toContain('new@example.test');

    const replacement = { ...draft, person: { name: { firstName: 'Joel' } } };
    const changed = await replaceDraft(created.body.id, 1, replacement);
    expect(changed.status).toBe(200);
    expect(changed.headers.etag).toBe('"2"');
    expect(changed.body).toMatchObject({ version: 2, expiresAt: created.body.expiresAt });
    expect((await replaceDraft(created.body.id, 1, draft)).status).toBe(409);
    expect((await readDraft(created.body.id)).body).toEqual(changed.body);
    expect((await createDraft(draft, manager, key)).body).toEqual(created.body);
    expect((await createDraft(replacement, manager, key)).status).toBe(409);

    const second = await createDraft({});
    expect(second.status).toBe(201);
    const firstPage = await listDrafts().query({ 'page[size]': 1 });
    expect(firstPage.status).toBe(200);
    expect(firstPage.headers['cache-control']).toBe('no-store');
    expect(typeof firstPage.body.page.next).toBe('string');
    const secondPage = await listDrafts().query({
      'page[size]': 1,
      'page[after]': firstPage.body.page.next,
    });
    expect(secondPage.status).toBe(200);
    expect(secondPage.body.page.next).toBeNull();
    expect(
      [...firstPage.body.data, ...secondPage.body.data].sort((a, b) =>
        a.id.localeCompare(b.id)
      )
    ).toEqual([changed.body, second.body].sort((a, b) => a.id.localeCompare(b.id)));
  });

  it('hides foreign, missing and expired preparations and revalidates a revoked manager', async () => {
    const first = await addAdministrator('first@example.test');
    const second = await addAdministrator('second@example.test');
    const external = await registerSchool('external@example.test', '12345678000122');
    const outside = await login(
      'external@example.test',
      'master',
      external.body.masterId
    );
    expect(outside.status).toBe(201);

    const saved = await createDraft({ email: 'unfinished@example.test' }, first.token);
    expect(saved.status).toBe(201);
    const expectedMissing = await readDraft(randomUUID(), first.token);
    expect(expectedMissing.status).toBe(404);
    for (const token of [manager, second.token, outside.body.accessToken]) {
      expect((await listDrafts(token)).body.data).toEqual([]);
      const foreign = await readDraft(saved.body.id, token);
      expect(foreign.status).toBe(404);
      expect(foreign.body.error).toEqual({
        ...expectedMissing.body.error,
        requestId: expect.any(String),
      });
      expect((await replaceDraft(saved.body.id, 1, {}, token)).status).toBe(404);
    }

    now = Date.parse(saved.body.expiresAt);
    const later = await login('first@example.test', 'administrator');
    expect(later.status).toBe(201);
    expect((await readDraft(saved.body.id, later.body.accessToken)).status).toBe(404);
    expect((await listDrafts(later.body.accessToken)).body.data).toEqual([]);
    const current = await createDraft({}, later.body.accessToken);
    expect(current.status).toBe(201);
    const removed = await http()
      .patch('/api/v1/memberships/' + first.id)
      .set('Authorization', auth(manager))
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"1"')
      .send({ state: 'inactive', reason: 'Atendimento transferido' });
    expect(removed.status).toBe(200);
    for (const response of [
      await readDraft(current.body.id, later.body.accessToken),
      await listDrafts(later.body.accessToken),
      await replaceDraft(current.body.id, 1, {}, later.body.accessToken),
    ]) {
      expect(response.status).toBe(401);
    }
  });

  it('publishes the same management response for a new and a purely external credential', async () => {
    const external = 'external@example.test';
    const registered = await registerSchool(external, '12345678000122');
    expect(registered.status).toBe(201);
    const credential = application.authUserRepository;
    const initial = await credential.find(external);
    const localBefore = await memberships();
    expect(localBefore.status).toBe(200);

    const lookup = jest.spyOn(credential, 'find');
    try {
      for (const email of ['new@example.test', external]) {
        const published = await publish(submission(email));
        expect(published.status).toBe(201);
        expect(published.headers).toMatchObject({
          'cache-control': 'no-store',
          etag: '"1"',
          location: assisted + '/' + published.body.data.state.id,
        });
        expect(published.body).toEqual({
          data: {
            state: {
              id: expect.any(String),
              role: 'student',
              status: 'awaiting-first-access',
            },
            temporaryPassword: expect.any(String),
            expiresAt: expect.any(String),
          },
          meta: { version: 1 },
        });
        expect(lookup).not.toHaveBeenCalledWith(email);
      }
    } finally {
      lookup.mockRestore();
    }
    expect(await credential.find('new@example.test')).toBeNull();
    expect(await credential.find(external)).toEqual(initial);
    expect((await memberships()).body).toEqual(localBefore.body);
  });

  it('consumes only the referenced version and serializes equivalent and divergent submissions', async () => {
    const saved = await createDraft({ email: 'new@example.test' });
    const untouched = await createDraft({ email: 'new@example.test' });
    const key = randomUUID();
    const data = submission('new@example.test');
    const referenced = { ...data, preparation: { id: saved.body.id, version: 1 } };
    expect(
      (await publish({ ...data, preparation: { id: saved.body.id, version: 2 } })).status
    ).toBe(409);
    expect(
      (await publish({ ...data, preparation: { id: randomUUID(), version: 1 } })).status
    ).toBe(404);

    const first = await publish(referenced, key);
    expect(first.status).toBe(201);
    expect((await readDraft(saved.body.id)).status).toBe(404);
    expect((await readDraft(untouched.body.id)).status).toBe(200);
    const expected = { data: first.body.data.state, meta: first.body.meta };
    const replay = await publish(referenced, key);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(expected);

    const independent = { ...data, preparation: { id: untouched.body.id, version: 1 } };
    expect((await publish(independent, key)).status).toBe(409);
    const [equivalent, divergent] = await Promise.all([
      publish(independent),
      publish({ ...independent, profile: { paymentYear: 1500 } }),
    ]);
    expect(equivalent.status).toBe(200);
    expect(equivalent.body).toEqual(expected);
    expect(divergent.status).toBe(409);
    expect((await readDraft(untouched.body.id)).status).toBe(200);
    const ordinary = await provisionLegacyRole(
      http(),
      manager,
      {
        mode: 'complete',
        role: data.role,
        credential: { email: data.email, initialPassword: password },
        person,
        profile: data.profile,
      },
      randomUUID()
    );
    expect(ordinary.status).toBe(409);
    expect(await application.authUserRepository.find(data.email)).toBeNull();
  });

  it.each([false, true])(
    'rolls back publication and preparation consumption on storage failure (external account %s)',
    async external => {
      const email = 'candidate@example.test';
      if (external)
        expect((await registerSchool(email, '12345678000122')).status).toBe(201);
      const credential = await application.authUserRepository.find(email);
      const saved = await createDraft({ email });
      const key = randomUUID();
      const body = {
        ...submission(email),
        preparation: { id: saved.body.id, version: 1 },
      };
      const localBefore = (await memberships()).body;
      const write = jest
        .spyOn(MemoryAssistedRegistrationStore.prototype, 'saveReceipt')
        .mockImplementationOnce(() => {
          throw new Error('private simulated storage failure');
        });
      try {
        const failed = await publish(body, key);
        expect(failed.status).toBe(500);
        expect(JSON.stringify(failed.body)).not.toContain(
          'private simulated storage failure'
        );
      } finally {
        write.mockRestore();
      }
      expect((await readDraft(saved.body.id)).body).toEqual(saved.body);
      expect((await memberships()).body).toEqual(localBefore);
      expect(await application.authUserRepository.find(email)).toEqual(credential);
      expect((await publish(body, key)).status).toBe(201);
      expect((await readDraft(saved.body.id)).status).toBe(404);
    }
  );

  it('reauthorizes original receipts independently of state and reissues only after a versioned confirmation', async () => {
    const first = await addAdministrator('origin@example.test');
    const second = await addAdministrator('another@example.test');
    const data = submission('candidate@example.test');
    const createKey = randomUUID();
    const created = await publish(data, createKey, first.token);
    expect(created.status).toBe(201);
    const id = created.body.data.state.id;
    const read = (token = first.token) =>
      http()
        .get(assisted + '/' + id)
        .set('Authorization', auth(token));
    const receipt = (key: string, token = first.token) =>
      http()
        .get(assisted + '/receipt')
        .set('Authorization', auth(token))
        .set('Idempotency-Key', key);
    const transition = (version: number, value: object) =>
      http()
        .patch(assisted + '/' + id)
        .set('Authorization', auth(first.token))
        .set('If-Match', '"' + version + '"')
        .send(value);
    const reissue = (version: number, key: string, value = { confirmed: true }) =>
      http()
        .post(assisted + '/' + id + '/temporary-password-reissues')
        .set('Authorization', auth(first.token))
        .set('Idempotency-Key', key)
        .set('If-Match', '"' + version + '"')
        .send(value);
    const list = (email: string) =>
      http().get(assisted).set('Authorization', auth(first.token)).query({ email });
    const original = { data: created.body.data.state, meta: created.body.meta };
    const issuedSecret = created.body.data.temporaryPassword as string;
    expect((await read()).body).toEqual({
      data: { state: original.data, submitted: data },
      meta: original.meta,
    });
    expect((await list(data.email.toUpperCase())).body).toEqual({
      data: [{ state: original.data, name: person.name, email: data.email, version: 1 }],
      meta: { next: null },
    });
    expect((await list('nonexistent@example.test')).body.data).toEqual([]);
    expect((await receipt(createKey, second.token)).status).toBe(404);
    const recovered = await receipt(createKey);
    expect(recovered.status).toBe(200);
    expect(recovered.headers['cache-control']).toBe('no-store');
    expect(recovered.body).toEqual({
      data: { operation: 'create', originalStatus: 201, original },
    });
    expect(
      JSON.stringify([recovered.body, (await read()).body, (await list(data.email)).body])
    ).not.toContain(issuedSecret);
    expect((await transition(1, { action: 'inactivate' })).status).toBe(400);
    const inactivated = await transition(1, {
      action: 'inactivate',
      reason: 'Titular ausente',
    });
    expect(inactivated.status).toBe(200);
    expect(inactivated.headers.etag).toBe('"2"');
    expect(inactivated.body.data.status).toBe('inactive');
    expect((await reissue(2, randomUUID())).status).toBe(422);
    expect((await receipt(createKey)).body).toEqual(recovered.body);
    expect((await publish(data, createKey, first.token)).body).toEqual(original);
    expect((await transition(2, { action: 'reactivate', reason: ' ' })).status).toBe(400);
    const reactivated = await transition(2, {
      action: 'reactivate',
      reason: 'Retomada presencial',
    });
    expect(reactivated.status).toBe(200);
    expect(reactivated.body).toEqual({ data: original.data, meta: { version: 3 } });

    const profiles = new MemoryAssistedRegistrationStore(application.database);
    const current = profiles.profile(id);
    expect(current?.issuance).toBeNull();
    expect(current?.history).toEqual([
      { status: 'inactive', reason: 'Titular ausente', at: expect.any(String) },
      {
        status: 'awaiting-first-access',
        reason: 'Retomada presencial',
        at: expect.any(String),
      },
    ]);
    expect((await reissue(2, randomUUID())).status).toBe(409);
    expect((await reissue(3, randomUUID(), { confirmed: false })).status).toBe(400);

    now += 1000;
    const reissueKey = randomUUID();
    const replaced = await reissue(3, reissueKey);
    expect(replaced.status).toBe(201);
    expect(replaced.headers.etag).toBe('"4"');
    expect(replaced.body.data.temporaryPassword).not.toBe(issuedSecret);
    expect(Date.parse(replaced.body.data.expiresAt)).toBeGreaterThan(
      Date.parse(created.body.data.expiresAt)
    );
    const replacement = { data: replaced.body.data.state, meta: replaced.body.meta };
    expect((await reissue(3, reissueKey)).body).toEqual(replacement);
    expect((await reissue(4, reissueKey)).status).toBe(409);
    expect((await receipt(reissueKey)).body).toEqual({
      data: {
        operation: 'reissue',
        originalStatus: 201,
        original: replacement,
      },
    });
    expect(profiles.profile(id)?.issuance?.hash).toBe(
      createHash('sha256')
        .update(replaced.body.data.temporaryPassword)
        .digest('base64url')
    );
    expect(await application.authUserRepository.find(data.email)).toBeNull();

    const revoked = await http()
      .patch('/api/v1/memberships/' + first.id)
      .set('Authorization', auth(manager))
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"1"')
      .send({ state: 'inactive', reason: 'Atendimento transferido' });
    expect(revoked.status).toBe(200);
    expect((await receipt(reissueKey)).status).toBe(401);
    expect((await reissue(3, reissueKey)).status).toBe(401);

    const expiringKey = randomUUID();
    const expiring = await publish(
      submission('expiration@example.test'),
      expiringKey,
      manager
    );
    expect(expiring.status).toBe(201);
    now = Date.parse(expiring.body.data.expiresAt);
    const renewed = await login('master@example.test', 'master');
    expect(renewed.status).toBe(201);
    const expired = await receipt(expiringKey, renewed.body.accessToken);
    const absent = await receipt(randomUUID(), renewed.body.accessToken);
    expect(expired.status).toBe(404);
    expect(expired.body.error).toEqual({
      ...absent.body.error,
      requestId: expect.any(String),
    });
    const retained = await http()
      .get(assisted + '/' + expiring.body.data.state.id)
      .set('Authorization', auth(renewed.body.accessToken));
    expect(retained.status).toBe(200);
    expect(retained.headers.etag).toBe('"1"');
  });

  it('serializes competing registrations through inactivation, reactivation and reissue without sharing receipts', async () => {
    const data = submission('candidate@example.test');
    const firstKey = randomUUID();
    const first = await publish(data, firstKey);
    expect(first.status).toBe(201);
    const id = first.body.data.state.id;
    const readReceipt = (key: string) =>
      http()
        .get(assisted + '/receipt')
        .set('Authorization', auth(manager))
        .set('Idempotency-Key', key);
    const transitions = [
      { action: 'inactivate', reason: 'Titular ausente' },
      { action: 'reactivate', reason: 'Atendimento retomado' },
    ];
    const profiles = new MemoryAssistedRegistrationStore(application.database);
    const originalReceipt = (await readReceipt(firstKey)).body;
    for (const [index, update] of transitions.entries()) {
      const competingKey = randomUUID();
      const [changed, refused] = await Promise.all([
        http()
          .patch(assisted + '/' + id)
          .set('Authorization', auth(manager))
          .set('If-Match', '"' + (index + 1) + '"')
          .send(update),
        publish({ ...data, profile: { paymentYear: 2000 } }, competingKey),
      ]);
      expect(changed.status).toBe(200);
      expect(refused.status).toBe(409);
      expect((await readReceipt(competingKey)).status).toBe(404);
      expect((await readReceipt(firstKey)).body).toEqual(originalReceipt);
      const current = profiles.profile(id);
      expect(current).toMatchObject({
        id,
        version: index + 2,
        submitted: data,
        issuance: null,
        status: index === 0 ? 'inactive' : 'awaiting-first-access',
      });
      expect(current?.history.map(event => event.reason)).toEqual(
        transitions.slice(0, index + 1).map(event => event.reason)
      );
    }

    const competingKey = randomUUID();
    const [replacement, refused] = await Promise.all([
      http()
        .post(assisted + '/' + id + '/temporary-password-reissues')
        .set('Authorization', auth(manager))
        .set('Idempotency-Key', randomUUID())
        .set('If-Match', '"3"')
        .send({ confirmed: true }),
      publish({ ...data, profile: { paymentYear: 2000 } }, competingKey),
    ]);
    expect(replacement.status).toBe(201);
    expect(refused.status).toBe(409);
    expect((await readReceipt(competingKey)).status).toBe(404);
    expect((await readReceipt(firstKey)).body).toEqual(originalReceipt);
    expect(profiles.profile(id)).toMatchObject({
      id,
      version: 4,
      submitted: data,
      status: 'awaiting-first-access',
      issuance: {
        version: 4,
        hash: createHash('sha256')
          .update(replacement.body.data.temporaryPassword)
          .digest('base64url'),
      },
    });
    expect(profiles.profile(id)?.history.map(event => event.reason)).toEqual(
      transitions.map(event => event.reason)
    );
  });

  it('preserves both pending registrations on an edit collision and invalidates issuance only on a valid change', async () => {
    const first = await publish(submission('first@example.test'));
    const second = await publish(submission('second@example.test'));
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const firstId = first.body.data.state.id;
    const secondId = second.body.data.state.id;
    const profileStore = new MemoryAssistedRegistrationStore(application.database);
    const edit = (data: object) =>
      http()
        .patch(assisted + '/' + firstId)
        .set('Authorization', auth(manager))
        .set('If-Match', '"1"')
        .send({ action: 'edit', submitted: data });
    const before = [profileStore.profile(firstId), profileStore.profile(secondId)];
    const conflict = await edit(submission('second@example.test'));
    expect(conflict.status).toBe(409);
    expect([profileStore.profile(firstId), profileStore.profile(secondId)]).toEqual(
      before
    );
    const permitted = await edit(submission('first@example.test', 1600));
    expect(permitted.status).toBe(200);
    expect(permitted.headers.etag).toBe('"2"');
    expect(permitted.body.data).toEqual(first.body.data.state);
    expect(profileStore.profile(firstId)).toMatchObject({
      issuance: null,
      submitted: { profile: { paymentYear: 1600 } },
    });
    expect(profileStore.profile(secondId)).toEqual(before[1]);
  });

  it.each([
    { password: 'secret' },
    { person: { name: { firstName: 'Ana', id: 'hidden' } } },
    { mode: 'partial', role: 'worker', profile: { salary: { amount: 50 } } },
    { mode: 'complete', role: 'student', profile: { salary: { amount: 50 } } },
    { role: 'master' },
    { person: { birthday: '2025-02-29' } },
    { profile: { paymentYear: 100 } },
  ])('refuses disallowed or invalid draft data %j', async draft => {
    expect((await createDraft(draft)).status).toBe(400);
    expect((await listDrafts()).body.data).toEqual([]);
  });
});
