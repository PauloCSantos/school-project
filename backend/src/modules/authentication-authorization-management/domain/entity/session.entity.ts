import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';

/** Context and absolute lifetime are fixed at creation; rotation never extends them. */
export class Session {
  private revoked = false;
  private originEligible = true;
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
  matchesCredential(credential: string): boolean {
    return credential === this.credentialFingerprint;
  }
  matches(credential: string, membership: string): boolean {
    return this.matchesCredential(credential) && this.matchesMembership(membership);
  }
  matchesMembership(membership: string): boolean {
    return membership === this.membershipFingerprint;
  }
  get originStatus(): 'eligible' | 'ineligible' {
    return this.originEligible ? 'eligible' : 'ineligible';
  }
  invalidateOrigin(): void {
    this.originEligible = false;
  }
  revoke(): void {
    this.revoked = true;
  }
}
