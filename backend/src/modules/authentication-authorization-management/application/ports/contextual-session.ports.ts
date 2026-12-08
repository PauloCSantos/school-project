import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import type { ContextTransition } from '../../domain/entity/context-transition.entity';
import type { Session } from '../../domain/entity/session.entity';

export type CredentialProof = { fingerprint: string; active: boolean };
export interface SessionCredentials {
  authenticate(email: string, password: string): Promise<CredentialProof | null>;
  current(email: string): Promise<CredentialProof | null>;
}
export interface SessionClock {
  now(): number;
}
export interface SessionSecrets {
  id(): string;
  refresh(): string;
  digest(value: string): string;
}
export type SessionClaims = {
  sub: string;
  email: string;
  masterId: string;
  tenant_id: string;
  role: RoleUsers;
  session_id: string;
  refreshSlot?: string;
};
export interface SessionTokens {
  sign(claims: SessionClaims, lifetimeSeconds: number): string;
  verify(token: string): SessionClaims;
}
export type RefreshReference = { sessionId: string; consumed: boolean; slot?: string };
export type ExpiredTransitionReference = Pick<
  ContextTransition,
  'email' | 'sourceSessionId' | 'authExpiresAt'
>;
export interface SessionRepository {
  find(id: string): Session | undefined;
  save(session: Session): void;
  refresh(hash: string): RefreshReference | undefined;
  saveRefresh(hash: string, reference: RefreshReference): void;
  refreshGeneration(sessionId: string): string | undefined;
  findTransition(id: string): ContextTransition | undefined;
  expiredTransition(id: string): ExpiredTransitionReference | undefined;
  findPreparation(
    sessionId: string,
    generation: string,
    key: string
  ): ContextTransition | undefined;
  saveTransition(transition: ContextTransition): void;
  prune(now: number): void;
  invalidate(organizationId: string, email: string, role?: RoleUsers): void;
}
export type SessionPorts = {
  credentials: SessionCredentials;
  clock: SessionClock;
  secrets: SessionSecrets;
  tokens: SessionTokens;
  repository: SessionRepository;
};
