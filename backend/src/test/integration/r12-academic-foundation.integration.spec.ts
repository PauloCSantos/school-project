import { provisionLegacyRole } from '../support/onboarding';
import { randomUUID } from 'crypto';
import request from 'supertest';
import {
  AcademicDecimal,
  AcademicRatio,
} from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import { AcademicReceiptCommand } from '@/modules/@shared/application/operation-receipts';
import { ErrorKindEnum, RoleUsersEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import { ExpressAdapter } from '@/modules/@shared/infraestructure/http/express.adapter';
import { linkedAcademicDecimal } from '@/modules/@shared/infraestructure/http/json-number-lexemes';
import { TokenData } from '@/modules/@shared/type/sharedTypes';

process.env.JWT_SECRET = 'academic-foundation-test-secret';
process.env.ENVIRONMENT = 'development';

let createApplication: typeof import('@/main/app').createApplication;
beforeAll(async () => {
  ({ createApplication } = await import('@/main/app'));
});

const base = '/api/v1';
const receiptsPath = base + '/operation-receipts';
const origin = 'http://localhost:4200';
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
const operator = 'teacher@academic.example.test';
const other = 'other-teacher@academic.example.test';

const decimal = (value: string) => AcademicDecimal.parse(value);

describe('R1.2 B01 exact academic values at the HTTP boundary', () => {
  const probePath = base + '/grades/foundation-probe';
  const adapter = new ExpressAdapter();
  adapter.post(
    probePath,
    async ({ body, jsonNumberLexemes }) => {
      const path = '/score';
      try {
        const exact = linkedAcademicDecimal(body.score, path, jsonNumberLexemes);
        return {
          statusCode: 200,
          body: {
            type: typeof body.score,
            token: jsonNumberLexemes?.get(path),
            exact,
            published: decimal(exact).publish(),
            entries: Array.from(jsonNumberLexemes ?? []),
          },
        };
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        return { statusCode: 422, body: { error: { code: error.code } } };
      }
    },
    []
  );

  const send = (body: string, mediaType = 'application/json') =>
    request(adapter.getNativeServer())
      .post(probePath)
      .set('Content-Type', mediaType)
      .send(body);

  it('preserves the exact numeric lexeme and existing number type before publication', async () => {
    const raw =
      '{"score":999999999999.894999999999,"items":[{"score":0.123456789012}],"text":"{ \\"score\\": 7 }"}';
    for (const mediaType of ['application/json', 'application/merge-patch+json']) {
      const response = await send(raw, mediaType).expect(200);
      expect(response.body).toEqual({
        type: 'number',
        token: '999999999999.894999999999',
        exact: '999999999999.894999999999',
        published: '999999999999.89',
        entries: expect.arrayContaining([
          ['/score', '999999999999.894999999999'],
          ['/items/0/score', '0.123456789012'],
        ]),
      });
      expect(response.body.entries).toHaveLength(2);
    }
    const quoted = await send('{"score":"999999999999.894999999999"}').expect(200);
    expect(quoted.body).toEqual({
      type: 'string',
      exact: '999999999999.894999999999',
      published: '999999999999.89',
      entries: [],
    });
  });

  it('matches Express charset and BOM decoding and retains explicit numeric zero', async () => {
    await send('\ufeff{"score":0}')
      .expect(200)
      .expect(response => {
        expect(response.body).toMatchObject({
          type: 'number',
          token: '0',
          published: '0.00',
        });
      });
    const utf16 = Buffer.from('\ufeff{"score":0.895}', 'utf16le');
    const transfer = request(adapter.getNativeServer())
      .post(probePath)
      .set('Content-Type', 'application/json; charset=utf-16le')
      .set('Content-Length', String(utf16.length));
    transfer.write(utf16);
    const response = await transfer.expect(200);
    expect(response.body).toMatchObject({ token: '0.895', published: '0.90' });
  });

  it('rejects unrepresentable linked decimals and ignores metadata supplied by the payload', async () => {
    for (const raw of [
      '{"score":0.1234567890123}',
      '{"score":1000000000000}',
      '{"score":-0}',
      '{"score":1e0}',
      '{"score":" 0.9"}',
      '{"score":"1e0"}',
      '{"score":false,"jsonNumberLexemes":{"/score":"0.9"}}',
    ]) {
      await send(raw).expect(422, { error: { code: 'DECIMAL_RANGE' } });
    }
    expect(() => linkedAcademicDecimal(0.9, '/score')).toThrow(
      expect.objectContaining({ code: 'DECIMAL_RANGE' })
    );
  });

  it('keeps malformed JSON and the configured body limit on the existing error path', async () => {
    for (const raw of [
      '{"score":1,}',
      '{"score":1,"padding":"' + 'a'.repeat(102400) + '"}',
    ]) {
      await send(raw)
        .expect(400)
        .expect(response => {
          expect(response.body.error).toMatchObject({ code: 'BAD_REQUEST' });
        });
    }
  });

  it('rounds only published values and uses the visible percentage for historical minima', () => {
    for (const [source, output] of [
      ['0.891', '0.89'],
      ['0.892', '0.89'],
      ['0.893', '0.89'],
      ['0.894', '0.89'],
      ['0.895', '0.90'],
      ['0.896', '0.90'],
      ['0.897', '0.90'],
      ['0.898', '0.90'],
      ['0.899', '0.90'],
      ['9.995', '10.00'],
    ]) {
      expect(decimal(source).publish().toString()).toBe(output);
    }
    const publishedNotes = ['0.894', '0.895', '0.895']
      .map(value => decimal(value).publish().toRatio())
      .reduce((total, note) => total.add(note));
    expect(publishedNotes.publish().toString()).toBe('2.69');

    const percentage = AcademicRatio.fromFraction(2n, 3n).multiply(
      decimal('100').toRatio()
    );
    expect(percentage.publish().toString()).toBe('66.67');
    expect(percentage.publish().compare(decimal('66.67'))).toBe(0);
    expect(percentage.compare(decimal('66.67').toRatio())).toBe(-1);
  });
});

describe('R1.2 B01 academic receipts in the real application', () => {
  let app: ReturnType<typeof createApplication>;
  let organizationId: string;
  let context: TokenData;
  let access: string;
  let foreignAccess: string;
  let evaluationId: string;
  let lessonId: string;
  let anotherTeacherId: string;
  let now: number;
  let snapshot: Awaited<ReturnType<AcademicReceiptCommand['apply']>>['result'];

  const server = () => app.http.getNativeServer();
  const post = (path: string, body: object, bearer: string) =>
    request(server())
      .post(base + path)
      .set('Authorization', 'Bearer ' + bearer)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const login = async (email: string, role: string, organization = organizationId) => {
    const response = await request(server())
      .post(base + '/auth/sessions')
      .set('Origin', origin)
      .send({ email, password, role, organizationId: organization })
      .expect(201);
    return response.body.accessToken as string;
  };
  const lookup = (address: AcademicReceiptCommand['address'], bearer = access) =>
    request(server())
      .get(receiptsPath)
      .set('Authorization', 'Bearer ' + bearer)
      .set('Idempotency-Key', address.key)
      .query({ method: address.method, path: address.path });
  const byId = (receiptId: string, bearer = access) =>
    request(server())
      .get(receiptsPath + '/' + receiptId)
      .set('Authorization', 'Bearer ' + bearer);

  const authorize = async (actor: TokenData, ids: readonly string[]) => {
    const visible = await app.academicRoutine.listEvaluations(actor);
    if (ids.some(id => !visible.some(result => result.id === id))) {
      throw new AppError(
        ErrorKindEnum.NOT_FOUND,
        'NOT_FOUND',
        'Avaliação não encontrada.'
      );
    }
  };
  const command = (): AcademicReceiptCommand => ({
    address: {
      key: randomUUID(),
      method: 'PATCH',
      path: base + '/evaluations/' + evaluationId,
    },
    operationId: 'fixtureEvaluationWrite',
    payload: { type: 'Prova revisada', maxScore: '9.50' },
    preconditions: { ifMatch: '"1"' },
    authorize: actor => authorize(actor, [evaluationId]),
    apply: async () => {
      const repository = app.evaluationRepository;
      if (repository.version(organizationId, evaluationId) !== 1)
        throw new AppError(
          ErrorKindEnum.CONFLICT,
          'VERSION_CONFLICT',
          'Versão obsoleta.'
        );
      const evaluation = (await repository.find(organizationId, evaluationId))!;
      evaluation.value = 9.5;
      evaluation.type = 'Prova revisada';
      await repository.update(organizationId, evaluation);
      return {
        resourceIds: [evaluationId],
        result: {
          ...snapshot,
          type: evaluation.type,
          maxScore: evaluation.value,
          exactMaxScore: '9.50',
        },
      };
    },
  });

  beforeEach(async () => {
    now = Date.parse('2026-11-25T12:00:00Z');
    app = createApplication({ clock: () => new Date(now) });
    const email = 'master@academic.example.test';
    const registration = await request(server())
      .post('/registerTenant')
      .send({ email, password, role: 'master', cnpj: '12345678000111' })
      .expect(201);
    organizationId = registration.body.masterId;
    const master = await login(email, 'master');
    const teacherIds: string[] = [];
    for (const teacher of [operator, other]) {
      const response = await provisionLegacyRole(
        request(server()),
        master,
        {
          mode: 'complete',
          role: 'teacher',
          credential: { email: teacher, initialPassword: password },
          person,
          profile: {
            graduation: 'Matemática',
            academicTitle: 'Mestrado',
            salary: { amount: 5000 },
          },
        },
        randomUUID()
      );
      expect(response.status).toBe(201);
      teacherIds.push(response.body.data.profileId);
    }
    const [teacherId, otherTeacher] = teacherIds;
    anotherTeacherId = otherTeacher;
    access = await login(operator, 'teacher');
    foreignAccess = await login(other, 'teacher');
    context = { masterId: organizationId, role: RoleUsersEnum.TEACHER, email: operator };
    const subject = await post(
      '/subjects',
      { name: 'Matemática', description: 'Álgebra' },
      master
    ).expect(201);
    const lesson = await post(
      '/lessons',
      {
        name: 'Matemática',
        durationMinutes: 60,
        teacherId,
        subjectId: subject.body.data.id,
        semester: 1,
        studentIds: [],
        meetings: [{ weekday: 'monday', startTime: '08:00' }],
      },
      master
    ).expect(201);
    lessonId = lesson.body.data.id;
    const evaluation = await post(
      '/evaluations',
      {
        lessonId,
        teacherId,
        type: 'Prova',
        maxScore: 10,
      },
      master
    ).expect(201);
    snapshot = evaluation.body.data;
    evaluationId = evaluation.body.data.id;
    app.academicOperationReceipts.registerAuthorization('fixtureEvaluationWrite', authorize);
  });

  it('returns the immutable authorized snapshot by ID and original key before mutable version checks', async () => {
    const write = command();
    const before = await lookup(write.address).expect(404);
    expect(before.body.error.code).toBe('RECEIPT_UNAVAILABLE');

    const receipt = await app.academicOperationReceipts.execute(context, write);
    const byKey = await lookup(write.address)
      .set('Origin', origin)
      .expect(200)
      .expect('ETag', '"1"')
      .expect('Cache-Control', 'no-store');
    expect(byKey.body).toEqual({ data: receipt, meta: { version: 1 } });
    expect(byKey.body.data).toMatchObject({
      operationId: 'fixtureEvaluationWrite',
      state: 'committed',
      resourceIds: [evaluationId],
      result: { exactMaxScore: '9.50', maxScore: 9.5 },
    });
    expect(Object.keys(byKey.body.data).sort()).toEqual([
      'committedAt',
      'expiresAt',
      'operationId',
      'receiptId',
      'resourceIds',
      'result',
      'state',
    ]);
    await byId(receipt.receiptId).expect(200, byKey.body);

    const replay = await app.academicOperationReceipts.execute(context, {
      ...write,
      payload: { maxScore: '9.50', type: 'Prova revisada' },
    });
    expect(replay).toEqual(receipt);
    expect(app.evaluationRepository.version(organizationId, evaluationId)).toBe(2);

    for (const modified of [
      { payload: { maxScore: '8.00' } },
      { preconditions: { ifMatch: '"2"' } },
    ]) {
      await expect(
        app.academicOperationReceipts.execute(context, { ...write, ...modified })
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    }
    await expect(
      app.academicOperationReceipts.execute(context, {
        ...write,
        address: { ...write.address, key: randomUUID() },
      })
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(app.evaluationRepository.version(organizationId, evaluationId)).toBe(2);
  });

  it('keeps a nested receipt pending until outer publication, then rolls it back with the effect', async () => {
    const write = command();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let report!: (id: string) => void;
    const applied = new Promise<string>(resolve => {
      report = resolve;
    });
    const enclosing = app.unitOfWork.write(async () => {
      const receipt = await app.academicOperationReceipts.execute(context, write);
      report(receipt.receiptId);
      await gate;
      throw new Error('Candidate rejected');
    });
    const rejected = expect(enclosing).rejects.toThrow('Candidate rejected');
    const receiptId = await Promise.race([applied, enclosing]);
    try {
      await lookup(write.address)
        .expect(409)
        .expect(response => {
          expect(response.body.error.code).toBe('OPERATION_PENDING');
        });
      await byId(receiptId).expect(404);
    } finally {
      release();
    }
    await rejected;
    expect(app.evaluationRepository.version(organizationId, evaluationId)).toBe(1);
    await lookup(write.address)
      .expect(404)
      .expect(response => {
        expect(response.body.error.code).toBe('RECEIPT_UNAVAILABLE');
      });
    await byId(receiptId).expect(404);
    const retried = await app.academicOperationReceipts.execute(context, write);
    expect(retried.receiptId).not.toBe(receiptId);
    await lookup(write.address).expect(200);
  });

  it('hides receipts from another identity and reauthorizes the original teacher after reassignment', async () => {
    const write = command();
    const receipt = await app.academicOperationReceipts.execute(context, write);
    await byId(receipt.receiptId, foreignAccess).expect(404);
    await lookup(write.address, foreignAccess).expect(404);

    const lesson = (await app.lessonRepository.find(organizationId, lessonId))!;
    lesson.teacher = anotherTeacherId;
    await app.lessonRepository.update(organizationId, lessonId, lesson);
    await byId(receipt.receiptId).expect(404);
    await lookup(write.address).expect(404);
    await expect(
      app.academicOperationReceipts.execute(context, write)
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('validates receipt lookup and keeps expiry indistinguishable from unavailability', async () => {
    const write = command();
    const receipt = await app.academicOperationReceipts.execute(context, write);
    await request(server())
      .get(receiptsPath)
      .expect(401)
      .expect('Cache-Control', 'no-store');
    await byId('bad-uuid').expect(400).expect('Cache-Control', 'no-store');
    await byId('%FF').expect(400).expect('Cache-Control', 'no-store');
    await lookup({ ...write.address, key: 'short' }).expect(400);
    await request(server())
      .get(receiptsPath)
      .set('Authorization', 'Bearer ' + access)
      .set('Idempotency-Key', write.address.key)
      .query({ method: 'GET', path: write.address.path })
      .expect(400);

    now += 24 * 60 * 60 * 1000 - 1;
    await byId(receipt.receiptId).expect(200);
    now++;
    await lookup(write.address)
      .expect(404)
      .expect(response => {
        expect(response.body.error.code).toBe('RECEIPT_UNAVAILABLE');
      });
    await byId(receipt.receiptId).expect(404);
  });

  it('keeps receipts unavailable in a new application instance', async () => {
    const write = command();
    const receipt = await app.academicOperationReceipts.execute(context, write);
    await byId(receipt.receiptId).expect(200);

    app = createApplication();
    await byId(receipt.receiptId).expect(401);
    const email = 'master@academic.example.test';
    const registration = await request(server())
      .post('/registerTenant')
      .send({ email, password, role: 'master', cnpj: '12345678000111' })
      .expect(201);
    const newBearer = await login(email, 'master', registration.body.masterId);
    await byId(receipt.receiptId, newBearer).expect(404);
    await lookup(write.address, newBearer).expect(404);
  });

  it('exposes academic receipt headers under the existing CORS allowlist and preserves transition proof', async () => {
    const requestHeaders =
      'If-Match, Idempotency-Key, Content-Type, X-Context-Transition-Proof';
    const preflight = (source: string) =>
      request(server())
        .options(base + '/evaluations')
        .set('Origin', source)
        .set('Access-Control-Request-Method', 'PATCH')
        .set('Access-Control-Request-Headers', requestHeaders);
    const accepted = await preflight(origin)
      .expect(204)
      .expect('Access-Control-Allow-Origin', origin)
      .expect('Access-Control-Allow-Credentials', 'true');
    for (const header of requestHeaders.split(', ')) {
      expect(accepted.headers['access-control-allow-headers'].toLowerCase()).toContain(
        header.toLowerCase()
      );
    }
    const foreign = await preflight('https://foreign.example.test').expect(204);
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();

    const write = command();
    await app.academicOperationReceipts.execute(context, write);
    const response = await lookup(write.address).set('Origin', origin).expect(200);
    expect(response.headers['access-control-expose-headers'].split(/,\s*/)).toEqual(
      expect.arrayContaining(['Operation-Receipt', 'ETag', 'X-Request-Id'])
    );
    expect(response.headers['access-control-expose-headers']).not.toMatch(
      /set-cookie|proof/i
    );
  });
});
