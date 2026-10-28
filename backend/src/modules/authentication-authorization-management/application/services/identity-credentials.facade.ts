import type {
  IdentityCredentialsFacade,
  PreparedCredential,
  CredentialReference,
} from '../public';
import AuthUserGateway from '../gateway/user.gateway';
import AuthUser from '../../domain/entity/user.entity';
import { AuthUserServiceInterface } from '../../domain/service/interface/user-entity-service.interface';
import { ConflictError } from '@/modules/@shared/application/errors/conflict.error';
import { InternalError } from '@/modules/@shared/application/errors/internal.error';

export class IdentityCredentials implements IdentityCredentialsFacade {
  private readonly candidates = new WeakMap<PreparedCredential, AuthUser>();
  constructor(
    private readonly repository: AuthUserGateway,
    private readonly passwords: AuthUserServiceInterface
  ) {}
  async verifyExisting(input: {
    email: string;
    password: string;
  }): Promise<CredentialReference | null> {
    const user = await this.repository.find(input.email);
    if (!user) return null;
    if (!(await user.comparePassword(input.password)))
      throw new ConflictError('E-mail in use');
    return { email: user.email };
  }
  async prepareNew(input: {
    email: string;
    password: string;
  }): Promise<PreparedCredential> {
    const user = new AuthUser(input, this.passwords);
    await user.hashPassword();
    const capability = Object.freeze({}) as PreparedCredential;
    this.candidates.set(capability, user);
    return capability;
  }
  async publish(prepared: PreparedCredential): Promise<CredentialReference> {
    const user = this.candidates.get(prepared);
    if (!user) throw new InternalError('Invalid prepared credential');
    this.candidates.delete(prepared);
    await this.repository.create(user);
    return { email: user.email };
  }
}
