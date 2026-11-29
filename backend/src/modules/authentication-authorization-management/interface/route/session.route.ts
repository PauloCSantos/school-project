import { randomUUID } from 'crypto';
import { ContextualSessionService } from '../../application/services/contextual-session.service';
import type { ContextTransitionService } from '../../application/services/context-transition.service';
import type { IdentityCredentials } from '../../application/services/identity-credentials.facade';
import { SessionError } from '../../application/errors/session.error';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import {
  HttpServer,
  HttpRequest,
  HttpResponseData,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import { validEmail, validId } from '@/modules/@shared/utils/validations';
export const REFRESH_COOKIE = '__Host-school_refresh';
const cookiePath = '/';

export class SessionRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly service: ContextualSessionService,
    private readonly allowedOrigins: readonly string[],
    private readonly transitions: ContextTransitionService,
    private readonly identity: IdentityCredentials
  ) {}
  routes(): void {
    const path = '/api/v1/auth';
    this.transitionRoutes(path);
    this.server.post(
      path + '/context-options',
      this.safe(async req => {
        this.validate(req.body, false);
        return {
          statusCode: 200,
          body: await this.service.discover(req.body.email, req.body.password),
          headers: this.privateHeaders(),
        };
      }),
      []
    );
    this.server.post(
      path + '/sessions',
      this.safe(async req => {
        this.origin(req);
        this.validate(req.body, true);
        const result = await this.service.create(
          req.body.email,
          req.body.password,
          req.body.organizationId,
          req.body.role
        );
        return {
          statusCode: 201,
          body: result.response,
          headers: {
            ...this.privateHeaders(),
            'Set-Cookie': this.cookie(result.refreshToken, result.maxAge),
          },
        };
      }),
      []
    );
    this.server.post(
      path + '/sessions/refresh',
      this.safe(async req => {
        this.origin(req);
        const raw = String(req.headers.cookie ?? '')
          .split(';')
          .map(v => v.trim())
          .find(v => v.startsWith(REFRESH_COOKIE + '='))
          ?.slice(REFRESH_COOKIE.length + 1);
        if (!raw) throw new SessionError('UNAUTHORIZED', 'Refresh ausente.');
        const result = await this.service.refresh(raw);
        return {
          statusCode: 200,
          body: result.response,
          headers: {
            ...this.privateHeaders(),
            'Set-Cookie': this.cookie(result.refreshToken, result.maxAge),
          },
        };
      }),
      []
    );
    this.server.delete(
      path + '/sessions/current',
      this.safe(async req => {
        this.origin(req);
        const authorization = String(req.headers.authorization ?? '');
        if (!authorization.startsWith('Bearer '))
          throw new SessionError('UNAUTHORIZED', 'Sessão ausente.');
        await this.service.revoke(authorization.slice(7));
        return {
          statusCode: 204,
          body: null,
          headers: { ...this.privateHeaders(), 'Set-Cookie': this.cookie('', 0) },
        };
      }),
      []
    );
  }
  private transitionRoutes(path: string): void {
    const operations = path + '/context-transitions';
    this.server.get(
      path + '/context-options',
      this.safe(async req => {
        const source = await this.service.check(
          this.service.sessionFromBearer(this.bearer(req))
        );
        const options = await this.service.optionsFor(source.email);
        await this.service.check(source);
        return { statusCode: 200, body: options, headers: this.privateHeaders() };
      }, false),
      []
    );
    this.server.post(
      operations,
      this.safe(async req => {
        const destination = this.fields(req.body, 'organizationId', 'role');
        const { organizationId, role } = destination;
        const key: unknown = req.headers['idempotency-key'];
        if (
          typeof key !== 'string' ||
          key.length < 16 ||
          key.length > 128 ||
          typeof organizationId !== 'string' ||
          !validId(organizationId) ||
          !Object.values(RoleUsersEnum).includes(role as RoleUsers)
        )
          throw new SessionError('BAD_REQUEST', 'Pedido de transição inválido.');
        const body = await this.transitions.prepare(
          this.bearer(req),
          { organizationId, role: role as RoleUsers },
          key
        );
        return { statusCode: 201, body, headers: this.privateHeaders() };
      }, false),
      []
    );
    this.server.post(
      operations + '/:operationId/confirm',
      this.safe(async req => {
        this.origin(req);
        if (
          Number(req.headers['content-length'] ?? 0) !== 0 ||
          req.headers['transfer-encoding']
        )
          throw new SessionError('BAD_REQUEST', 'A confirmação não aceita corpo.');
        const result = await this.transitions.confirm(
          this.bearer(req),
          this.operationId(req),
          this.proof(req)
        );
        return this.transitionResponse(result);
      }, false),
      []
    );
    this.server.get(
      operations + '/:operationId',
      this.safe(async (req, requestId) => {
        const result = await this.transitions.recover(
          this.operationId(req),
          this.proof(req),
          requestId
        );
        if ('refreshToken' in result) this.origin(req);
        return this.transitionResponse(result);
      }, false),
      []
    );
    this.server.put(
      path + '/credentials/password',
      this.safe(async req => {
        this.origin(req);
        const source = await this.service.check(
          this.service.sessionFromBearer(this.bearer(req))
        );
        const { currentPassword, newPassword } = this.fields(
          req.body,
          'currentPassword',
          'newPassword'
        );
        if (
          !this.validPasswordLength(currentPassword, 1) ||
          !this.validPasswordLength(newPassword, 8)
        )
          throw new SessionError('BAD_REQUEST', 'Senha inválida.');
        await this.identity.changeAuthenticatedPassword(
          source.email,
          currentPassword,
          newPassword,
          () => this.service.check(source)
        );
        source.revoke();
        return {
          statusCode: 204,
          body: null,
          headers: { ...this.privateHeaders(), 'Set-Cookie': this.cookie('', 0) },
        };
      }, false),
      []
    );
  }

  private transitionResponse(result: {
    body: unknown;
    refreshToken?: string;
    maxAge?: number;
  }) {
    return {
      statusCode: 200,
      body: result.body,
      headers: {
        ...this.privateHeaders(),
        ...(result.refreshToken !== undefined && result.maxAge !== undefined
          ? { 'Set-Cookie': this.cookie(result.refreshToken, result.maxAge) }
          : {}),
      },
    };
  }

  private bearer(req: HttpRequest): string {
    const value: unknown = req.headers.authorization;
    if (typeof value !== 'string' || !value.startsWith('Bearer '))
      throw new SessionError('UNAUTHORIZED', 'Sessão ausente.');
    return value.slice(7);
  }

  private proof(req: HttpRequest): string {
    const value: unknown = req.headers['x-context-transition-proof'];
    return typeof value === 'string' ? value : '';
  }

  private operationId(req: HttpRequest): string {
    const value: unknown = req.params.operationId;
    if (typeof value !== 'string' || !validId(value))
      throw new SessionError('BAD_REQUEST', 'Identificador de transição inválido.');
    return value;
  }

  private fields(input: unknown, ...keys: string[]): Record<string, unknown> {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new SessionError('BAD_REQUEST', 'Pedido inválido.');
    const fields = input as Record<string, unknown>;
    if (Object.keys(fields).length !== keys.length || keys.some(key => !(key in fields)))
      throw new SessionError('BAD_REQUEST', 'Pedido inválido.');
    return fields;
  }

  private privateHeaders() {
    return { 'Cache-Control': 'no-store', Pragma: 'no-cache' };
  }
  private cookie(value: string, seconds: number) {
    return `${REFRESH_COOKIE}=${value}; Path=${cookiePath}; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
  }
  private origin(req: HttpRequest) {
    if (!this.allowedOrigins.includes(String(req.headers.origin ?? '')))
      throw new SessionError('FORBIDDEN', 'Origem não autorizada.');
  }
  private validate(input: unknown, context: boolean) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new SessionError('BAD_REQUEST', 'Pedido inválido.');
    const body = input as Record<string, unknown>;
    const allowed = context
      ? ['email', 'password', 'organizationId', 'role']
      : ['email', 'password'];
    if (
      Object.keys(body).some(k => !allowed.includes(k)) ||
      allowed.some(k => body[k] === undefined)
    )
      throw new SessionError('BAD_REQUEST', 'Pedido inválido.');
    if (
      typeof body.email !== 'string' ||
      body.email.length > 254 ||
      !validEmail(body.email) ||
      !this.validPasswordLength(body.password, 8)
    )
      throw new SessionError('BAD_REQUEST', 'E-mail ou senha inválidos.');
    if (
      context &&
      (typeof body.organizationId !== 'string' ||
        !validId(body.organizationId) ||
        !Object.values(RoleUsersEnum).includes(body.role as RoleUsers))
    )
      throw new SessionError('BAD_REQUEST', 'Contexto inválido.');
  }
  private validPasswordLength(value: unknown, minimum: number): value is string {
    if (typeof value !== 'string') return false;
    const length = [...value].length;
    return length >= minimum && length <= 128;
  }

  private safe(
    handler: (req: HttpRequest, requestId: string) => Promise<HttpResponseData>,
    clearOnUnauthorized = true
  ) {
    return async (req: HttpRequest): Promise<HttpResponseData> => {
      const requestId = randomUUID();
      try {
        const response = await handler(req, requestId);
        return {
          ...response,
          headers: { ...response.headers, 'X-Request-Id': requestId },
        };
      } catch (e) {
        const failure = mapErrorToHttp(e);
        const status = failure.statusCode;
        return {
          statusCode: status,
          body: {
            error: {
              requestId,
              code: failure.body.code,
              message: status < 500 ? failure.body.message : 'Erro interno.',
            },
          },
          headers: {
            ...this.privateHeaders(),
            'X-Request-Id': requestId,
            ...(status === 401 && clearOnUnauthorized
              ? { 'Set-Cookie': this.cookie('', 0) }
              : {}),
          },
        };
      }
    };
  }
}
