import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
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
  ProfileInput,
} from '../../application/services/people.service';
import {
  registrationPath,
  type PeopleOperations,
  type RegistrationResult,
} from '../../application/public';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;
export class PeopleRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly people: PeopleOperations
  ) {}
  routes(): void {
    const path = '/api/v1';
    this.server.post(
      registrationPath,
      this.safe(
        async (r, token) =>
          this.registrationResponse(
            await this.people.register(token, r.body, r.headers['idempotency-key'])
          ),
        true
      ),
      []
    );
    this.server.post(
      registrationPath + '/replay',
      this.safe(
        async (r, token) =>
          this.registrationResponse(
            await this.people.recoverRegistration(
              token,
              r.body,
              r.headers['idempotency-key']
            )
          ),
        true
      ),
      [],
      { transaction: 'read' }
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
            this.expectedVersion(r.headers['if-match'])
          )
        );
      }),
      []
    );
    this.server.delete(
      path + '/people/:personId',
      this.safe(async (r, t) => {
        await this.people.deactivatePerson(
          t,
          r.params.personId,
          this.expectedVersion(r.headers['if-match'])
        );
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
            this.expectedVersion(r.headers['if-match'])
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
    this.server.get(
      path + '/memberships/:membershipId/registration-data',
      this.safe(async (r, t) => {
        if (Object.keys(r.query).length)
          throw new PeopleError(
            ErrorKindEnum.BAD_REQUEST,
            'BAD_REQUEST',
            'Use somente o identificador do vínculo.'
          );
        return {
          statusCode: 200,
          body: await this.people.getMembershipRegistrationData(t, r.params.membershipId),
        };
      }),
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
            this.expectedVersion(r.headers['if-match'])
          )
        );
      }),
      []
    );
    this.legacyRoutes();
  }
  private registrationResponse({
    result,
    created,
  }: RegistrationResult): HttpResponseData {
    return created
      ? {
          statusCode: 201,
          body: result,
          headers: { Location: '/api/v1/memberships/' + result.data.membershipId },
        }
      : { statusCode: 200, body: result };
  }
  private expectedVersion(header: unknown): number {
    if (typeof header !== 'string' || !/^"[1-9][0-9]*"$/.test(header))
      throw new PeopleError(
        ErrorKindEnum.BAD_REQUEST,
        'BAD_REQUEST',
        'If-Match obrigatório.'
      );
    return Number(header.slice(1, -1));
  }
  private mergePatch(r: Request) {
    if (
      r.headers['content-type']?.split(';')[0].trim() !== 'application/merge-patch+json'
    )
      throw new PeopleError(
        ErrorKindEnum.BAD_REQUEST,
        'BAD_REQUEST',
        'Use application/merge-patch+json.'
      );
  }
  private response<T>(body: Envelope<T>, statusCode = 200): HttpResponseData {
    return { statusCode, body, headers: { ETag: '"' + body.meta.version + '"' } };
  }
  private safe(
    handler: (req: Request, raw: string) => Promise<HttpResponseData>,
    registration = false
  ) {
    return async (req: Request): Promise<HttpResponseData> => {
      const requestId = randomUUID();
      const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
      try {
        const authorization = req.headers.authorization;
        if (!authorization?.startsWith('Bearer '))
          throw new PeopleError(
            ErrorKindEnum.UNAUTHORIZED,
            'UNAUTHORIZED',
            'Sessão ausente.'
          );
        const raw = authorization.slice(7);
        await this.people.authenticate(raw);
        const response = await handler(req, raw);
        return { ...response, headers: { ...headers, ...response.headers } };
      } catch (error) {
        const mapped = mapErrorToHttp(error);
        return {
          statusCode: mapped.statusCode,
          body: {
            error: {
              ...mapped.body,
              ...(registration && mapped.statusCode === 500
                ? { code: 'INTERNAL_SERVER_ERROR' }
                : {}),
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
            throw new PeopleError(
              ErrorKindEnum.UNAUTHORIZED,
              'UNAUTHORIZED',
              'Sessão ausente.'
            );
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
            statusCode: mapped.statusCode,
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
      const path = '/user-' + role;
      this.server.post(
        path,
        this.safe(async (r, t) => {
          const b = this.legacyBody(r);
          const mode = b.creationMode === 'full' ? 'complete' : b.creationMode;
          this.allowLegacy(b, [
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
          ]);
          const profile = this.legacyProfile(b);
          const registration = await this.people.register(
            t,
            {
              mode,
              role,
              credential: { email: b.email, initialPassword: b.initialPassword },
              person: this.legacyPerson(b),
              ...(mode === 'complete' || Object.keys(profile).length ? { profile } : {}),
            },
            r.headers['idempotency-key'] ?? randomUUID(),
            path
          );
          return {
            statusCode: registration.created ? 201 : 200,
            body: { id: registration.result.data.profileId, ...registration.result.data },
          };
        }),
        []
      );
      const update = this.legacyProfileUpdate(role);
      this.server.patch(path, update, []);
      this.server.patch(path + '/:id', update, []);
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
          if (!member)
            throw new PeopleError(
              ErrorKindEnum.NOT_FOUND,
              'NOT_FOUND',
              'Vínculo não encontrado.'
            );
          const result = await this.people.patchMembership(
            t,
            member.id,
            { state: 'inactive', reason: 'Inativação pelo adapter legado.' },
            member.version
          );
          return { statusCode: 200, body: result.data };
        }),
        []
      );
    }
    this.server.patch('/user-master', this.legacyProfileUpdate(RoleUsersEnum.MASTER), []);
    this.server.patch(
      '/user-master/:id',
      this.legacyProfileUpdate(RoleUsersEnum.MASTER),
      []
    );
    for (const path of ['/register', '/authUser/add'])
      this.server.post(
        path,
        this.safe(async (r, t) => {
          const b = this.legacyBody(r);
          this.allowLegacy(b, [
            'email',
            'role',
            'password',
            'initialPassword',
            'name',
            'address',
            'birthday',
            'person',
          ]);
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
              person: b.person ?? this.legacyPerson(b),
            },
            r.headers['idempotency-key'] ?? randomUUID(),
            path
          );
          return { statusCode: result.created ? 201 : 200, body: result.result.data };
        }),
        []
      );
  }
  private legacyProfileUpdate(role: RoleUsers) {
    return this.safe(async (r, t) => {
      const b = this.legacyBody(r);
      this.allowLegacy(b, [
        'id',
        'name',
        'address',
        'birthday',
        'email',
        ...(role === RoleUsersEnum.MASTER
          ? ['cnpj']
          : ['salary', 'graduation', 'academicDegrees', 'paymentYear']),
      ]);
      const id = r.params.id ?? String(b.id ?? '');
      const person = this.legacyPerson(b);
      if (b.email !== undefined) person.email = b.email;
      const body = await this.people.updateLegacyProfile(
        t,
        role,
        id,
        person,
        this.legacyProfile(b),
        r.headers['if-match'] === undefined
          ? undefined
          : this.expectedVersion(r.headers['if-match'])
      );
      return { statusCode: 200, body };
    });
  }
  private legacyPerson(body: Record<string, unknown>) {
    const person: Record<string, unknown> = {};
    for (const key of ['name', 'address', 'birthday'])
      if (body[key] !== undefined)
        person[key] = key === 'birthday' ? this.date(body[key]) : body[key];
    return person;
  }
  private date(value: unknown) {
    return typeof value === 'string' ? value.slice(0, 10) : value;
  }
  private legacyBody(req: Request): Record<string, unknown> {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))
      throw new PeopleError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Objeto inválido.');
    return req.body as Record<string, unknown>;
  }
  private allowLegacy(body: Record<string, unknown>, allowed: string[]) {
    if (Object.keys(body).some(k => !allowed.includes(k)))
      throw new PeopleError(
        ErrorKindEnum.BAD_REQUEST,
        'BAD_REQUEST',
        'Campos não permitidos.'
      );
  }
  private legacyProfile(b: Record<string, unknown>): ProfileInput {
    const profile: Record<string, unknown> = {};
    for (const key of ['graduation', 'paymentYear', 'cnpj'])
      if (b[key] !== undefined) profile[key] = b[key];
    if (b.academicDegrees !== undefined) profile.academicTitle = b.academicDegrees;
    if (b.salary !== undefined) {
      if (!b.salary || typeof b.salary !== 'object' || Array.isArray(b.salary))
        throw new PeopleError(
          ErrorKindEnum.BAD_REQUEST,
          'BAD_REQUEST',
          'Salário inválido.'
        );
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
