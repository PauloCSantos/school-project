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
  private readonly identityLocks = new Map<string, Promise<void>>();

  async withIdentityLock<T>(email: string, work: () => Promise<T>): Promise<T> {
    // Coordinate related generations and sessions affected by an account password change.
    const previous = this.identityLocks.get(email);
    let release!: () => void;
    const current = new Promise<void>(resolve => {
      release = resolve;
    });
    this.identityLocks.set(email, current);
    await previous;
    try {
      return await work();
    } finally {
      if (this.identityLocks.get(email) === current) this.identityLocks.delete(email);
      release();
    }
  }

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
  mint(session: Session, lifetimeSeconds = 900, refreshSlot?: string) {
    const refreshToken = this.ports.secrets.refresh();
    const accessToken = this.ports.tokens.sign(
      {
        email: session.email,
        sub: session.email,
        masterId: session.organizationId,
        tenant_id: session.organizationId,
        role: session.role,
        session_id: session.id,
        ...(refreshSlot ? { refreshSlot } : {}),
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
  publishRefresh(session: Session, refreshToken: string, slot?: string): void {
    this.ports.repository.saveRefresh(this.ports.secrets.digest(refreshToken), {
      sessionId: session.id,
      consumed: false,
      slot,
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
  private refreshSlot(session: Session): string | undefined {
    const generation = this.ports.repository.refreshGeneration(session.id);
    return generation ? this.ports.repository.refresh(generation)?.slot : undefined;
  }
  requireRefreshSelection(session: Session, slot?: string, raw?: string): void {
    const { repository, secrets } = this.ports;
    if (
      this.refreshSlot(session) !== slot ||
      (slot && (!raw || secrets.digest(raw) !== repository.refreshGeneration(session.id)))
    )
      throw new SessionError('UNAUTHORIZED', 'Seleção de sessão inválida.');
  }
  async refresh(raw: string, slot?: string) {
    const { repository, secrets, clock } = this.ports;
    const hash = secrets.digest(raw);
    const reference = repository.refresh(hash);
    const source = reference && repository.find(reference.sessionId);
    if (!source || reference.slot !== slot)
      throw new SessionError('UNAUTHORIZED', 'Refresh inválido.');

    return this.withIdentityLock(source.email, async () => {
      if (slot) this.requireRefreshSelection(source, slot, raw);
      const session = await this.check(source);
      if (!session.isValid(clock.now()))
        throw new SessionError('UNAUTHORIZED', 'Sessão inválida ou expirada.');
      if (reference.consumed) {
        if (!slot) session.revoke();
        throw new SessionError('UNAUTHORIZED', 'Refresh reutilizado. Entre novamente.');
      }
      const now = clock.now();
      const lifetime = slot ? Math.min(900, Math.floor((session.expiresAt - now) / 1000)) : 900;
      const expiresIn = slot ? Math.floor(lifetime - (now % 1000) / 1000) : lifetime;
      if (expiresIn < 1) throw new SessionError('UNAUTHORIZED', 'Sessão expirada.');
      const refreshSlot = slot ? secrets.id() : undefined;
      const issued = this.mint(session, lifetime, refreshSlot);
      reference.consumed = true;
      this.publishRefresh(session, issued.refreshToken, refreshSlot);
      return {
        ...issued,
        refreshSlot,
        response: refreshSlot
          ? {
              ...issued.response,
              expiresIn,
              refreshSlot,
              authExpiresAt: new Date(session.expiresAt).toISOString(),
            }
          : issued.response,
      };
    });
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
        claims.role !== session.role ||
        claims.refreshSlot !== this.refreshSlot(session)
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
  async revoke(token: string, slot?: string, raw?: string): Promise<void> {
    const session = this.sessionFromBearer(token);
    await this.withIdentityLock(session.email, async () => {
      this.sessionFromBearer(token);
      this.requireRefreshSelection(session, slot, raw);
      await this.check(session);
      session.revoke();
    });
  }
}
