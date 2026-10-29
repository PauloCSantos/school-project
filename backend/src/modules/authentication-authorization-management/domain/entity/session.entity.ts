import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';

/** Context and absolute lifetime are fixed at creation; rotation never extends them. */
export class Session {
  private revoked = false;
  constructor(
    readonly id: string,
    readonly email: string,
    readonly organizationId: string,
    readonly role: RoleUsers,
    private readonly credentialFingerprint: string,
    private readonly membershipFingerprint: string,
    readonly expiresAt: number
  ) {
    if (!id || !email || !organizationId || !Number.isFinite(expiresAt))
      throw new Error('Invalid session');
  }
  isValid(now: number): boolean {
    return !this.revoked && now < this.expiresAt;
  }
  matches(credential: string, membership: string): boolean {
    return (
      credential === this.credentialFingerprint &&
      membership === this.membershipFingerprint
    );
  }
  revoke(): void {
    this.revoked = true;
  }
}
