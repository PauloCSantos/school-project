import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import type {
  ExpiredTransitionReference,
  RefreshReference,
  SessionRepository,
} from '../../../application/ports/contextual-session.ports';
import type { ContextTransition } from '../../../domain/entity/context-transition.entity';
import { Session } from '../../../domain/entity/session.entity';

/** Ephemeral sessions, refresh references and operation-scoped recovery records. */
export class MemorySessionRepository implements SessionRepository {
  private readonly sessions = new Map<string, Session>();
  private readonly refreshTokens = new Map<string, RefreshReference>();
  private readonly generations = new Map<string, string>();
  private readonly transitions = new Map<string, ContextTransition>();
  private readonly expiredTransitions = new Map<string, ExpiredTransitionReference>();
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
    this.generations.set(reference.sessionId, hash);
  }
  refreshGeneration(sessionId: string): string | undefined {
    return this.generations.get(sessionId);
  }
  findTransition(id: string): ContextTransition | undefined {
    return this.transitions.get(id);
  }
  expiredTransition(id: string): ExpiredTransitionReference | undefined {
    return this.expiredTransitions.get(id);
  }
  findPreparation(
    sessionId: string,
    generation: string,
    key: string
  ): ContextTransition | undefined {
    return [...this.transitions.values()].find(
      transition =>
        transition.sourceSessionId === sessionId &&
        transition.sourceGeneration === generation &&
        transition.key === key
    );
  }
  saveTransition(transition: ContextTransition): void {
    this.transitions.set(transition.id, transition);
  }
  prune(now: number): void {
    for (const [id, session] of this.sessions)
      if (session.expiresAt <= now) {
        this.sessions.delete(id);
        this.generations.delete(id);
      }
    for (const [hash, reference] of this.refreshTokens)
      if (!this.sessions.has(reference.sessionId)) this.refreshTokens.delete(hash);
    for (const [id, transition] of this.transitions) {
      if (transition.stateAt(now) !== 'expired') continue;
      this.transitions.delete(id);
      const { email, sourceSessionId, authExpiresAt } = transition;
      if (now < authExpiresAt)
        this.expiredTransitions.set(id, { email, sourceSessionId, authExpiresAt });
    }
    for (const [id, reference] of this.expiredTransitions)
      if (now >= reference.authExpiresAt) this.expiredTransitions.delete(id);
  }
  invalidate(organizationId: string, email: string, role?: RoleUsers): void {
    for (const session of this.sessions.values()) {
      if (
        session.email === email &&
        session.organizationId === organizationId &&
        (role === undefined || role === session.role)
      )
        session.invalidateOrigin();
    }
  }
}
