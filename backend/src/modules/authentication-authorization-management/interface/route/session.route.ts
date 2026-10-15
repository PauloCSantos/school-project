import { randomUUID } from 'crypto';
import {
  ContextualSessionService,
  SessionError,
} from '../../application/services/contextual-session.service';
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
export const sessionOrigins = () =>
  (process.env.SESSION_ALLOWED_ORIGINS ?? 'http://localhost:4200,http://localhost:3000')
    .split(',')
    .map(x => x.trim())
    .filter(Boolean);

export class SessionRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly service: ContextualSessionService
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
        if (!raw) throw new SessionError(401, 'Refresh ausente.');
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
          throw new SessionError(401, 'Sessão ausente.');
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
    if (!sessionOrigins().includes(String(req.headers.origin ?? '')))
      throw new SessionError(403, 'Origem não autorizada.');
  }
  private validate(body: any, context: boolean) {
    const allowed = context
      ? ['email', 'password', 'organizationId', 'role']
      : ['email', 'password'];
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some(k => !allowed.includes(k)) ||
      allowed.some(k => body[k] === undefined)
    )
      throw new SessionError(400, 'Pedido inválido.');
    if (
      typeof body.email !== 'string' ||
      body.email.length > 254 ||
      !validEmail(body.email) ||
      typeof body.password !== 'string' ||
      body.password.length < 8 ||
      body.password.length > 128
    )
      throw new SessionError(400, 'E-mail ou senha inválidos.');
    if (
      context &&
      (!validId(body.organizationId) ||
        !Object.values(RoleUsersEnum).includes(body.role as RoleUsers))
    )
      throw new SessionError(400, 'Contexto inválido.');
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
        const status = e instanceof SessionError ? e.status : 500;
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
