import { createHash, randomBytes, randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import type AuthUserGateway from '../../application/gateway/user.gateway';
import type {
  SessionClaims,
  SessionClock,
  SessionCredentials,
  SessionSecrets,
  SessionTokens,
} from '../../application/ports/contextual-session.ports';

export class SystemSessionClock implements SessionClock {
  now(): number {
    return Date.now();
  }
}
export class CryptoSessionSecrets implements SessionSecrets {
  id(): string {
    return randomUUID();
  }
  refresh(): string {
    return randomBytes(32).toString('base64url');
  }
  digest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
export class JwtSessionTokens implements SessionTokens {
  constructor(
    private readonly secret: string,
    private readonly clock: SessionClock
  ) {}
  sign(claims: SessionClaims, lifetimeSeconds: number): string {
    return jwt.sign(
      { ...claims, iat: Math.floor(this.clock.now() / 1000) },
      this.secret,
      {
        algorithm: 'HS256',
        issuer: 'schoolproject',
        audience: 'schoolproject-api',
        expiresIn: lifetimeSeconds,
        jwtid: randomUUID(),
      }
    );
  }
  verify(token: string): SessionClaims {
    const result = jwt.verify(token, this.secret, {
      algorithms: ['HS256'],
      issuer: 'schoolproject',
      audience: 'schoolproject-api',
      clockTimestamp: Math.floor(this.clock.now() / 1000),
    });
    if (typeof result === 'string') throw new Error('Invalid claims');
    return result as SessionClaims;
  }
}
export class RepositorySessionCredentials implements SessionCredentials {
  constructor(
    private readonly credentials: AuthUserGateway,
    private readonly secrets: SessionSecrets
  ) {}
  async current(email: string) {
    const user = await this.credentials.find(email);
    return user
      ? {
          fingerprint: this.secrets.digest(user.password),
          active: user.isActive && !user.isPending,
        }
      : null;
  }
  async authenticate(email: string, password: string) {
    const user = await this.credentials.find(email);
    if (
      !user ||
      !user.isActive ||
      user.isPending ||
      !(await user.comparePassword(password))
    )
      return null;
    return { fingerprint: this.secrets.digest(user.password), active: true };
  }
}
