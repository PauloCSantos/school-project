import { provisionLegacyRole } from '../support/onboarding';
import { EventsService } from '@/modules/event-calendar-management/application/services/events.service';
import { MemoryCalendarEventRepository } from '@/modules/event-calendar-management/infrastructure/repositories/memory-repository/calendar-event.repository';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import request, { type Response } from 'supertest';
import { randomUUID } from 'crypto';
import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import type { createApplication as Factory } from '@/main/app';
process.env.JWT_SECRET = 'events-test-secret';
process.env.ENVIRONMENT = 'development';
let createApplication: typeof Factory;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});
const password = 'Password123!';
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
const event = {
  name: 'Feira',
  occurredOn: '2026-10-17',
  weekday: 'saturday',
  startTime: '00:01',
  type: 'Cultural',
  place: 'Escola',
};
describe('FEAT-009 B1 real app institutional events', () => {
  let app: ReturnType<typeof createApplication>,
    now: Date,
    master: string,
    org: string,
    teacher: string,
    other: string,
    student: string,
    worker: string,
    admin: string;
  const server = () => app.http.getNativeServer();
  const post = (body: object = event, token = master, key: string = randomUUID()) =>
    request(server())
      .post('/api/v1/events')
      .set('Authorization', 'Bearer ' + token)
      .set('Idempotency-Key', key)
      .send(body);
  const replay = (key: string, body: object = event, token = master) =>
    request(server())
      .post('/api/v1/events/creation-receipts')
      .set('Authorization', 'Bearer ' + token)
      .set('Idempotency-Key', key)
      .send(body);
  const receiptError = (response: Response, status: number, code: string) => {
    expect(response.status).toBe(status);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({
      error: {
        code,
        message: expect.any(String),
        requestId: response.headers['x-request-id'],
      },
    });
  };
  const eventStorage = () =>
    structuredClone({
      rows: app.eventRepository.records(org),
      versions: app.database.collection('eventVersions', () => new Map()),
      replays: app.database.collection('eventReplays', () => new Map()),
    });
  const get = (token = master, query: object = {}) =>
    request(server())
      .get('/api/v1/events')
      .set('Authorization', 'Bearer ' + token)
      .query(query);
  const detail = (id: string, token = master) =>
    request(server())
      .get('/api/v1/events/' + id)
      .set('Authorization', 'Bearer ' + token);
  const patch = (id: string, body: object, token = master, version = '"1"') =>
    request(server())
      .patch('/api/v1/events/' + id)
      .set('Content-Type', 'application/merge-patch+json')
      .set('Authorization', 'Bearer ' + token)
      .set('If-Match', version)
      .send(body);
  const login = async (email: string, role: string, organizationId = org) => {
    const r = await request(server())
      .post('/api/v1/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({ email, password, role, organizationId });
    expect(r.status).toBe(201);
    return r.body.accessToken as string;
  };
  const register = async (email: string, role: string) => {
    const profile =
      role === 'student'
        ? { paymentYear: 1200 }
        : role === 'worker'
          ? { salary: { amount: 5000 } }
          : role === 'administrator'
            ? { graduation: 'Matemática', salary: { amount: 5000 } }
            : {
                graduation: 'Matemática',
                academicTitle: 'Mestrado',
                salary: { amount: 5000 },
              };
    const r = await provisionLegacyRole(
      request(server()),
      master,
      {
        mode: 'complete',
        role,
        credential: { email, initialPassword: password },
        person,
        profile,
      },
      randomUUID()
    );
    expect(r.status).toBe(201);
    return r.body.data;
  };
  const registerSchool = async (email: string, cnpj: string) => {
    const r = await request(server()).post('/registerTenant').send({
      email,
      password,
      role: 'master',
      cnpj,
    });
    expect(r.status).toBe(201);
    return r.body.masterId as string;
  };
  beforeEach(async () => {
    now = new Date('2026-10-17T15:00:00Z');
    app = createApplication({ clock: () => now });
    org = await registerSchool('master@events.test', '12345678000111');
    master = await login('master@events.test', 'master');
    for (const [email, role] of [
      ['teacher', 'teacher'],
      ['other', 'teacher'],
      ['student', 'student'],
      ['worker', 'worker'],
      ['admin', 'administrator'],
    ]) {
      await register(email + '@events.test', role);
    }
    teacher = await login('teacher@events.test', 'teacher');
    other = await login('other@events.test', 'teacher');
    student = await login('student@events.test', 'student');
    worker = await login('worker@events.test', 'worker');
    admin = await login('admin@events.test', 'administrator');
  });
  it('AC-FR-013-01 D-043 stable creator including master without profile; canonical author rejected', async () => {
    const r = await post();
    expect(r.status).toBe(201);
    const members = await request(server())
      .get('/api/v1/memberships')
      .set('Authorization', 'Bearer ' + master);
    expect(r.body.data.creatorId).toBe(
      members.body.data.find(
        (m: { role: string; personId: string; email: string }) => m.role === 'master'
      ).personId
    );
    // REGRESSION AC-FR-015-01/04: incomplete master has an explicit missing name.
    expect(r.body.data.creator).toEqual({
      id: r.body.data.creatorId,
      displayName: null,
    });
    expect((await post({ ...event, creatorId: r.body.data.creatorId })).status).toBe(400);
    expect(
      (await patch(r.body.data.id, { creatorId: r.body.data.creatorId })).status
    ).toBe(400);
    expect((await post()).body.data.id).not.toBe(r.body.data.id);
  });
  it('REGRESSION AC-FR-015-01/02/06 creator projection covers writes and authorized reads without exposing the directory', async () => {
    const created = await post(event, teacher);
    expect(created.status).toBe(201);
    const creator = { id: created.body.data.creatorId, displayName: 'Ana Martins' };
    expect(created.body.data.creator).toEqual(creator);
    const updated = await patch(
      created.body.data.id,
      { name: 'Feira atualizada' },
      teacher
    );
    expect(updated.status).toBe(200);
    expect(updated.body.data.creator).toEqual(creator);
    for (const token of [master, admin, teacher, other, student, worker]) {
      const page = await get(token);
      const found = await detail(created.body.data.id, token);
      expect(page.status).toBe(200);
      expect(found.status).toBe(200);
      expect(page.body.data).toEqual([updated.body.data]);
      expect(found.body).toEqual(updated.body);
      expect(Object.keys(found.body.data).sort()).toEqual(
        [
          'creator',
          'creatorId',
          'id',
          'name',
          'occurredOn',
          'place',
          'startTime',
          'state',
          'type',
          'version',
          'weekday',
        ].sort()
      );
      expect(found.headers['cache-control']).toBe('no-store');
      expect(found.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    }
    for (const token of [other, student, worker]) {
      const directory = await request(server())
        .get('/api/v1/people/' + creator.id)
        .set('Authorization', 'Bearer ' + token);
      expect([403, 404]).toContain(directory.status);
    }
    expect((await post({ ...event, creator })).status).toBe(400);
    expect((await patch(created.body.data.id, { creator }, master, '"2"')).status).toBe(
      400
    );
    expect((await detail(created.body.data.id)).body).toEqual(updated.body);
  });
  it('AC-FR-013-02/03 D-045 role and author authority; all roles read institutionally', async () => {
    const r = await post(event, teacher);
    expect(r.status).toBe(201);
    const id = r.body.data.id;
    for (const token of [master, admin, teacher, other, student, worker])
      expect((await get(token)).body.data).toHaveLength(1);
    expect((await patch(id, { name: 'Autoral' }, other)).status).toBe(403);
    expect((await patch(id, { name: 'Autoral' }, teacher)).status).toBe(200);
    for (const token of [student, worker]) {
      expect((await post(event, token)).status).toBe(403);
      expect((await patch(id, { name: 'Recusado' }, token, '"2"')).status).toBe(403);
    }
    expect(
      (
        await request(server())
          .delete('/api/v1/events/' + id)
          .set('Authorization', 'Bearer ' + teacher)
          .set('If-Match', '"2"')
      ).status
    ).toBe(403);
    expect(
      (
        await request(server())
          .delete('/api/v1/events/' + id)
          .set('Authorization', 'Bearer ' + admin)
          .set('If-Match', '"2"')
      ).status
    ).toBe(204);
    expect((await get()).body.data).toHaveLength(0);
  });
  it('D-044 civil yesterday/today/future/leap/impossible/weekday and no ceiling', async () => {
    expect(
      (await post({ ...event, occurredOn: '2026-10-16', weekday: 'friday' })).status
    ).toBe(422);
    expect((await post()).status).toBe(201);
    expect(
      (await post({ ...event, occurredOn: '2026-10-18', weekday: 'sunday' })).status
    ).toBe(201);
    expect(
      (await post({ ...event, occurredOn: '2028-02-29', weekday: 'tuesday' })).status
    ).toBe(201);
    expect(
      (await post({ ...event, occurredOn: '2027-02-29', weekday: 'monday' })).status
    ).toBe(422);
    expect((await post({ ...event, weekday: 'monday' })).status).toBe(422);
    expect(
      (await post({ ...event, occurredOn: '2099-01-01', weekday: 'thursday' })).status
    ).toBe(201);
  });
  it('D-044 past text correction preserves temporal fields; mismatches and stale versions rollback', async () => {
    const r = await post();
    const id = r.body.data.id;
    now = new Date('2026-10-18T03:00:00Z');
    const corrected = await patch(id, { name: 'Corrigido' });
    expect(corrected.status).toBe(200);
    expect(corrected.body.data).toMatchObject({
      occurredOn: event.occurredOn,
      weekday: event.weekday,
      startTime: event.startTime,
      creatorId: r.body.data.creatorId,
    });
    expect((await patch(id, { startTime: '10:00' }, master, '"2"')).status).toBe(422);
    expect((await patch(id, { name: 'Desatualizado' })).status).toBe(409);
    expect(
      (
        await patch(
          id,
          {
            occurredOn: event.occurredOn,
            weekday: event.weekday,
            startTime: event.startTime,
          },
          master,
          '"2"'
        )
      ).status
    ).toBe(200);
  });
  it('D-044 midnight Sao Paulo evaluated after queue; confirmed replay survives date change', async () => {
    now = new Date('2026-10-18T02:59:59Z');
    const key: string = randomUUID();
    const confirmed = await post(event, master, key);
    expect(confirmed.status).toBe(201);
    let release!: () => void;
    let entered!: () => void;
    const ready = new Promise<void>(r => (entered = r));
    const blocker = app.database.write(async () => {
      entered();
      await new Promise<void>(r => (release = r));
    });
    await ready;
    const pending = post(event, master).then(r => r);
    await new Promise(r => setTimeout(r, 20));
    now = new Date('2026-10-18T03:00:00Z');
    release();
    await blocker;
    expect((await pending).status).toBe(422);
    expect((await post({ ...event }, master, key)).body).toEqual(confirmed.body);
    expect((await post({ ...event, name: 'Divergente' }, master, key)).status).toBe(409);
  });
  it('tenant-safe detail and bounded cursor with >25 records and inclusive filters', async () => {
    // REGRESSION AC-FR-015-04/05: homonyms retain their own IDs on every page.
    const expectedCreators = new Map<string, string>();
    for (let i = 0; i < 28; i++) {
      const created = await post(
        { ...event, name: 'Evento ' + i },
        i % 2 ? teacher : other
      );
      expect(created.status).toBe(201);
      expectedCreators.set(created.body.data.id, created.body.data.creatorId);
    }
    expect(new Set(expectedCreators.values()).size).toBe(2);
    const future = await post({ ...event, occurredOn: '2026-10-18', weekday: 'sunday' });
    expect(future.status).toBe(201);
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const r = await get(teacher, {
        dateFrom: event.occurredOn,
        dateTo: event.occurredOn,
        'page[size]': '7',
        ...(cursor ? { 'page[after]': cursor } : {}),
      });
      expect(r.status).toBe(200);
      r.body.data.forEach((e: { id: string; creatorId: string; creator: unknown }) => {
        expect(seen.has(e.id)).toBe(false);
        expect(e.creatorId).toBe(expectedCreators.get(e.id));
        expect(e.creator).toEqual({ id: e.creatorId, displayName: 'Ana Martins' });
        seen.add(e.id);
      });
      cursor = r.body.page.next;
    } while (cursor);
    expect(seen.size).toBe(28);
    const page = await get(master, { 'page[size]': '7' });
    expect(
      (await get(teacher, { 'page[size]': '7', 'page[after]': page.body.page.next }))
        .status
    ).toBe(400);
    expect(
      (await get(master, { dateFrom: '2026-10-18', dateTo: '2026-10-17' })).status
    ).toBe(422);
    const tenant = await request(server()).post('/registerTenant').send({
      email: 'second@events.test',
      password,
      role: 'master',
      cnpj: '98765432000199',
    });
    const outside = await login('second@events.test', 'master', tenant.body.masterId);
    expect((await get(outside)).body.data).toEqual([]);
    expect(
      (
        await request(server())
          .get('/api/v1/events/' + future.body.data.id)
          .set('Authorization', 'Bearer ' + outside)
      ).status
    ).toBe(404);
    expect((await patch(future.body.data.id, { name: 'Ataque' }, outside)).status).toBe(
      404
    );
    const outsideCreated = await post(event, outside);
    expect(outsideCreated.status).toBe(201);
    expect((await detail(outsideCreated.body.data.id, student)).status).toBe(404);
    const ownPage = await get(master, { 'page[size]': '100' });
    expect(ownPage.body.data).toHaveLength(29);
    expect(
      ownPage.body.data.some(
        (row: { id: string }) => row.id === outsideCreated.body.data.id
      )
    ).toBe(false);
  });
  it('D-043 legacy bridge matches canonical identity and shares records, refuses transfer', async () => {
    const canonical = await post(event, teacher);
    const creator = canonical.body.data.creatorId;
    const legacy = {
      creator,
      name: event.name,
      date: event.occurredOn,
      day: 'sat',
      hour: event.startTime,
      type: event.type,
      place: event.place,
    };
    const r = await request(server())
      .post('/event')
      .set('Authorization', 'Bearer ' + teacher)
      .send(legacy);
    expect(r.status).toBe(201);
    expect(r.body.creator).toBe(creator);
    expect((await get()).body.data).toHaveLength(2);
    const legacyHeaders = { Authorization: 'Bearer ' + teacher };
    const legacyDetail = await request(server())
      .get('/event/' + r.body.id)
      .set(legacyHeaders);
    expect(legacyDetail.status).toBe(200);
    expect(legacyDetail.body).toEqual(r.body);
    const legacyList = await request(server())
      .get('/events')
      .set(legacyHeaders)
      .query({ quantity: 1, offset: 1 });
    expect(legacyList.status).toBe(200);
    expect(legacyList.body).toHaveLength(1);
    const updated = await request(server())
      .patch('/event')
      .set(legacyHeaders)
      .send({ id: r.body.id, name: 'Bridge atualizado' });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      id: r.body.id,
      creator,
      name: 'Bridge atualizado',
    });
    expect((await detail(r.body.id)).body.data).toMatchObject({
      name: 'Bridge atualizado',
      version: 2,
      creatorId: creator,
    });
    const forbiddenDelete = await request(server())
      .delete('/event/' + r.body.id)
      .set(legacyHeaders);
    expect(forbiddenDelete.status).toBe(403);
    const removed = await request(server())
      .delete('/event/' + r.body.id)
      .set('Authorization', 'Bearer ' + master);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ message: 'Operation completed successfully' });
    expect((await detail(r.body.id)).body.data).toMatchObject({
      state: 'inactive',
      version: 3,
      creatorId: creator,
    });
    expect(
      (
        await request(server())
          .post('/event')
          .set('Authorization', 'Bearer ' + other)
          .send(legacy)
      ).status
    ).toBe(403);
    expect(
      (
        await request(server())
          .patch('/event')
          .set('Authorization', 'Bearer ' + master)
          .send({ id: r.body.id, creator: randomUUID(), name: 'Transferido' })
      ).status
    ).toBe(403);
  });
  it('D-043/D-045 rename and another current role preserve person identity without granting author authority', async () => {
    const key = randomUUID();
    const created = await post(event, teacher, key);
    const id = created.body.data.id,
      personId = created.body.data.creatorId;
    const extra = await request(server())
      .post('/api/v1/people/registrations')
      .set('Authorization', 'Bearer ' + master)
      .set('Idempotency-Key', randomUUID())
      .send({
        mode: 'complete',
        role: 'worker',
        credential: { email: 'teacher@events.test' },
        person,
        profile: { salary: { amount: 5000 } },
      });
    expect(extra.status).toBe(201);
    expect(extra.body.data.personId).toBe(personId);
    const asWorker = await login('teacher@events.test', 'worker');
    const beforeRoleCheck = eventStorage();
    receiptError(await replay(key, event, asWorker), 404, 'EVENT_REPLAY_UNAVAILABLE');
    expect(eventStorage()).toEqual(beforeRoleCheck);
    expect((await patch(id, { name: 'Novo papel' }, asWorker)).status).toBe(403);
    const before = await request(server())
      .get('/api/v1/people/' + personId)
      .set('Authorization', 'Bearer ' + master);
    const renamed = await request(server())
      .patch('/api/v1/people/' + personId)
      .set('Content-Type', 'application/merge-patch+json')
      .set('Authorization', 'Bearer ' + master)
      .set('If-Match', '"' + before.body.meta.version + '"')
      .send({
        email: 'renamed@events.test',
        name: { firstName: 'Ána' + 'm'.repeat(40), lastName: 'Ávila' + 's'.repeat(40) },
      });
    expect(renamed.status).toBe(200);
    const renamedCreator = { id: personId, displayName: renamed.body.data.name.fullName };
    expect((await detail(id, student)).body.data.creator).toEqual(renamedCreator);
    expect((await get(worker)).body.data[0].creator).toEqual(renamedCreator);
    const renamedToken = await login('renamed@events.test', 'teacher');
    const updated = await patch(id, { name: 'Renomeado' }, renamedToken);
    expect(updated.status).toBe(200);
    expect(updated.body.data.creator).toEqual(renamedCreator);
    const next = await post(event, renamedToken);
    expect(next.body.data.creatorId).toBe(personId);
    expect(next.body.data.creator).toEqual(renamedCreator);
    const list = await request(server())
      .get('/api/v1/memberships')
      .set('Authorization', 'Bearer ' + master);
    const membership = list.body.data.find(
      (m: { role: string; personId: string; email: string }) =>
        m.personId === personId && m.role === 'teacher'
    );
    const revoke = await request(server())
      .patch('/api/v1/memberships/' + membership.id)
      .set('Content-Type', 'application/merge-patch+json')
      .set('Authorization', 'Bearer ' + master)
      .set('If-Match', '"' + membership.version + '"')
      .send({ state: 'inactive', reason: 'Inativação para regressão' });
    expect(revoke.status).toBe(200);
    expect((await get(renamedToken)).status).toBe(401);
    // REGRESSION AC-FR-015-04: historical creator remains readable after revocation.
    expect((await detail(id, student)).body.data.creator).toEqual(renamedCreator);
  });
  it('EDGE CASES AC-FR-015-04 missing creator name preserves the authorized historical event', async () => {
    const created = await post(event, teacher);
    const id = created.body.data.id;
    const unusualName = '<script> & D’Ávila ' + 'Nome'.repeat(45);
    await app.database.write(async () => {
      const people = app.database.collection<Map<string, { name: { fullName: string } }>>(
        'people',
        () => new Map()
      );
      const stored = people.get(created.body.data.creatorId)!;
      people.set(created.body.data.creatorId, {
        ...stored,
        name: { ...stored.name, fullName: unusualName },
      });
    });
    expect((await detail(id, student)).body.data.creator).toEqual({
      id: created.body.data.creatorId,
      displayName: unusualName,
    });
    // Controlled external storage boundary: historical relation with no person record.
    await app.database.write(async () => {
      app.database
        .collection<Map<string, unknown>>('people', () => new Map())
        .delete(created.body.data.creatorId);
    });
    const expected = { id: created.body.data.creatorId, displayName: null };
    expect((await detail(id, student)).body.data).toEqual({
      ...created.body.data,
      creator: expected,
    });
    expect((await get(worker)).body.data).toEqual([
      { ...created.body.data, creator: expected },
    ]);
    expect((await patch(id, { place: 'Auditório' })).body.data.creator).toEqual(expected);
  });
  it('REGRESSION AC-FR-015-02 resolver runs only for the authorized page and failures stay distinct from missing names', async () => {
    const created = await post(event, teacher);
    const second = await post(event, teacher);
    const failedKey = randomUUID();
    const resolve = jest.spyOn(
      PeopleReferencesService.prototype,
      'authorizedEventCreatorDisplays'
    );
    try {
      const page = await get(student, { 'page[size]': '1' });
      expect(page.status).toBe(200);
      expect(page.body.data).toHaveLength(1);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(resolve).toHaveBeenLastCalledWith(
        expect.objectContaining({ masterId: org, role: 'student' }),
        [created.body.data.creatorId]
      );
      resolve.mockClear();
      expect((await detail(randomUUID(), student)).status).toBe(404);
      expect(resolve).not.toHaveBeenCalled();
      resolve.mockImplementation(async () => {
        throw new Error('Private resolver failure');
      });
      const failed = await detail(second.body.data.id, student);
      expect(failed.status).toBe(500);
      expect(failed.body.error.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(failed.body)).not.toContain('Private resolver failure');
      expect(failed.body).not.toHaveProperty('data');
      const previous = app.eventRepository.records(org);
      expect((await post(event, master, failedKey)).status).toBe(500);
      expect(
        (await patch(created.body.data.id, { name: 'Falha na projeção' })).status
      ).toBe(500);
      expect(app.eventRepository.records(org)).toEqual(previous);
      expect(app.eventRepository.version(org, created.body.data.id)).toBe(1);
    } finally {
      resolve.mockRestore();
    }
    expect((await post(event, master, failedKey)).status).toBe(201);
  });
  it('FEAT-022 AC-002 returns the original representation through civil-date change, edits and inactivation', async () => {
    const key = randomUUID();
    const created = await post(event, teacher, key);
    expect(created.status).toBe(201);

    now = new Date('2026-10-18T03:00:00Z');
    const id = created.body.data.id;
    const edited = await patch(id, { name: 'Nome atualizado' }, teacher);
    expect(edited.status).toBe(200);
    const { name, ...otherFields } = event;
    const original = { ...otherFields, name };
    const editedStorage = eventStorage();
    expect((await replay(key, original, teacher)).body).toEqual(created.body);
    expect(eventStorage()).toEqual(editedStorage);

    const deactivated = await request(server())
      .delete('/api/v1/events/' + id)
      .set('Authorization', 'Bearer ' + admin)
      .set('If-Match', '"2"');
    expect(deactivated.status).toBe(204);
    const inactiveStorage = eventStorage();
    const retained = await replay(key, original, teacher);
    expect(retained.status).toBe(200);
    expect(retained.headers['cache-control']).toBe('no-store');
    expect(retained.body).toEqual(created.body);
    const observed = await detail(id, teacher);
    expect(observed.status).toBe(200);
    expect(observed.body.data).toMatchObject({
      id,
      name: 'Nome atualizado',
      state: 'inactive',
      version: 3,
    });
    expect((await get()).body.data).toEqual([]);
    expect(eventStorage()).toEqual(inactiveStorage);
  });
  it('FEAT-022 AC-002 honors the 24-hour boundary and never renews the receipt', async () => {
    const key = randomUUID();
    const started = now.getTime();
    const created = await post(event, master, key);
    expect(created.status).toBe(201);
    const before = eventStorage();

    now = new Date(started + 24 * 60 * 60 * 1000 - 1);
    expect((await replay(key)).body).toEqual(created.body);
    expect(eventStorage()).toEqual(before);
    now = new Date(now.getTime() + 1);
    receiptError(await replay(key), 404, 'EVENT_REPLAY_UNAVAILABLE');
    receiptError(
      await replay(key, { ...event, name: 'Divergente' }),
      404,
      'EVENT_REPLAY_UNAVAILABLE'
    );
    expect(eventStorage()).toEqual(before);
  });
  it('FEAT-022 AC-002 discloses a key conflict only to the authorized origin', async () => {
    const key = randomUUID();
    const created = await post(event, teacher, key);
    expect(created.status).toBe(201);
    const changed = { ...event, name: 'Divergente' };
    const before = eventStorage();

    receiptError(await replay(key, changed, teacher), 409, 'IDEMPOTENCY_CONFLICT');
    for (const token of [other, admin]) {
      for (const body of [event, changed]) {
        receiptError(await replay(key, body, token), 404, 'EVENT_REPLAY_UNAVAILABLE');
      }
    }
    expect(eventStorage()).toEqual(before);
  });
  it('FEAT-022 AC-002 scopes the receipt to its school even for the same person and role', async () => {
    const key = randomUUID();
    const created = await post(event, master, key);
    expect(created.status).toBe(201);
    const secondOrg = await registerSchool('master@events.test', '98765432000199');
    const secondSession = await login('master@events.test', 'master', secondOrg);
    const second = await post(event, secondSession);
    expect(second.status).toBe(201);
    expect(second.body.data.creatorId).toBe(created.body.data.creatorId);

    const before = eventStorage();
    receiptError(
      await replay(key, event, secondSession),
      404,
      'EVENT_REPLAY_UNAVAILABLE'
    );
    receiptError(
      await replay(key, { ...event, name: 'Divergente' }, secondSession),
      404,
      'EVENT_REPLAY_UNAVAILABLE'
    );
    expect((await detail(second.body.data.id, secondSession)).body).toEqual(second.body);
    expect((await detail(created.body.data.id)).body).toEqual(created.body);
    expect(eventStorage()).toEqual(before);
  });
  it('FEAT-022 AC-002 validates malformed receipt requests without initializing storage on lookup', async () => {
    const collection = app.database.collection.bind(app.database);
    let initialized = false;
    const observed = jest
      .spyOn(app.database, 'collection')
      .mockImplementation((name, init) =>
        collection(name, () => {
          initialized ||= name === 'eventReplays';
          return init();
        })
      );
    try {
      const write = jest.spyOn(app.database, 'write');
      try {
        receiptError(await replay(randomUUID()), 404, 'EVENT_REPLAY_UNAVAILABLE');
        receiptError(await replay('short'), 400, 'BAD_REQUEST');
        receiptError(
          await replay(randomUUID(), { ...event, occurredOn: '2027-02-29' }),
          400,
          'BAD_REQUEST'
        );
        expect(write).not.toHaveBeenCalled();
      } finally {
        write.mockRestore();
      }
      expect(initialized).toBe(false);
    } finally {
      observed.mockRestore();
    }
    receiptError(
      await post({ ...event, occurredOn: '2027-02-29' }),
      422,
      'INVALID_EVENT_DATE'
    );
    expect((await get()).body.data).toEqual([]);
    expect(eventStorage().replays.size).toBe(0);
  });
  it('FEAT-022 AC-002 treats a lost receipt as unavailable despite the current event', async () => {
    const key = randomUUID();
    const created = await post(event, teacher, key);
    expect(created.status).toBe(201);
    await app.database.write(async () => {
      app.database.collection('eventReplays', () => new Map()).clear();
    });
    const before = eventStorage();
    receiptError(await replay(key, event, teacher), 404, 'EVENT_REPLAY_UNAVAILABLE');
    expect((await detail(created.body.data.id, teacher)).body).toEqual(created.body);
    expect(eventStorage()).toEqual(before);
  });
  it('FEAT-022 AC-002 leaves a previous process receipt unavailable after fresh startup', async () => {
    const key = randomUUID();
    const created = await post(event, master, key);
    expect(created.status).toBe(201);
    expect((await replay(key)).body).toEqual(created.body);

    app = createApplication({ clock: () => now });
    org = await registerSchool('master@events.test', '12345678000111');
    master = await login('master@events.test', 'master');
    const before = eventStorage();
    receiptError(await replay(key), 404, 'EVENT_REPLAY_UNAVAILABLE');
    expect(eventStorage()).toEqual(before);
    expect(before.rows).toHaveLength(0);
  });
  it('FEAT-022 AC-002 sees only the committed event and receipt in a creation race', async () => {
    let entered!: () => void;
    let release!: () => void;
    const ready = new Promise<void>(resolve => {
      entered = resolve;
    });
    const paused = new Promise<void>(resolve => {
      release = resolve;
    });
    const original = MemoryCalendarEventRepository.prototype.saveReplay;
    const save = jest.spyOn(MemoryCalendarEventRepository.prototype, 'saveReplay');
    save.mockImplementationOnce(async function (
      this: MemoryCalendarEventRepository,
      key,
      result
    ) {
      await original.call(this, key, result);
      entered();
      await paused;
    });
    const before = eventStorage();
    const key = randomUUID();
    const pending = post(event, master, key).then(response => response);
    try {
      await Promise.race([
        ready,
        pending.then(() => {
          throw new Error('Creation completed before the receipt was staged.');
        }),
      ]);
      receiptError(
        await replay(key).timeout({ deadline: 2000 }),
        404,
        'EVENT_REPLAY_UNAVAILABLE'
      );
      expect(eventStorage()).toEqual(before);
    } finally {
      release();
      await pending;
      save.mockRestore();
    }
    const created = await pending;
    expect(created.status).toBe(201);
    const after = eventStorage();
    expect(after.rows).toHaveLength(1);
    expect(after.replays.size).toBe(1);
    const recovered = await replay(key);
    expect(recovered.status).toBe(200);
    expect(recovered.body).toEqual(created.body);
    expect(eventStorage()).toEqual(after);
  });
  it('D-043 replay revalidates active membership and canonical boundaries', async () => {
    const key: string = randomUUID();
    expect((await post(event, teacher, key)).status).toBe(201);
    const memberships = await request(server())
      .get('/api/v1/memberships')
      .set('Authorization', 'Bearer ' + master);
    const member = memberships.body.data.find(
      (m: { role: string; personId: string; email: string }) =>
        m.email === 'teacher@events.test'
    );
    const response = await request(server())
      .patch('/api/v1/memberships/' + member.id)
      .set('Content-Type', 'application/merge-patch+json')
      .set('Authorization', 'Bearer ' + master)
      .set('If-Match', '"' + member.version + '"')
      .send({ state: 'inactive', reason: 'Revalidar replay' });
    expect(response.status).toBe(200);
    expect((await post(event, teacher, key)).status).toBe(401);
    const beforeRevokedCheck = eventStorage();
    receiptError(await replay(key, event, teacher), 401, 'UNAUTHORIZED');
    receiptError(
      await replay(key, { ...event, name: 'Divergente' }, teacher),
      401,
      'UNAUTHORIZED'
    );
    expect(eventStorage()).toEqual(beforeRevokedCheck);
    expect((await post(event, master, 'short')).status).toBe(400);
    expect((await post({ ...event, occurredOn: 'bad-date' })).status).toBe(400);
    expect((await get(master, { dateFrom: '2027-02-29' })).status).toBe(400);
    expect((await get(master, { 'page[after]': 'a'.repeat(513) })).status).toBe(400);
    expect((await request(server()).get('/api/v1/events')).status).toBe(401);
  });
  it('REGRESSION AC-FR-013-03 malformed EventId is 400 while absent UUID is a safe 404 without mutation', async () => {
    const created = await post();
    const previous = app.eventRepository.records(org);
    for (const [id, status] of [
      ['invalid-event-id', 400],
      [randomUUID(), 404],
    ] as const) {
      expect((await detail(id)).status).toBe(status);
      expect((await patch(id, { name: 'Recusado' })).status).toBe(status);
      expect(
        (
          await request(server())
            .delete('/api/v1/events/' + id)
            .set('Authorization', 'Bearer ' + master)
            .set('If-Match', '"1"')
        ).status
      ).toBe(status);
    }
    expect(app.eventRepository.records(org)).toEqual(previous);
    expect((await detail(created.body.data.id)).body).toEqual(created.body);
    expect((await request(server()).get('/api/v1/events/invalid-event-id')).status).toBe(
      401
    );
  });
  it.each(['post', 'patch'] as const)(
    'REGRESSION AC-FR-013-03/NFR-004 malformed JSON in %s returns a safe canonical envelope without mutation',
    async method => {
      const created = await post();
      const previous = app.eventRepository.records(org);
      const response = await request(server())
        [method](
          '/api/v1/events' + (method === 'patch' ? '/' + created.body.data.id : '')
        )
        .set('Authorization', 'Bearer ' + master)
        .set(
          'Content-Type',
          method === 'patch' ? 'application/merge-patch+json' : 'application/json'
        )
        .set('If-Match', '"1"')
        .set('Idempotency-Key', randomUUID())
        .send('{"name":');
      expect(response.status).toBe(400);
      expect(response.headers['content-type']).toContain('application/json');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-request-id']).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      );
      expect(response.body).toEqual({
        error: {
          code: 'BAD_REQUEST',
          message: 'Pedido inválido.',
          requestId: response.headers['x-request-id'],
        },
      });
      expect(response.text).not.toMatch(
        /stack|SyntaxError|node_modules|<html|at\s+\S+\s*\(/i
      );
      expect(app.eventRepository.records(org)).toEqual(previous);
      expect(app.eventRepository.version(org, created.body.data.id)).toBe(1);
      expect((await detail(created.body.data.id)).body).toEqual(created.body);
    }
  );
  it('EDGE CASES D-043 projection is tenant-filtered before lookup and shares the event read snapshot', async () => {
    const created = await post(event, teacher);
    const root = await request(server()).post('/registerTenant').send({
      email: 'outside@events.test',
      password,
      role: 'master',
      cnpj: '98765432000199',
    });
    const outside = await login('outside@events.test', 'master', root.body.masterId);
    const resolve = jest.spyOn(
      PeopleReferencesService.prototype,
      'authorizedEventCreatorDisplays'
    );
    try {
      expect((await detail(created.body.data.id, outside)).status).toBe(404);
      expect(resolve).not.toHaveBeenCalled();
      expect((await get(outside)).body.data).toEqual([]);
      expect(resolve).toHaveBeenLastCalledWith(
        expect.objectContaining({ masterId: root.body.masterId }),
        []
      );
    } finally {
      resolve.mockRestore();
    }

    const references = new PeopleReferencesService(
      new MemoryPeopleReferencesRepository(app.database),
      app.unitOfWork
    );
    const service = new EventsService(
      app.unitOfWork,
      new MemoryCalendarEventRepository(app.eventRepository, app.database),
      app.peopleFacade,
      new PoliciesService(),
      () => now,
      references
    );
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>(done => {
      entered = done;
    });
    const paused = new Promise<void>(done => {
      release = done;
    });
    const original = references.authorizedEventCreatorDisplays.bind(references);
    const projection = jest
      .spyOn(references, 'authorizedEventCreatorDisplays')
      .mockImplementationOnce(async (context, ids) => {
        entered();
        await paused;
        return original(context, ids);
      });
    try {
      const reading = service.get(student, created.body.data.id);
      await ready;
      await app.database.write(async () => {
        const record = app.eventRepository
          .records(org)
          .find(row => row.id === created.body.data.id)!;
        app.eventRepository.saveRecord(org, { ...record, name: 'Nova raiz' });
        const people = app.database.collection<
          Map<string, { name: { fullName: string } }>
        >('people', () => new Map());
        const person = people.get(created.body.data.creatorId)!;
        people.set(created.body.data.creatorId, {
          ...person,
          name: { ...person.name, fullName: 'Nome novo' },
        });
      });
      release();
      expect(await reading).toEqual(created.body);
      expect((await service.get(student, created.body.data.id)).data).toMatchObject({
        name: 'Nova raiz',
        version: 2,
        creator: { id: created.body.data.creatorId, displayName: 'Nome novo' },
      });
    } finally {
      release();
      projection.mockRestore();
    }
  });
  it('EDGE CASES NFR-004 unexpected authorization failure stays a safe technical failure without mutation', async () => {
    const created = await post();
    const previous = app.eventRepository.records(org);
    const verify = jest
      .spyOn(PoliciesService.prototype, 'verifyPolicies')
      .mockRejectedValue(new Error('Private policy failure'));
    try {
      const response = await patch(created.body.data.id, { name: 'Recusado' });
      expect(response.status).toBe(500);
      expect(response.body.error.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(response.body)).not.toContain('Private policy failure');
      expect(app.eventRepository.records(org)).toEqual(previous);
      expect(app.eventRepository.version(org, created.body.data.id)).toBe(1);
    } finally {
      verify.mockRestore();
    }
  });
  it('failed publication leaves event and versions untouched', async () => {
    const r = await post();
    const previous = app.eventRepository.records(org);
    const write = jest.spyOn(app.eventRepository, 'saveRecord');
    const original = write.getMockImplementation();
    write.mockImplementationOnce((tenant, record) => {
      app.database
        .collection<Map<string, Map<string, unknown>>>('events', () => new Map())
        .get(tenant)!
        .set(record.id, record);
      throw new Error('Before publication');
    });
    expect((await patch(r.body.data.id, { name: 'Failure' })).status).toBe(500);
    expect(app.eventRepository.records(org)).toEqual(previous);
    expect(app.eventRepository.version(org, r.body.data.id)).toBe(1);
    write.mockRestore();
    void original;
  });
});
