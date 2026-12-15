import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';

export type TransitionDestination = { organizationId: string; role: RoleUsers };

type CommittedTransition = {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  committedAt: number;
};

type TransitionResult =
  | { state: 'prepared' }
  | { state: 'committed'; credentials: CommittedTransition }
  | { state: 'rejected'; error: Readonly<{ code: string; message: string }> }
  | { state: 'revoked' };

export class ContextTransition {
  private result: TransitionResult = { state: 'prepared' };

  constructor(
    readonly id: string,
    readonly email: string,
    readonly sourceSessionId: string,
    readonly sourceGeneration: string,
    readonly key: string,
    readonly destination: Readonly<TransitionDestination>,
    readonly proof: string,
    readonly expiresAt: number,
    readonly authExpiresAt: number,
    readonly sourceMode: 'bearer' | 'slot',
    readonly sourceOriginStatus: 'eligible' | 'ineligible'
  ) {}

  stateAt(now: number): TransitionResult['state'] | 'expired' {
    return now >= this.expiresAt ? 'expired' : this.result.state;
  }

  commit(credentials: CommittedTransition): void {
    if (this.stateAt(credentials.committedAt) !== 'prepared')
      throw new Error('Context transition is not prepared');
    this.result = { state: 'committed', credentials };
  }

  committed(): Readonly<CommittedTransition> | undefined {
    return this.result.state === 'committed' ? this.result.credentials : undefined;
  }

  reject(error: { code: string; message: string }): void {
    if (this.result.state === 'prepared') this.result = { state: 'rejected', error };
  }

  rejection(): Readonly<{ code: string; message: string }> | undefined {
    return this.result.state === 'rejected' ? this.result.error : undefined;
  }

  revoke(): void {
    this.result = { state: 'revoked' };
  }
}
