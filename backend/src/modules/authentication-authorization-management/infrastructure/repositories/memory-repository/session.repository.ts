import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import type {
  RefreshReference,
  SessionRepository,
} from '../../../application/ports/contextual-session.ports';
import { Session } from '../../../domain/entity/session.entity';

/** R1 ephemeral security state; only refresh digests are retained, including reuse tombstones. */
export class MemorySessionRepository implements SessionRepository {
  private readonly sessions = new Map<string, Session>();
  private readonly refreshTokens = new Map<string, RefreshReference>();
  find(id: string): Session | undefined {
    return this.sessions.get(id);
  }
  save(session: Session): void {
    this.sessions.set(session.id, session);
  }
  refresh(hash: string): RefreshReference | undefined {
    return this.refreshTokens.get(hash);
  }
  saveRefresh(hash: string, reference: RefreshReference): void {
    this.refreshTokens.set(hash, reference);
  }
  prune(now: number): void {
    for (const [id, session] of this.sessions)
      if (session.expiresAt <= now) this.sessions.delete(id);
    for (const [hash, reference] of this.refreshTokens)
      if (!this.sessions.has(reference.sessionId)) this.refreshTokens.delete(hash);
  }
  invalidate(organizationId: string, email: string, role?: RoleUsers): void {
    for (const session of this.sessions.values())
      if (
        session.organizationId === organizationId &&
        session.email === email &&
        (role === undefined || role === session.role)
      )
        session.revoke();
  }
}
