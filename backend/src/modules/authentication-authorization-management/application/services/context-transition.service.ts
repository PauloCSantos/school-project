import { timingSafeEqual } from 'crypto';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import {
  ContextTransition,
  TransitionDestination,
} from '../../domain/entity/context-transition.entity';
import { Session } from '../../domain/entity/session.entity';
import { SessionError } from '../errors/session.error';
import type { SessionPorts } from '../ports/contextual-session.ports';
import type { ContextualSessionService } from './contextual-session.service';

const proofLifetimeMs = 15 * 60 * 1000;

export class ContextTransitionService {
  constructor(
    private readonly sessions: ContextualSessionService,
    private readonly ports: SessionPorts
  ) {}

  async prepare(bearer: string, destination: TransitionDestination, key: string) {
    const { repository, clock, secrets } = this.ports;
    const source = this.sessions.sessionFromBearer(bearer);
    const generation = this.generation(source);
    await this.sessions.check(source);
    await this.sessions.eligible(
      source.email,
      destination.organizationId,
      destination.role
    );
    const now = clock.now();
    this.requireGeneration(source, generation, now);
    repository.prune(now);
    let operation = repository.findPreparation(source.id, generation, key);
    if (operation) {
      if (
        operation.destination.organizationId !== destination.organizationId ||
        operation.destination.role !== destination.role
      )
        throw new AppError(
          ErrorKindEnum.CONFLICT,
          'IDEMPOTENCY_CONFLICT',
          'A chave já foi usada com outro destino.'
        );
    } else {
      operation = new ContextTransition(
        secrets.id(),
        source.email,
        source.id,
        generation,
        key,
        destination,
        secrets.refresh(),
        Math.min(now + proofLifetimeMs, source.expiresAt),
        source.expiresAt
      );
      repository.saveTransition(operation);
    }
    return {
      ...this.pending(operation),
      proof: operation.proof,
      authExpiresAt: new Date(operation.authExpiresAt).toISOString(),
    };
  }

  async confirm(bearer: string, id: string, proof: string) {
    const source = this.sessions.sessionFromBearer(bearer);
    return this.sessions.withIdentityLock(source.email, () =>
      this.confirmSource(this.sessions.sessionFromBearer(bearer), id, proof)
    );
  }

  private async confirmSource(source: Session, id: string, proof: string) {
    const operation = this.find(id, proof, source);
    this.requireGeneration(source, operation.sourceGeneration, this.ports.clock.now());
    await this.sessions.check(source);
    const destination = operation.destination;
    const eligibility = await this.sessions
      .eligible(source.email, destination.organizationId, destination.role)
      .catch((error: unknown) => {
        const now = this.ports.clock.now();
        this.requireProofLifetime(operation, now);
        this.requireGeneration(source, operation.sourceGeneration, now);
        if (error instanceof SessionError && error.code === 'FORBIDDEN')
          operation.reject({ code: error.code, message: error.message });
        throw error;
      });
    const now = this.ports.clock.now();
    this.requireProofLifetime(operation, now);
    this.requireGeneration(source, operation.sourceGeneration, now);
    const rejection = operation.rejection();
    if (rejection) throw new SessionError('FORBIDDEN', rejection.message);
    if (destination.organizationId === source.organizationId && destination.role === source.role) {
      const message = 'O contexto de origem não é um destino de troca.';
      operation.reject({ code: 'FORBIDDEN', message });
      throw new SessionError('FORBIDDEN', message);
    }
    const { credential, membership } = eligibility;
    const lifetime = Math.min(900, this.secondsUntil(operation.authExpiresAt, now));
    if (lifetime < 1) throw new SessionError('UNAUTHORIZED', 'Sessão expirada.');
    const session = new Session(
      this.ports.secrets.id(),
      operation.email,
      destination.organizationId,
      destination.role,
      credential.fingerprint,
      membership,
      operation.authExpiresAt
    );
    const refreshSlot = this.ports.secrets.id();
    const issued = this.sessions.mint(session, lifetime, refreshSlot);
    const committed = {
      sessionId: session.id,
      accessToken: issued.response.accessToken,
      refreshToken: issued.refreshToken,
      accessExpiresAt: (Math.floor(now / 1000) + lifetime) * 1000,
      committedAt: now,
    };
    const response = this.committedResponse(operation, committed, now, refreshSlot);
    operation.commit(committed);
    this.ports.repository.save(session);
    this.sessions.publishRefresh(session, issued.refreshToken, refreshSlot);
    source.revoke();
    return response;
  }

  async receipt(id: string, proof: string, requestId: string) {
    const operation = this.find(id, proof);
    return this.sessions.withIdentityLock(operation.email, () =>
      this.readReceipt(this.find(id, proof), requestId)
    );
  }

  private async readReceipt(operation: ContextTransition, requestId: string) {
    if (operation.committed()) {
      const { session, committed, generation } = this.committedDestination(operation);
      await this.checkReceiptMembership(session);
      const now = this.ports.clock.now();
      this.requireProofLifetime(operation, now);
      this.requireGeneration(session, generation, now);
      return {
        ...this.pending(operation),
        state: 'committed' as const,
        committedAt: new Date(committed.committedAt).toISOString(),
      };
    }

    const source = this.ports.repository.find(operation.sourceSessionId);
    if (!source || source.email !== operation.email) throw this.superseded();
    this.requireGeneration(source, operation.sourceGeneration, this.ports.clock.now());
    await this.checkReceiptMembership(source);
    await this.sessions.eligible(
      operation.email,
      operation.destination.organizationId,
      operation.destination.role
    );
    const now = this.ports.clock.now();
    this.requireProofLifetime(operation, now);
    this.requireGeneration(source, operation.sourceGeneration, now);
    const error = operation.rejection();
    return error
      ? {
          ...this.pending(operation),
          state: 'rejected' as const,
          error: { ...error, requestId },
        }
      : this.pending(operation);
  }

  async resume(id: string, proof: string, raw: string, slot?: string) {
    const operation = this.find(id, proof);
    return this.sessions.withIdentityLock(operation.email, async () => {
      const current = this.find(id, proof);
      const { session, committed, generation, refreshSlot } = this.committedDestination(current);
      const { repository, secrets, clock } = this.ports;
      const presentedGeneration = secrets.digest(raw);
      const reference = repository.refresh(presentedGeneration);
      const fromSource = presentedGeneration === current.sourceGeneration &&
        reference?.sessionId === current.sourceSessionId;
      const fromDestination = presentedGeneration === generation &&
        reference?.sessionId === session.id && slot === refreshSlot;
      if (!reference || reference.consumed || reference.slot !== slot || (!fromSource && !fromDestination))
        throw new SessionError('UNAUTHORIZED', 'Credencial de retomada inválida.');
      await this.checkReceiptMembership(session);
      const now = clock.now();
      this.requireProofLifetime(current, now);
      this.requireGeneration(session, generation, now);
      return this.committedResponse(current, committed, now, refreshSlot);
    });
  }

  async revokeDestination(id: string, proof: string): Promise<void> {
    const operation = this.find(id, proof);
    await this.sessions.withIdentityLock(operation.email, async () => {
      const current = this.find(id, proof);
      const { session } = this.committedDestination(current);
      session.revoke();
      current.revoke();
    });
  }

  private committedDestination(operation: ContextTransition) {
    const committed = operation.committed();
    if (!committed) throw this.superseded();
    const { repository, secrets, clock } = this.ports;
    const session = repository.find(committed.sessionId);
    if (
      !session ||
      session.email !== operation.email ||
      session.organizationId !== operation.destination.organizationId ||
      session.role !== operation.destination.role ||
      session.expiresAt !== operation.authExpiresAt
    )
      throw this.superseded();
    const generation = secrets.digest(committed.refreshToken);
    this.requireGeneration(session, generation, clock.now());
    const reference = repository.refresh(generation);
    if (!reference?.slot || reference.consumed || reference.sessionId !== session.id)
      throw this.superseded();
    return { session, committed, generation, refreshSlot: reference.slot };
  }

  // The receipt only reads authority. The normal session check can revoke a session.
  private async checkReceiptMembership(session: Session) {
    const { credential, membership } = await this.sessions.eligible(
      session.email,
      session.organizationId,
      session.role
    );
    if (!session.matches(credential.fingerprint, membership))
      throw new SessionError('UNAUTHORIZED', 'Vínculo alterado.');
  }

  private find(id: string, proof: string, source?: Session) {
    const { repository, secrets, clock } = this.ports;
    const operation = repository.findTransition(id);
    const reference = operation ?? repository.expiredTransition(id);
    if (
      !reference ||
      (source &&
        (reference.email !== source.email || reference.sourceSessionId !== source.id))
    )
      throw new AppError(
        ErrorKindEnum.NOT_FOUND,
        'NOT_FOUND',
        'Operação não encontrada.'
      );
    if (!operation)
      throw new SessionError('UNAUTHORIZED', 'Prova de transição expirada.');
    if (
      !/^[A-Za-z0-9_-]{43}$/.test(proof) ||
      !timingSafeEqual(
        Buffer.from(secrets.digest(operation.proof)),
        Buffer.from(secrets.digest(proof))
      )
    )
      throw new SessionError('UNAUTHORIZED', 'Prova de transição inválida.');
    this.requireProofLifetime(operation, clock.now());
    return operation;
  }

  private requireProofLifetime(operation: ContextTransition, now: number) {
    if (operation.stateAt(now) === 'expired')
      throw new SessionError('UNAUTHORIZED', 'Prova de transição expirada.');
    if (operation.stateAt(now) === 'revoked') throw this.superseded();
  }

  private generation(session: Session): string {
    const generation = this.ports.repository.refreshGeneration(session.id);
    if (!generation) throw this.superseded();
    return generation;
  }

  private requireGeneration(session: Session, expected: string, now: number) {
    if (session.expiresAt <= now)
      throw new SessionError('UNAUTHORIZED', 'Sessão expirada.');
    if (!session.isValid(now) || this.generation(session) !== expected)
      throw this.superseded();
  }

  private pending(operation: ContextTransition) {
    return {
      operationId: operation.id,
      state: 'prepared' as const,
      destination: operation.destination,
      expiresAt: new Date(operation.expiresAt).toISOString(),
    };
  }

  private committedResponse(
    operation: ContextTransition,
    committed: NonNullable<ReturnType<ContextTransition['committed']>>,
    now: number,
    refreshSlot: string
  ) {
    const expiresIn = this.secondsUntil(committed.accessExpiresAt, now);
    if (expiresIn < 1) throw new SessionError('UNAUTHORIZED', 'Sessão expirada.');
    return {
      body: {
        ...this.pending(operation),
        state: 'committed' as const,
        committedAt: new Date(committed.committedAt).toISOString(),
        refreshSlot,
        session: {
          accessToken: committed.accessToken,
          expiresIn,
          context: operation.destination,
          authExpiresAt: new Date(operation.authExpiresAt).toISOString(),
        },
      },
      refreshToken: committed.refreshToken,
      refreshSlot,
      maxAge: this.secondsUntil(operation.authExpiresAt, now),
    };
  }

  private secondsUntil(deadline: number, now: number) {
    return Math.floor((deadline - now) / 1000);
  }

  private superseded() {
    return new AppError(
      ErrorKindEnum.CONFLICT,
      'TRANSITION_SUPERSEDED',
      'A transição foi substituída ou a sessão foi revogada.'
    );
  }
}
