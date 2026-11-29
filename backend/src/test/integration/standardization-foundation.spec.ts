import { composeRegistration } from '@/test/support/onboarding';
import request from 'supertest';
process.env.JWT_SECRET = 'synthetic-foundation-secret';
process.env.ENVIRONMENT = 'development';
const { createApplication } =
  jest.requireActual<typeof import('@/main/app')>('@/main/app');
import { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { PublicOrganizationRegistration as RegistrationInput } from '@/modules/authentication-authorization-management/application/public';
import { ExistingOrganizationRegistrationFacade } from '@/modules/authentication-authorization-management/application/public';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import { TenantService } from '@/modules/authentication-authorization-management/domain/service/tenant.service';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';

const input: RegistrationInput = {
  email: 'foundation@example.test',
  password: 'secret-password',
  role: RoleUsersEnum.MASTER,
  cnpj: '12345678000190',
};
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
};

describe('PRD — AC-STD-001/003/004 shared foundation', () => {
  test('composes a public registration adapter over the existing operation without returning credential internals', async () => {
    const app = createApplication();
    const facade = new ExistingOrganizationRegistrationFacade(
      composeRegistration(
        app.authUserRepository,
        app.tenantRepository,
        new AuthUserService(),
        new TenantService(app.tenantRepository),
        new PoliciesService()
      )
    );
    const result = await facade.register(input);
    expect(result).toEqual({ email: input.email, masterId: expect.any(String) });
    expect(await app.tenantRepository.find(result.masterId)).not.toBeNull();
  });

  test('shares nested participants, reads the active candidate and publishes only at the outer boundary', async () => {
    const app = createApplication();
    const unit: UnitOfWork = app.unitOfWork;
    const rows = () =>
      app.database.collection('foundation', () => new Map<string, number>());
    const entered = deferred();
    const finish = deferred();
    const writing = unit.write(async () => {
      rows().set('value', 1);
      await unit.write(async () => {
        rows().set('nested', 2);
      });
      expect(await unit.read(async () => rows().get('nested'))).toBe(2);
      entered.resolve();
      await finish.promise;
    });
    await entered.promise;
    expect(rows().has('value')).toBe(false);
    expect(rows().has('nested')).toBe(false);
    finish.resolve();
    await writing;
    expect([...rows()]).toEqual([
      ['value', 1],
      ['nested', 2],
    ]);
  });

  test('pins a read root while writes serialize and notifications precede the next write', async () => {
    const app = createApplication();
    const unit = app.unitOfWork;
    const rows = () =>
      app.database.collection('foundation', () => new Map<string, number>());
    await unit.write(async () => {
      rows().set('value', 0);
    });
    const entered = deferred();
    const finish = deferred();
    const order: string[] = [];
    const reading = unit.read(async () => {
      expect(rows().get('value')).toBe(0);
      entered.resolve();
      await finish.promise;
      expect(rows().get('value')).toBe(0);
    });
    await entered.promise;
    await Promise.all([
      unit.write(async () => {
        rows().set('value', 1);
        app.database.afterCommit('notify', () => order.push('published'));
      }),
      unit.write(async () => {
        expect(order).toEqual(['published']);
        expect(rows().get('value')).toBe(1);
        rows().set('value', 2);
      }),
    ]);
    finish.resolve();
    await reading;
    expect(rows().get('value')).toBe(2);
  });
});

describe('EDGE CASES — failed participants and forbidden write promotion', () => {
  test('discards changes and notifications after a participant failure, even when caught by its caller', async () => {
    const app = createApplication();
    const unit = app.unitOfWork;
    const rows = () =>
      app.database.collection('foundation', () => new Map<string, number>());
    const notified = jest.fn();
    await expect(
      unit.write(async () => {
        rows().set('outer', 1);
        try {
          await unit.write(async () => {
            rows().set('nested', 2);
            app.database.afterCommit('notify', notified);
            throw new Error('failure');
          });
        } catch {
          /* The outer caller cannot publish a failed participant. */
        }
      })
    ).rejects.toThrow('Unit of work participant failed');
    expect([...rows()]).toEqual([]);
    expect(notified).not.toHaveBeenCalled();
    await unit.write(async () => {
      rows().set('recovered', 3);
    });
    expect(rows().get('recovered')).toBe(3);
  });

  test('rejects writes inside a consistent read', async () => {
    const app = createApplication();
    await expect(
      app.unitOfWork.read(() => app.unitOfWork.write(async () => undefined))
    ).rejects.toThrow('Cannot write inside a read snapshot');
  });
});

describe('EDGE CASES — onboarding preserves its explicit non-atomic exception', () => {
  test('retains published credential on later organization failure and releases the write queue', async () => {
    const app = createApplication();
    jest
      .spyOn(app.tenantRepository, 'create')
      .mockRejectedValueOnce(new Error('organization secret'));
    const failed = await request(app.http.getNativeServer())
      .post('/registerTenant')
      .send(input);
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
    expect(await app.authUserRepository.find(input.email)).not.toBeNull();
    expect(
      app.database.collection('tenants', () => new Map<string, unknown>()).size
    ).toBe(0);
    const retry = await request(app.http.getNativeServer())
      .post('/registerTenant')
      .send(input);
    expect(retry.status).toBe(201);
  });
});

describe('REGRESSION — ADR-0012 unknown Error must never become a 400 with raw secrets', () => {
  test('real onboarding composition responds with safe 500 and does not publish on unexpected repository failure', async () => {
    const app = createApplication();
    jest
      .spyOn(app.authUserRepository, 'find')
      .mockRejectedValueOnce(new Error('database password=private-secret'));
    const response = await request(app.http.getNativeServer())
      .post('/registerTenant')
      .send(input);
    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
    expect(JSON.stringify(response.body)).not.toContain('private-secret');
    expect(
      app.database.collection('tenants', () => new Map<string, unknown>()).size
    ).toBe(0);
  });
});

describe('REGRESSION — onboarding parser uses its safe raw error contract', () => {
  test.each(['/registerTenant', '/REGISTERTENANT/'])(
    'malformed JSON on %s returns a JSON refusal without publishing or leaking parser details',
    async path => {
      const app = createApplication();
      const email = 'private-synthetic@example.test';
      const response = await request(app.http.getNativeServer())
        .post(path)
        .set('Content-Type', 'application/json')
        .send(`{"email":"${email}",`);
      expect(response.status).toBe(400);
      expect(response.headers['content-type']).toMatch(/application\/json/);
      expect(response.body).toEqual({ code: 'BAD_REQUEST', message: 'Invalid request' });
      expect(response.text).not.toContain(email);
      expect(response.text).not.toMatch(/SyntaxError|stack|body-parser|<html/i);
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(await app.authUserRepository.find(email)).toBeNull();
      expect(
        app.database.collection('tenants', () => new Map<string, unknown>()).size
      ).toBe(0);
    }
  );
});
