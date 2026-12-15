import type { RoleUsers, TokenData } from '@/modules/@shared/type/sharedTypes';
import type {
  MembershipEligibility,
  PeopleReferencesFacade,
} from '@/modules/user-management/application/public';
import { Session } from '../../domain/entity/session.entity';
import { ContextRevalidationUnavailable, SessionError } from '../errors/session.error';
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
    const member = this.findMembership(
      await this.people.membershipOptions({ email }),
      organizationId,
      role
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
    return this.contextOptions(await this.people.membershipOptions({ email }));
  }
  private findMembership(
    options: MembershipEligibility[],
    organizationId: string,
    role: RoleUsers
  ) {
    return options.find(
      member =>
        member.organizationId === organizationId &&
        member.role === role &&
        member.eligible
    );
  }
  private contextOptions(options: MembershipEligibility[], omit?: Session) {
    const contexts = new Map<string, RoleUsers[]>();
    for (const option of options) {
      if (
        !option.eligible ||
        (omit?.organizationId === option.organizationId && omit.role === option.role)
      )
        continue;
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
  async create(
    email: string,
    password: string,
    organizationId: string,
    role: RoleUsers,
    isolated = false
  ) {
    email = email.trim().toLowerCase();
    return this.withIdentityLock(email, async () => {
      await this.authenticate(email, password);
      return this.createFor(email, organizationId, role, isolated);
    });
  }
  /** Compatibility login is composed with this same session producer, never a second token rule. */
  async createFor(
    email: string,
    organizationId: string,
    role: RoleUsers,
    isolated = false
  ) {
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
    const issued = this.issueContext(session, isolated);
    this.ports.repository.save(session);
    this.publishRefresh(session, issued.refreshToken, issued.refreshSlot);
    return issued;
  }
  private issueContext(session: Session, isolated: boolean) {
    const now = this.ports.clock.now();
    const lifetime = isolated
      ? Math.min(900, Math.floor((session.expiresAt - now) / 1000))
      : 900;
    const expiresIn = isolated ? Math.floor(lifetime - (now % 1000) / 1000) : lifetime;
    if (expiresIn < 1) throw new SessionError('UNAUTHORIZED', 'Sessão expirada.');
    const refreshSlot = isolated ? this.ports.secrets.id() : undefined;
    const issued = this.mint(session, lifetime, refreshSlot);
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
  private requireAuthentication(
    session: Session | undefined
  ): asserts session is Session {
    if (!session?.isValid(this.ports.clock.now()))
      throw new SessionError('UNAUTHORIZED', 'Sessão inválida ou expirada.');
  }
  private async readAuthority<T>(read: () => Promise<T>, isolated: boolean): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (isolated) throw new ContextRevalidationUnavailable();
      throw error;
    }
  }
  async checkAuthentication(
    session: Session | undefined,
    isolated: boolean,
    record = true
  ) {
    this.requireAuthentication(session);
    const credential = await this.readAuthority(
      () => this.ports.credentials.current(session.email),
      isolated
    );
    this.requireAuthentication(session);
    if (!credential?.active || !session.matchesCredential(credential.fingerprint)) {
      if (record) session.revoke();
      throw new SessionError('UNAUTHORIZED', 'Sessão indisponível. Entre novamente.');
    }
    return credential;
  }
  async selectionAuthority(session: Session, isolated: boolean, recordOrigin = true) {
    const credential = await this.checkAuthentication(session, isolated, recordOrigin);
    const options = await this.readAuthority(
      () => this.people.membershipOptions({ email: session.email }),
      isolated
    );
    this.requireAuthentication(session);
    const origin = this.findMembership(options, session.organizationId, session.role);
    const originStatus =
      session.originStatus === 'eligible' &&
      origin &&
      session.matchesMembership(JSON.stringify(origin))
        ? 'eligible'
        : 'ineligible';
    if (recordOrigin && originStatus === 'ineligible') session.invalidateOrigin();
    return { originStatus, credential, options } as const;
  }
  destinationMembership(
    options: MembershipEligibility[],
    organizationId: string,
    role: RoleUsers
  ) {
    const destination = this.findMembership(options, organizationId, role);
    if (!destination) throw new SessionError('FORBIDDEN', 'Contexto indisponível.');
    return JSON.stringify(destination);
  }
  async check(session: Session | undefined, reportUnavailable = false): Promise<Session> {
    this.requireAuthentication(session);
    const { originStatus } = await this.selectionAuthority(session, reportUnavailable);
    this.requireAuthentication(session);
    if (originStatus === 'ineligible')
      throw new SessionError('UNAUTHORIZED', 'Sessão indisponível. Entre novamente.');
    return session;
  }
  async slotOptions(slot: string, raw: string | undefined) {
    const source = this.sessionFromSlot(slot, raw);
    return this.withIdentityLock(source.email, async () => {
      this.requireRefreshSelection(source, slot, raw);
      const { originStatus, options } = await this.selectionAuthority(source, true);
      return {
        ...this.contextOptions(
          options,
          originStatus === 'ineligible' ? source : undefined
        ),
        originStatus,
      };
    });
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
  sessionFromSlot(slot: string, raw: string | undefined): Session {
    const { repository, secrets } = this.ports;
    const reference = raw ? repository.refresh(secrets.digest(raw)) : undefined;
    const session = reference && repository.find(reference.sessionId);
    if (!session || reference.consumed || reference.slot !== slot)
      throw new SessionError('UNAUTHORIZED', 'Seleção de sessão inválida.');
    this.requireRefreshSelection(session, slot, raw);
    return session;
  }
  async refresh(raw: string, slot?: string, migrate = false) {
    const { repository, secrets, clock } = this.ports;
    const hash = secrets.digest(raw);
    const reference = repository.refresh(hash);
    const source = reference && repository.find(reference.sessionId);
    if (!source || reference.slot !== slot)
      throw new SessionError('UNAUTHORIZED', 'Refresh inválido.');

    return this.withIdentityLock(source.email, async () => {
      const isolated = Boolean(slot) || migrate;
      if (slot) this.requireRefreshSelection(source, slot, raw);
      if (
        migrate &&
        (reference.consumed || repository.refreshGeneration(source.id) !== hash)
      )
        throw new SessionError('UNAUTHORIZED', 'Refresh inválido.');
      const { originStatus } = await this.selectionAuthority(source, isolated);
      if (originStatus === 'ineligible' && !migrate)
        throw new SessionError('UNAUTHORIZED', 'Vínculo indisponível.');
      if (reference.consumed) {
        if (!isolated && !this.refreshSlot(source)) source.revoke();
        throw new SessionError('UNAUTHORIZED', 'Refresh reutilizado. Entre novamente.');
      }
      if (originStatus === 'ineligible') {
        const refreshSlot = secrets.id();
        const refreshToken = secrets.refresh();
        const maxAge = Math.floor((source.expiresAt - clock.now()) / 1000);
        if (maxAge < 1) throw new SessionError('UNAUTHORIZED', 'Sessão expirada.');
        reference.consumed = true;
        this.publishRefresh(source, refreshToken, refreshSlot);
        return {
          refreshSlot,
          refreshToken,
          maxAge,
          response: {
            originStatus,
            refreshSlot,
            authExpiresAt: new Date(source.expiresAt).toISOString(),
          },
        };
      }
      const issued = this.issueContext(source, isolated);
      reference.consumed = true;
      this.publishRefresh(source, issued.refreshToken, issued.refreshSlot);
      return issued;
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
  async revoke(token: string): Promise<void> {
    const session = this.sessionFromBearer(token);
    await this.withIdentityLock(session.email, async () => {
      this.sessionFromBearer(token);
      this.requireRefreshSelection(session);
      await this.check(session);
      session.revoke();
    });
  }
  async revokeSlot(slot: string, raw: string | undefined): Promise<void> {
    const session = this.sessionFromSlot(slot, raw);
    await this.withIdentityLock(session.email, async () => {
      this.requireRefreshSelection(session, slot, raw);
      await this.checkAuthentication(session, false);
      session.revoke();
    });
  }
}
