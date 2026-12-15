import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import type {
  HttpRequest,
  HttpResponseData,
  HttpServer,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { randomUUID } from 'node:crypto';
import {
  PeopleError,
  type PersonPreRegistration,
  type AssistedRegistrationOperations,
} from '../../application/public';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;

export class AssistedRegistrationRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly registrations: AssistedRegistrationOperations
  ) {}

  routes(): void {
    this.profileRoutes();
    this.preparationRoutes();
  }

  private profileRoutes(): void {
    const path = '/api/v1/people/assisted-registrations';
    const item = path + '/:registrationId';
    this.server.get(
      path,
      this.respond(async (request, access) => {
        const { size, cursor } = this.pagination(request);
        const email = request.query.email;
        if (email !== undefined && typeof email !== 'string')
          throw this.badRequest('E-mail inválido.');
        return {
          statusCode: 200,
          body: await this.registrations.listProfiles(access, size, cursor, email),
        };
      }),
      [],
      { transaction: 'read' }
    );
    this.server.post(
      path,
      this.respond(async (request, access) => {
        const result = await this.registrations.publish(
          access,
          request.body,
          this.key(request)
        );
        const response = this.versioned(result.body, result.status);
        if (result.status === 201)
          response.headers = {
            ...response.headers,
            Location: path + '/' + result.body.data.state.id,
          };
        return response;
      }),
      []
    );
    this.server.get(
      path + '/receipt',
      this.respond(async (request, access) => ({
        statusCode: 200,
        body: await this.registrations.recover(access, this.key(request)),
      })),
      [],
      { transaction: 'read' }
    );
    this.server.get(
      item,
      this.respond(async (request, access) =>
        this.versioned(
          await this.registrations.getProfile(access, request.params.registrationId),
          200
        )
      ),
      [],
      { transaction: 'read' }
    );
    this.server.patch(
      item,
      this.respond(async (request, access) =>
        this.versioned(
          await this.registrations.updateProfile(
            access,
            request.params.registrationId,
            this.version(request),
            request.body
          ),
          200
        )
      ),
      []
    );
    this.server.post(
      item + '/handover',
      this.respond(async (request, access) => {
        await this.registrations.handover(
          access,
          request.params.registrationId,
          this.version(request),
          request.body
        );
        return { statusCode: 204, body: undefined };
      }),
      []
    );
    this.server.post(
      item + '/temporary-password-reissues',
      this.respond(async (request, access) => {
        const result = await this.registrations.reissue(
          access,
          request.params.registrationId,
          this.version(request),
          request.body,
          this.key(request)
        );
        return this.versioned(result.body, result.status);
      }),
      []
    );
  }

  private preparationRoutes(): void {
    const path = '/api/v1/people/pre-registrations';
    const item = path + '/:preRegistrationId';
    this.server.get(
      path,
      this.respond(async (request, access) => {
        const { size, cursor } = this.pagination(request);
        return {
          statusCode: 200,
          body: await this.registrations.list(access, size, cursor),
        };
      }),
      [],
      { transaction: 'read' }
    );
    this.server.post(
      path,
      this.respond(async (request, access) => {
        return this.preparation(
          await this.registrations.create(access, request.body, this.key(request)),
          201
        );
      }),
      []
    );
    this.server.get(
      item,
      this.respond(async (request, access) =>
        this.preparation(
          await this.registrations.get(access, request.params.preRegistrationId),
          200
        )
      ),
      [],
      { transaction: 'read' }
    );
    this.server.put(
      item,
      this.respond(async (request, access) => {
        return this.preparation(
          await this.registrations.replace(
            access,
            request.params.preRegistrationId,
            request.body,
            this.version(request)
          ),
          200
        );
      }),
      []
    );
  }

  private pagination(request: Request) {
    const size = Number(request.query['page[size]'] ?? 25);
    const cursor = request.query['page[after]'];
    if (
      !Number.isInteger(size) ||
      size < 1 ||
      size > 100 ||
      (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 512))
    )
      throw this.badRequest('Parâmetros de paginação inválidos.');
    return { size, cursor };
  }

  private version(request: Request) {
    const header = request.headers['if-match'];
    if (typeof header !== 'string' || !/^"[1-9][0-9]*"$/.test(header))
      throw this.badRequest('If-Match obrigatório.');
    const version = Number(header.slice(1, -1));
    if (!Number.isSafeInteger(version)) throw this.badRequest('Versão inválida.');
    return version;
  }

  private versioned(
    body: { meta: { version: number } },
    statusCode: number
  ): HttpResponseData {
    return { statusCode, body, headers: { ETag: '"' + body.meta.version + '"' } };
  }

  private key(request: Request) {
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 16 || key.length > 128)
      throw this.badRequest('Idempotency-Key obrigatório (16–128 caracteres).');
    return key;
  }

  private badRequest(message: string) {
    return new PeopleError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', message);
  }

  private preparation(body: PersonPreRegistration, statusCode: number): HttpResponseData {
    return { statusCode, body, headers: { ETag: '"' + body.version + '"' } };
  }

  private respond(
    handler: (request: Request, access: string) => Promise<HttpResponseData>
  ) {
    return async (request: Request): Promise<HttpResponseData> => {
      const requestId = randomUUID();
      const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
      try {
        const authorization = request.headers.authorization;
        if (!authorization?.startsWith('Bearer '))
          throw new PeopleError(
            ErrorKindEnum.UNAUTHORIZED,
            'UNAUTHORIZED',
            'Sessão ausente.'
          );
        const result = await handler(request, authorization.slice(7));
        return { ...result, headers: { ...headers, ...result.headers } };
      } catch (error) {
        const { statusCode, body } = mapErrorToHttp(error);
        return { statusCode, headers, body: { error: { ...body, requestId } } };
      }
    };
  }
}
