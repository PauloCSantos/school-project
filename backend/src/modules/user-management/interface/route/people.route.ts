import { AppError } from '@/modules/@shared/errors/errors';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { randomUUID } from 'crypto';
import {
  HttpRequest,
  HttpResponseData,
  HttpServer,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import {
  Envelope,
  PeopleError,
  PeopleService,
  ProfileInput,
} from '../../application/services/people.service';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;
export class PeopleRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly people: PeopleService
  ) {}
  routes(): void {
    const path = '/api/v1';
    this.server.post(
      path + '/people/registrations',
      this.safe(async (r, token) => {
        const registration = await this.people.register(
          token,
          r.body,
          r.headers['idempotency-key']
        );
        return this.response(registration.result, registration.status);
      }),
      []
    );
    for (const kind of ['people', 'memberships'] as const) {
      this.server.get(
        path + '/' + kind,
        this.safe(async (r, t) => ({
          statusCode: 200,
          body: await this.people.list(t, kind, r.query),
        })),
        []
      );
    }
    this.server.get(
      path + '/people/:personId',
      this.safe(async (r, t) =>
        this.response(await this.people.getPerson(t, r.params.personId))
      ),
      []
    );
    this.server.patch(
      path + '/people/:personId',
      this.safe(async (r, t) => {
        this.mergePatch(r);
        return this.response(
          await this.people.patchPerson(
            t,
            r.params.personId,
            r.body,
            r.headers['if-match']
          )
        );
      }),
      []
    );
    this.server.delete(
      path + '/people/:personId',
      this.safe(async (r, t) => {
        await this.people.deactivatePerson(t, r.params.personId, r.headers['if-match']);
        return { statusCode: 204, body: undefined };
      }),
      []
    );
    this.server.get(
      path + '/profiles/:role',
      this.safe(async (r, t) => ({
        statusCode: 200,
        body: await this.people.list(t, 'profiles', r.query, r.params.role as RoleUsers),
      })),
      []
    );
    this.server.get(
      path + '/profiles/:role/:profileId',
      this.safe(async (r, t) =>
        this.response(
          await this.people.getProfile(t, r.params.role as RoleUsers, r.params.profileId)
        )
      ),
      []
    );
    this.server.patch(
      path + '/profiles/:role/:profileId',
      this.safe(async (r, t) => {
        this.mergePatch(r);
        return this.response(
          await this.people.patchProfile(
            t,
            r.params.role as RoleUsers,
            r.params.profileId,
            r.body,
            r.headers['if-match']
          )
        );
      }),
      []
    );
    this.server.get(
      path + '/memberships/:membershipId',
      this.safe(async (r, t) =>
        this.response(await this.people.getMembership(t, r.params.membershipId))
      ),
      []
    );
    this.server.patch(
      path + '/memberships/:membershipId',
      this.safe(async (r, t) => {
        this.mergePatch(r);
        return this.response(
          await this.people.patchMembership(
            t,
            r.params.membershipId,
            r.body,
            r.headers['if-match']
          )
        );
      }),
      []
    );
    this.legacyRoutes();
  }
  private mergePatch(r: Request) {
    if (
      r.headers['content-type']?.split(';')[0].trim() !== 'application/merge-patch+json'
    )
      throw new PeopleError(400, 'BAD_REQUEST', 'Use application/merge-patch+json.');
  }
  private response<T>(body: Envelope<T>, statusCode = 200): HttpResponseData {
    return { statusCode, body, headers: { ETag: '"' + body.meta.version + '"' } };
  }
  private safe(handler: (req: Request, raw: string) => Promise<HttpResponseData>) {
    return async (req: Request): Promise<HttpResponseData> => {
      const requestId = randomUUID();
      const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
      try {
        const authorization = req.headers.authorization;
        if (!authorization?.startsWith('Bearer '))
          throw new PeopleError(401, 'UNAUTHORIZED', 'Sessão ausente.');
        const raw = authorization.slice(7);
        await this.people.authenticate(raw);
        const response = await handler(req, raw);
        return { ...response, headers: { ...headers, ...response.headers } };
      } catch (error) {
        const known = error instanceof PeopleError;
        if (error instanceof AppError) {
          const mapped = mapErrorToHttp(error);
          return {
            statusCode: mapped.statusCode,
            body: { error: { ...mapped.body, requestId } },
            headers,
          };
        }
        return {
          statusCode: known ? error.status : 500,
          body: {
            error: {
              code: known ? error.code : 'INTERNAL_ERROR',
              message: known ? error.message : 'Erro interno.',
              requestId,
            },
          },
          headers,
        };
      }
    };
  }
  /** Compatibility writes delegate to the canonical coordinator; master onboarding stays separate. */
  private legacyRoutes(): void {
    this.server.post(
      '/user-master',
      async (r: Request): Promise<HttpResponseData> => {
        try {
          const auth = r.headers.authorization;
          if (!auth?.startsWith('Bearer '))
            throw new PeopleError(401, 'UNAUTHORIZED', 'Sessão ausente.');
          return {
            statusCode: 201,
            body: await this.people.completeOwnMaster(auth.slice(7), r.body),
          };
        } catch (error) {
          const mapped =
            error instanceof AppError
              ? mapErrorToHttp(error)
              : { statusCode: 500, body: { message: 'Erro interno.' } };
          return {
            statusCode: error instanceof PeopleError ? error.status : mapped.statusCode,
            body: {
              message: error instanceof PeopleError ? error.message : mapped.body.message,
            },
          };
        }
      },
      []
    );
    this.server.patch(
      '/authUser',
      this.safe(async (r, t) => ({
        statusCode: 200,
        body: await this.people.updateLegacyCredential(t, r.body),
      })),
      []
    );
    this.server.delete(
      '/authUser/:email',
      this.safe(async (r, t) => ({
        statusCode: 200,
        body: await this.people.deactivateLegacyMembership(
          t,
          r.params.email,
          r.query.role
        ),
      })),
      []
    );
    for (const role of [
      RoleUsersEnum.ADMINISTRATOR,
      RoleUsersEnum.TEACHER,
      RoleUsersEnum.STUDENT,
      RoleUsersEnum.WORKER,
    ]) {
      this.server.post(
        '/user-' + role,
        this.safe(async (r, t) => {
          const b = this.legacyBody(r);
          const mode = b.creationMode === 'partial' ? 'partial' : 'complete';
          const allowed = [
            'creationMode',
            'email',
            'initialPassword',
            'name',
            'address',
            'birthday',
            'salary',
            'graduation',
            'academicDegrees',
            'paymentYear',
          ];
          this.allowLegacy(b, allowed);
          const profile = this.legacyProfile(b);
          const input = {
            mode,
            role,
            credential: {
              email: b.email,
              ...(b.initialPassword !== undefined
                ? { initialPassword: b.initialPassword }
                : {}),
            },
            ...(mode === 'complete'
              ? {
                  person: {
                    name: b.name,
                    address: b.address,
                    birthday: this.date(b.birthday),
                  },
                  profile,
                }
              : {}),
          };
          if (
            mode === 'partial' &&
            Object.keys(b).some(
              k => !['creationMode', 'email', 'initialPassword'].includes(k)
            )
          )
            throw new PeopleError(
              400,
              'BAD_REQUEST',
              'Cadastro parcial aceita somente credencial.'
            );
          const registration = await this.people.register(
            t,
            input,
            r.headers['idempotency-key'] ?? randomUUID()
          );
          return {
            statusCode: registration.status,
            body: { id: registration.result.data.profileId, ...registration.result.data },
          };
        }),
        []
      );
      const update = this.safe(async (r, t) => {
        const b = this.legacyBody(r);
        this.allowLegacy(b, [
          'id',
          'name',
          'address',
          'birthday',
          'email',
          'salary',
          'graduation',
          'academicDegrees',
          'paymentYear',
        ]);
        const id = r.params.id ?? String(b.id ?? '');
        const { data: profile } = await this.people.getProfile(t, role, id);
        const personPatch: Record<string, unknown> = {};
        for (const key of ['name', 'address', 'birthday', 'email'])
          if (b[key] !== undefined)
            personPatch[key] = key === 'birthday' ? this.date(b[key]) : b[key];
        if (Object.keys(personPatch).length) {
          const person = await this.people.getPerson(t, profile.personId);
          await this.people.patchPerson(
            t,
            profile.personId,
            personPatch,
            '"' + person.meta.version + '"'
          );
        }
        const patch = this.legacyProfile(b);
        const response = Object.keys(patch).length
          ? await this.people.patchProfile(
              t,
              role,
              id,
              patch,
              r.headers['if-match'] ?? '"' + profile.version + '"'
            )
          : await this.people.getProfile(t, role, id);
        return { statusCode: 200, body: response.data };
      });
      this.server.patch('/user-' + role, update, []);
      this.server.patch('/user-' + role + '/:id', update, []);
      this.server.delete(
        '/user-' + role + '/:id',
        this.safe(async (r, t) => {
          const profile = await this.people.getProfile(t, role, r.params.id);
          const members = await this.people.list(t, 'memberships', { 'page[size]': 100 });
          const member = members.data.find(
            m =>
              'personId' in m &&
              m.personId === profile.data.personId &&
              'role' in m &&
              m.role === role
          );
          if (!member) throw new PeopleError(404, 'NOT_FOUND', 'Vínculo não encontrado.');
          const result = await this.people.patchMembership(
            t,
            member.id,
            { state: 'inactive', reason: 'Inativação pelo adapter legado.' },
            '"' + member.version + '"'
          );
          return { statusCode: 200, body: result.data };
        }),
        []
      );
    }
    for (const path of ['/register', '/authUser/add'])
      this.server.post(
        path,
        this.safe(async (r, t) => {
          const b = this.legacyBody(r);
          this.allowLegacy(b, ['email', 'role', 'password', 'initialPassword']);
          const result = await this.people.register(
            t,
            {
              mode: 'partial',
              role: b.role,
              credential: {
                email: b.email,
                ...(b.initialPassword !== undefined || b.password !== undefined
                  ? { initialPassword: b.initialPassword ?? b.password }
                  : {}),
              },
            },
            r.headers['idempotency-key'] ?? randomUUID()
          );
          return { statusCode: result.status, body: result.result.data };
        }),
        []
      );
  }
  private date(value: unknown) {
    return typeof value === 'string' ? value.slice(0, 10) : value;
  }
  private legacyBody(req: Request): Record<string, unknown> {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))
      throw new PeopleError(400, 'BAD_REQUEST', 'Objeto inválido.');
    return req.body as Record<string, unknown>;
  }
  private allowLegacy(body: Record<string, unknown>, allowed: string[]) {
    if (Object.keys(body).some(k => !allowed.includes(k)))
      throw new PeopleError(400, 'BAD_REQUEST', 'Campos não permitidos.');
  }
  private legacyProfile(b: Record<string, unknown>): ProfileInput {
    const profile: Record<string, unknown> = {};
    for (const key of ['graduation', 'paymentYear'])
      if (b[key] !== undefined) profile[key] = b[key];
    if (b.academicDegrees !== undefined) profile.academicTitle = b.academicDegrees;
    if (b.salary !== undefined) {
      if (!b.salary || typeof b.salary !== 'object' || Array.isArray(b.salary))
        throw new PeopleError(400, 'BAD_REQUEST', 'Salário inválido.');
      const s = b.salary as Record<string, unknown>;
      this.allowLegacy(s, ['salary', 'currency']);
      profile.salary = {
        amount: s.salary,
        currency: s.currency
          ? ({ R$: 'BRL', '€': 'EUR', $: 'USD' } as Record<string, string>)[
              String(s.currency)
            ] ?? s.currency
          : 'BRL',
      };
    }
    return profile as ProfileInput;
  }
}
