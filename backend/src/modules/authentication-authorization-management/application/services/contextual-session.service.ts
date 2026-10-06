import { createHash, randomBytes, randomUUID } from 'crypto';
import jwt, { JwtPayload } from 'jsonwebtoken';
import AuthUserGateway from '../gateway/user.gateway';
import TenantGateway from '../gateway/tenant.gateway';
import { RoleUsers, TokenData } from '@/modules/@shared/type/sharedTypes';
import TokenService from '../../infrastructure/services/token.service';

export class SessionError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}
export type SessionResponse = {
  accessToken: string;
  expiresIn: number;
  context: { organizationId: string; role: RoleUsers };
};
type Session = {
  id: string;
  email: string;
  organizationId: string;
  role: RoleUsers;
  credentialHash: string;
  membership: string;
  expiresAt: number;
  revoked: boolean;
};
type Refresh = { sessionId: string; consumed: boolean };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/** One shared, ephemeral R1 store. Refresh secrets are never retained, only hashes. */
export class ContextualSessionService {
  private readonly sessions = new Map<string, Session>();
  private readonly refreshTokens = new Map<string, Refresh>();
  constructor(
    private readonly credentials: AuthUserGateway,
    private readonly tenants: TenantGateway,
    private readonly secret: string,
    private readonly refreshLifetimeMs = 8 * 60 * 60 * 1000
  ) {
    if (!Number.isFinite(refreshLifetimeMs) || refreshLifetimeMs <= 0)
      throw new Error('Invalid refresh lifetime');
    tenants.onMembershipChange?.((organizationId, email, role) => {
      for (const session of this.sessions.values())
        if (
          session.organizationId === organizationId &&
          session.email === email &&
          (role === undefined || role === session.role)
        )
          session.revoked = true;
    });
  }

  bind(tokens: TokenService): void {
    tokens.configureSessions({
      validate: token => this.validateAccess(token),
      issue: async (user, organizationId, role) =>
        (await this.createFor(user.email, organizationId, role)).response.accessToken,
    });
  }

  private async eligible(email: string, organizationId: string, role: RoleUsers) {
    const credential = await this.credentials.find(email);
    const tenant = await this.tenants.find(organizationId);
    const members = tenant?.tenantUserRolesMap.get(email) ?? [];
    const member = members.find(m => m.role === role && m.isActive && !m.isPending);
    if (!credential || !credential.isActive || credential.isPending || !member)
      throw new SessionError(403, 'Contexto indisponível.');
    return {
      credential,
      membership: JSON.stringify({ role: member.role, state: member.state }),
    };
  }

  async discover(email: string, password: string) {
    email = email.trim().toLowerCase();
    await this.authenticate(email, password);
    const tenants = await this.tenants.findByEmail(email);
    return {
      data: tenants
        .map(t => ({
          organizationId: t.id,
          roles: Array.from(
            new Set(
              (t.tenantUserRolesMap.get(email) ?? [])
                .filter(m => m.isActive && !m.isPending)
                .map(m => m.role)
            )
          ),
        }))
        .filter(t => t.roles.length > 0),
    };
  }

  private async authenticate(email: string, password: string) {
    const user = await this.credentials.find(email);
    if (
      !user ||
      !user.isActive ||
      user.isPending ||
      !(await user.comparePassword(password))
    )
      throw new SessionError(401, 'Credenciais inválidas.');
    return user;
  }

  async create(email: string, password: string, organizationId: string, role: RoleUsers) {
    email = email.trim().toLowerCase();
    await this.authenticate(email, password);
    return this.createFor(email, organizationId, role);
  }

  private prune(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions)
      if (session.expiresAt <= now) this.sessions.delete(id);
    for (const [hash, token] of this.refreshTokens)
      if (!this.sessions.has(token.sessionId)) this.refreshTokens.delete(hash);
  }

  private async createFor(email: string, organizationId: string, role: RoleUsers) {
    this.prune();
    const { credential, membership } = await this.eligible(email, organizationId, role);
    const session: Session = {
      id: randomUUID(),
      email,
      organizationId,
      role,
      credentialHash: digest(credential.password),
      membership,
      expiresAt: Date.now() + this.refreshLifetimeMs,
      revoked: false,
    };
    this.sessions.set(session.id, session);
    return this.issue(session);
  }

  private issue(session: Session) {
    const refreshToken = randomBytes(32).toString('base64url');
    this.refreshTokens.set(digest(refreshToken), {
      sessionId: session.id,
      consumed: false,
    });
    const accessToken = jwt.sign(
      {
        email: session.email,
        masterId: session.organizationId,
        tenant_id: session.organizationId,
        role: session.role,
        session_id: session.id,
      },
      this.secret,
      {
        algorithm: 'HS256',
        subject: session.email,
        issuer: 'schoolproject',
        audience: 'schoolproject-api',
        expiresIn: 900,
        jwtid: randomUUID(),
      }
    );
    const response: SessionResponse = {
      accessToken,
      expiresIn: 900,
      context: { organizationId: session.organizationId, role: session.role },
    };
    return {
      response,
      refreshToken,
      maxAge: Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000)),
    };
  }

  private async check(session: Session | undefined): Promise<Session> {
    if (!session || session.revoked || session.expiresAt <= Date.now())
      throw new SessionError(401, 'Sessão inválida ou expirada.');
    try {
      const current = await this.eligible(
        session.email,
        session.organizationId,
        session.role
      );
      if (
        digest(current.credential.password) !== session.credentialHash ||
        current.membership !== session.membership
      )
        throw new SessionError(401, 'Vínculo alterado.');
      if (session.revoked || session.expiresAt <= Date.now())
        throw new SessionError(401, 'Sessão encerrada.');
      return session;
    } catch {
      session.revoked = true;
      throw new SessionError(401, 'Sessão indisponível. Entre novamente.');
    }
  }

  async refresh(raw: string) {
    const reference = this.refreshTokens.get(digest(raw));
    if (!reference) throw new SessionError(401, 'Refresh inválido.');
    const session = await this.check(this.sessions.get(reference.sessionId));
    // No await between consumption and issuance: only one request can rotate a token.
    if (reference.consumed) {
      session.revoked = true;
      throw new SessionError(401, 'Refresh reutilizado. Entre novamente.');
    }
    reference.consumed = true;
    return this.issue(session);
  }

  private decode(token: string): JwtPayload {
    return jwt.verify(token, this.secret, {
      algorithms: ['HS256'],
      issuer: 'schoolproject',
      audience: 'schoolproject-api',
    }) as JwtPayload;
  }
  async validateAccess(token: string): Promise<TokenData | null> {
    try {
      const claims = this.decode(token);
      const session = await this.check(this.sessions.get(claims.session_id));
      if (
        claims.sub !== session.email ||
        claims.email !== session.email ||
        claims.masterId !== session.organizationId ||
        claims.tenant_id !== session.organizationId ||
        claims.role !== session.role
      )
        return null;
      return {
        email: session.email,
        masterId: session.organizationId,
        role: session.role,
        sessionId: session.id,
      };
    } catch {
      return null;
    }
  }
  async revoke(token: string): Promise<void> {
    const context = await this.validateAccess(token);
    if (!context?.sessionId) throw new SessionError(401, 'Sessão inválida.');
    this.sessions.get(context.sessionId)!.revoked = true;
  }
}
