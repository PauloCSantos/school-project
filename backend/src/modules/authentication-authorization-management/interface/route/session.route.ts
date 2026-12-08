import { randomUUID } from 'crypto';
import { ContextualSessionService } from '../../application/services/contextual-session.service';
import type { ContextTransitionService } from '../../application/services/context-transition.service';
import type { IdentityCredentials } from '../../application/services/identity-credentials.facade';
import {
  ContextRevalidationUnavailable,
  SessionError,
} from '../../application/errors/session.error';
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
const refreshSlotHeader = 'x-context-refresh-slot';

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
      this.safe(
        async req => {
          this.origin(req);
          this.validate(req.body, true);
          const result = await this.service.create(
            req.body.email,
            req.body.password,
            req.body.organizationId,
            req.body.role,
            req.body.sessionMode === 'slot'
          );
          return {
            statusCode: 201,
            body: result.response,
            headers: {
              ...this.privateHeaders(),
              'Set-Cookie': this.cookie(
                result.refreshToken,
                result.maxAge,
                result.refreshSlot
              ),
            },
          };
        },
        req => req.body?.sessionMode !== 'slot'
      ),
      []
    );
    this.server.post(
      path + '/sessions/refresh',
      this.safe(
        async req => {
          this.origin(req);
          const slot = this.refreshSlot(req);
          const migrate = this.migration(req.body, slot);
          const raw = this.refreshCookie(req, slot);
          if (!raw) throw new SessionError('UNAUTHORIZED', 'Refresh ausente.');
          const result = await this.service.refresh(raw, slot, migrate);
          return {
            statusCode: 200,
            body: result.response,
            headers: {
              ...this.privateHeaders(),
              'Set-Cookie': this.cookie(
                result.refreshToken,
                result.maxAge,
                result.refreshSlot
              ),
            },
          };
        },
        req =>
          req.headers[refreshSlotHeader] === undefined && req.body?.sessionMode !== 'slot'
      ),
      []
    );
    this.server.delete(
      path + '/sessions/current',
      this.safe(async req => {
        this.origin(req);
        const slot = this.refreshSlot(req);
        if (slot) await this.service.revokeSlot(slot, this.refreshCookie(req, slot));
        else await this.service.revoke(this.bearer(req));
        return {
          statusCode: 204,
          body: null,
          headers: { ...this.privateHeaders(), 'Set-Cookie': this.cookie('', 0, slot) },
        };
      }, false),
      []
    );
  }
  private transitionRoutes(path: string): void {
    const operations = path + '/context-transitions';
    this.server.get(
      path + '/context-options',
      this.safe(async req => {
        const slot = this.refreshSlot(req);
        if (slot) {
          const body = await this.service.slotOptions(
            slot,
            this.refreshCookie(req, slot)
          );
          return { statusCode: 200, body, headers: this.privateHeaders() };
        }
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
          this.transitionAuthentication(req),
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
          this.transitionAuthentication(req),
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
        if (req.headers.origin !== undefined) this.origin(req);
        const body = await this.transitions.receipt(
          this.operationId(req),
          this.proof(req),
          requestId
        );
        return { statusCode: 200, body, headers: this.privateHeaders() };
      }, false),
      []
    );
    this.server.post(
      operations + '/:operationId/session',
      this.safe(async req => {
        this.origin(req);
        const slot = this.refreshSlot(req);
        const raw = this.refreshCookie(req, slot);
        if (!raw)
          throw new SessionError('UNAUTHORIZED', 'Credencial de retomada ausente.');
        const result = await this.transitions.resume(
          this.operationId(req),
          this.proof(req),
          raw,
          slot
        );
        return this.transitionResponse(result);
      }, false),
      []
    );
    this.server.delete(
      operations + '/:operationId/session',
      this.safe(async req => {
        if (req.headers.origin !== undefined) this.origin(req);
        await this.transitions.revokeDestination(this.operationId(req), this.proof(req));
        return { statusCode: 204, body: null, headers: this.privateHeaders() };
      }, false),
      []
    );
    this.server.put(
      path + '/credentials/password',
      this.safe(async req => {
        this.origin(req);
        const bearer = this.bearer(req);
        const source = this.service.sessionFromBearer(bearer);
        const slot = this.refreshSlot(req);
        const raw = this.refreshCookie(req, slot);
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
        await this.service.withIdentityLock(source.email, async () => {
          const revalidate = async () => {
            this.service.sessionFromBearer(bearer);
            this.service.requireRefreshSelection(source, slot, raw);
            await this.service.check(source, true);
          };
          await revalidate();
          await this.identity.changeAuthenticatedPassword(
            source.email,
            currentPassword,
            newPassword,
            revalidate
          );
          source.revoke();
        });
        return {
          statusCode: 204,
          body: null,
          headers: { ...this.privateHeaders(), 'Set-Cookie': this.cookie('', 0, slot) },
        };
      }, false),
      []
    );
  }

  private transitionResponse(result: {
    body: unknown;
    refreshToken: string;
    refreshSlot: string;
    maxAge: number;
  }) {
    return {
      statusCode: 200,
      body: result.body,
      headers: {
        ...this.privateHeaders(),
        'Set-Cookie': this.cookie(result.refreshToken, result.maxAge, result.refreshSlot),
      },
    };
  }

  private transitionAuthentication(req: HttpRequest) {
    const slot = this.refreshSlot(req);
    if (slot) {
      this.origin(req);
      return { mode: 'slot', slot, cookie: this.refreshCookie(req, slot) } as const;
    }
    return { mode: 'bearer', bearer: this.bearer(req) } as const;
  }

  private migration(body: unknown, slot?: string): boolean {
    if (body === undefined) return false;
    if (
      body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      !Object.keys(body).length
    )
      return false;
    if (!slot && this.fields(body, 'sessionMode').sessionMode === 'slot') return true;
    throw new SessionError('BAD_REQUEST', 'Modo de renovação inválido.');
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
  private refreshSlot(req: HttpRequest): string | undefined {
    const slot: unknown = req.headers[refreshSlotHeader];
    if (slot === undefined) return undefined;
    if (typeof slot !== 'string' || !validId(slot))
      throw new SessionError('UNAUTHORIZED', 'Seletor de renovação inválido.');
    return slot;
  }
  private cookieName(slot?: string): string {
    return slot ? `${REFRESH_COOKIE}-${slot}` : REFRESH_COOKIE;
  }
  private refreshCookie(req: HttpRequest, slot?: string): string | undefined {
    const prefix = this.cookieName(slot) + '=';
    const values = String(req.headers.cookie ?? '')
      .split(';')
      .map(value => value.trim())
      .filter(value => value.startsWith(prefix));
    return values.length === 1 ? values[0].slice(prefix.length) : undefined;
  }
  private cookie(value: string, seconds: number, slot?: string) {
    return `${this.cookieName(
      slot
    )}=${value}; Path=${cookiePath}; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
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
      Object.keys(body).some(
        k => !allowed.includes(k) && !(context && k === 'sessionMode')
      ) ||
      allowed.some(k => body[k] === undefined) ||
      ('sessionMode' in body && body.sessionMode !== 'slot')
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
    clearOnUnauthorized: boolean | ((req: HttpRequest) => boolean) = true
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
        const failure =
          e instanceof ContextRevalidationUnavailable
            ? { statusCode: 503, body: { code: e.code, message: e.message } }
            : mapErrorToHttp(e);
        const status = failure.statusCode;
        const clearCookie =
          status === 401 &&
          (typeof clearOnUnauthorized === 'boolean'
            ? clearOnUnauthorized
            : clearOnUnauthorized(req));
        return {
          statusCode: status,
          body: {
            error: {
              requestId,
              code: failure.body.code,
              message:
                status < 500 || e instanceof ContextRevalidationUnavailable
                  ? failure.body.message
                  : 'Erro interno.',
            },
          },
          headers: {
            ...this.privateHeaders(),
            'X-Request-Id': requestId,
            ...(clearCookie ? { 'Set-Cookie': this.cookie('', 0) } : {}),
          },
        };
      }
    };
  }
}
