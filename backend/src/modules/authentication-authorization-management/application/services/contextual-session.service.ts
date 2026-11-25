import type { RoleUsers, TokenData } from '@/modules/@shared/type/sharedTypes';
import type { PeopleReferencesFacade } from '@/modules/user-management/application/public';
import { Session } from '../../domain/entity/session.entity';
import { SessionError } from '../errors/session.error';
import type { SessionPorts } from '../ports/contextual-session.ports';

export type SessionResponse = {
  accessToken: string;
  expiresIn: number;
  context: { organizationId: string; role: RoleUsers };
};

/** Coordinates Identity ports and the public People read API, without storage or crypto details. */
export class ContextualSessionService {
  constructor(
    private readonly people: PeopleReferencesFacade,
    private readonly ports: SessionPorts,
    private readonly refreshLifetimeMs = 8 * 60 * 60 * 1000
  ) {
    if (!Number.isFinite(refreshLifetimeMs) || refreshLifetimeMs <= 0)
      throw new Error('Invalid refresh lifetime');
  }
  invalidate(organizationId: string, email: string, role?: RoleUsers): void {
    this.ports.repository.invalidate(organizationId, email, role);
  }
  async eligible(email: string, organizationId: string, role: RoleUsers) {
    const credential = await this.ports.credentials.current(email);
    const member = (await this.people.membershipOptions({ email })).find(
      member =>
        member.organizationId === organizationId &&
        member.role === role &&
        member.eligible
    );
    if (!credential?.active || !member)
      throw new SessionError('FORBIDDEN', 'Contexto indisponível.');
    return { credential, membership: JSON.stringify(member) };
  }
  async discover(email: string, password: string) {
    email = email.trim().toLowerCase();
    await this.authenticate(email, password);
    return this.optionsFor(email);
  }
  async optionsFor(email: string) {
    const contexts = new Map<string, RoleUsers[]>();
    for (const option of await this.people.membershipOptions({ email })) {
      if (!option.eligible) continue;
      const roles = contexts.get(option.organizationId) ?? [];
      if (!roles.includes(option.role)) roles.push(option.role);
      contexts.set(option.organizationId, roles);
    }
    return {
      data: [...contexts].map(([organizationId, roles]) => ({ organizationId, roles })),
    };
  }
  private async authenticate(email: string, password: string) {
    if (!(await this.ports.credentials.authenticate(email, password))?.active)
      throw new SessionError('UNAUTHORIZED', 'Credenciais inválidas.');
  }
  async create(email: string, password: string, organizationId: string, role: RoleUsers) {
    email = email.trim().toLowerCase();
    await this.authenticate(email, password);
    return this.createFor(email, organizationId, role);
  }
  /** Compatibility login is composed with this same session producer, never a second token rule. */
  async createFor(email: string, organizationId: string, role: RoleUsers) {
    this.ports.repository.prune(this.ports.clock.now());
    const { credential, membership } = await this.eligible(email, organizationId, role);
    const session = new Session(
      this.ports.secrets.id(),
      email,
      organizationId,
      role,
      credential.fingerprint,
      membership,
      this.ports.clock.now() + this.refreshLifetimeMs
    );
    this.ports.repository.save(session);
    return this.issue(session);
  }
  private issue(session: Session) {
    const issued = this.mint(session);
    this.publishRefresh(session, issued.refreshToken);
    return issued;
  }
  mint(session: Session, lifetimeSeconds = 900) {
    const refreshToken = this.ports.secrets.refresh();
    const accessToken = this.ports.tokens.sign(
      {
        email: session.email,
        sub: session.email,
        masterId: session.organizationId,
        tenant_id: session.organizationId,
        role: session.role,
        session_id: session.id,
      },
      lifetimeSeconds
    );
    const response: SessionResponse = {
      accessToken,
      expiresIn: lifetimeSeconds,
      context: { organizationId: session.organizationId, role: session.role },
    };
    return {
      response,
      refreshToken,
      maxAge: Math.max(
        0,
        Math.floor((session.expiresAt - this.ports.clock.now()) / 1000)
      ),
    };
  }
  publishRefresh(session: Session, refreshToken: string): void {
    this.ports.repository.saveRefresh(this.ports.secrets.digest(refreshToken), {
      sessionId: session.id,
      consumed: false,
    });
  }
  async check(session: Session | undefined): Promise<Session> {
    if (!session?.isValid(this.ports.clock.now()))
      throw new SessionError('UNAUTHORIZED', 'Sessão inválida ou expirada.');
    try {
      const current = await this.eligible(
        session.email,
        session.organizationId,
        session.role
      );
      if (
        !session.matches(current.credential.fingerprint, current.membership) ||
        !session.isValid(this.ports.clock.now())
      ) {
        session.revoke();
        throw new SessionError('UNAUTHORIZED', 'Vínculo alterado.');
      }
      return session;
    } catch (error) {
      // Only expected eligibility refusals become authentication failures; technical errors stay safe 500s.
      if (!(error instanceof SessionError)) throw error;
      session.revoke();
      throw new SessionError('UNAUTHORIZED', 'Sessão indisponível. Entre novamente.');
    }
  }
  async refresh(raw: string) {
    const reference = this.ports.repository.refresh(this.ports.secrets.digest(raw));
    if (!reference) throw new SessionError('UNAUTHORIZED', 'Refresh inválido.');
    const session = await this.check(this.ports.repository.find(reference.sessionId));
    // No await between consumption and issuance: one refresh secret can rotate only once.
    if (!session.isValid(this.ports.clock.now()))
      throw new SessionError('UNAUTHORIZED', 'Sessão inválida ou expirada.');
    if (reference.consumed) {
      session.revoke();
      throw new SessionError('UNAUTHORIZED', 'Refresh reutilizado. Entre novamente.');
    }
    const issued = this.mint(session);
    reference.consumed = true;
    this.publishRefresh(session, issued.refreshToken);
    return issued;
  }
  sessionFromBearer(token: string): Session {
    try {
      const claims = this.ports.tokens.verify(token);
      const session = this.ports.repository.find(claims.session_id);
      if (
        !session ||
        claims.sub !== session.email ||
        claims.email !== session.email ||
        claims.masterId !== session.organizationId ||
        claims.tenant_id !== session.organizationId ||
        claims.role !== session.role
      )
        throw new SessionError('UNAUTHORIZED', 'Sessão inválida.');
      return session;
    } catch {
      throw new SessionError('UNAUTHORIZED', 'Sessão inválida ou expirada.');
    }
  }
  async validateAccess(token: string): Promise<TokenData | null> {
    try {
      const session = await this.check(this.sessionFromBearer(token));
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
    if (!context?.sessionId) throw new SessionError('UNAUTHORIZED', 'Sessão inválida.');
    this.ports.repository.find(context.sessionId)!.revoke();
  }
}
