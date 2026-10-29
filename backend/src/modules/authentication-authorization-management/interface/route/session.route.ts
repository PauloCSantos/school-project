import { randomUUID } from 'crypto';
import { ContextualSessionService } from '../../application/services/contextual-session.service';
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
    private readonly allowedOrigins: readonly string[]
  ) {}
  routes(): void {
    const path = '/api/v1/auth';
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
      typeof body.password !== 'string' ||
      body.password.length < 8 ||
      body.password.length > 128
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
  private safe(handler: (req: HttpRequest) => Promise<HttpResponseData>) {
    return async (req: HttpRequest): Promise<HttpResponseData> => {
      const requestId = randomUUID();
      try {
        const response = await handler(req);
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
              code:
                status === 401
                  ? 'UNAUTHORIZED'
                  : status === 403
                    ? 'FORBIDDEN'
                    : status === 400
                      ? 'BAD_REQUEST'
                      : 'INTERNAL_ERROR',
              message: e instanceof SessionError ? e.message : 'Erro interno.',
            },
          },
          headers: {
            ...this.privateHeaders(),
            'X-Request-Id': requestId,
            ...(status === 401 ? { 'Set-Cookie': this.cookie('', 0) } : {}),
          },
        };
      }
    };
  }
}
