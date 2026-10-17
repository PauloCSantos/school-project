import request from 'supertest';
import { randomUUID } from 'crypto';
import type { createApplication as Factory } from '@/main/app';
process.env.JWT_SECRET = 'events-test-secret';
process.env.ENVIRONMENT = 'development';
const { createApplication } = require('@/main/app') as {
  createApplication: typeof Factory;
};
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
  const get = (token = master, query: object = {}) =>
    request(server())
      .get('/api/v1/events')
      .set('Authorization', 'Bearer ' + token)
      .query(query);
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
    const r = await request(server())
      .post('/api/v1/people/registrations')
      .set('Authorization', 'Bearer ' + master)
      .set('Idempotency-Key', randomUUID())
      .send({
        mode: 'complete',
        role,
        credential: { email, initialPassword: password },
        person,
        profile,
      });
    expect(r.status).toBe(201);
    return r.body.data;
  };
  beforeEach(async () => {
    now = new Date('2026-10-17T15:00:00Z');
    app = createApplication({ clock: () => now });
    const r = await request(server()).post('/registerTenant').send({
      email: 'master@events.test',
      password,
      role: 'master',
      cnpj: '12345678000111',
    });
    expect(r.status).toBe(201);
    org = r.body.masterId;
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
      members.body.data.find((m: any) => m.role === 'master').personId
    );
    expect((await post({ ...event, creatorId: r.body.data.creatorId })).status).toBe(400);
    expect(
      (await patch(r.body.data.id, { creatorId: r.body.data.creatorId })).status
    ).toBe(400);
    expect((await post()).body.data.id).not.toBe(r.body.data.id);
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
    for (let i = 0; i < 28; i++)
      expect((await post({ ...event, name: 'Evento ' + i })).status).toBe(201);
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
      r.body.data.forEach((e: any) => seen.add(e.id));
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
    const created = await post(event, teacher);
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
    expect((await patch(id, { name: 'Novo papel' }, asWorker)).status).toBe(403);
    const before = await request(server())
      .get('/api/v1/people/' + personId)
      .set('Authorization', 'Bearer ' + master);
    const renamed = await request(server())
      .patch('/api/v1/people/' + personId)
      .set('Content-Type', 'application/merge-patch+json')
      .set('Authorization', 'Bearer ' + master)
      .set('If-Match', '"' + before.body.meta.version + '"')
      .send({ email: 'renamed@events.test' });
    expect(renamed.status).toBe(200);
    const renamedToken = await login('renamed@events.test', 'teacher');
    expect((await patch(id, { name: 'Renomeado' }, renamedToken)).status).toBe(200);
    expect((await post(event, renamedToken)).body.data.creatorId).toBe(personId);
    const list = await request(server())
      .get('/api/v1/memberships')
      .set('Authorization', 'Bearer ' + master);
    const membership = list.body.data.find(
      (m: any) => m.personId === personId && m.role === 'teacher'
    );
    const revoke = await request(server())
      .patch('/api/v1/memberships/' + membership.id)
      .set('Content-Type', 'application/merge-patch+json')
      .set('Authorization', 'Bearer ' + master)
      .set('If-Match', '"' + membership.version + '"')
      .send({ state: 'inactive', reason: 'Inativação para regressão' });
    expect(revoke.status).toBe(200);
    expect((await get(renamedToken)).status).toBe(401);
  });
  it('D-043 replay revalidates active membership and canonical boundaries', async () => {
    const key: string = randomUUID();
    expect((await post(event, teacher, key)).status).toBe(201);
    const memberships = await request(server())
      .get('/api/v1/memberships')
      .set('Authorization', 'Bearer ' + master);
    const member = memberships.body.data.find(
      (m: any) => m.email === 'teacher@events.test'
    );
    const response = await request(server())
      .patch('/api/v1/memberships/' + member.id)
      .set('Content-Type', 'application/merge-patch+json')
      .set('Authorization', 'Bearer ' + master)
      .set('If-Match', '"' + member.version + '"')
      .send({ state: 'inactive', reason: 'Revalidar replay' });
    expect(response.status).toBe(200);
    expect((await post(event, teacher, key)).status).toBe(401);
    expect((await post(event, master, 'short')).status).toBe(400);
    expect((await post({ ...event, occurredOn: 'bad-date' })).status).toBe(400);
    expect((await get(master, { dateFrom: '2027-02-29' })).status).toBe(400);
    expect((await get(master, { 'page[after]': 'a'.repeat(513) })).status).toBe(400);
    expect((await request(server()).get('/api/v1/events')).status).toBe(401);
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
