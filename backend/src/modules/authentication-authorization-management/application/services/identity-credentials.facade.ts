import { createHmac, randomBytes } from 'node:crypto';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import type {
  AssistedCredentialVerification,
  IdentityMaintenanceFacade,
  PreparedCredential,
  CredentialReference,
} from '../public';
import AuthUserGateway from '../gateway/user.gateway';
import AuthUser from '../../domain/entity/user.entity';
import { AuthUserServiceInterface } from '../../domain/service/interface/user-entity-service.interface';
import { ConflictError } from '@/modules/@shared/application/errors/conflict.error';
import { AppError } from '@/modules/@shared/errors/errors';
import { SessionError } from '../errors/session.error';
import { InternalError } from '@/modules/@shared/application/errors/internal.error';

export class IdentityCredentials
  implements IdentityMaintenanceFacade, AssistedCredentialVerification
{
  private readonly assistedIdentitySecret = randomBytes(32);
  private readonly candidates = new WeakMap<PreparedCredential, AuthUser>();
  constructor(
    private readonly repository: AuthUserGateway,
    private readonly passwords: AuthUserServiceInterface
  ) {}
  async lookup(email: string): Promise<CredentialReference | null> {
    const user = await this.repository.find(email);
    return user ? { email: user.email } : null;
  }
  async rename(previousEmail: string, nextEmail: string): Promise<CredentialReference> {
    const email = nextEmail.trim().toLowerCase();
    if (email === previousEmail.trim().toLowerCase()) return { email };
    if (await this.repository.find(email))
      throw new AppError(
        ErrorKindEnum.CONFLICT,
        'EMAIL_CONFLICT',
        'E-mail já utilizado.'
      );
    const user = await this.repository.find(previousEmail);
    if (!user)
      throw new AppError(
        ErrorKindEnum.CONFLICT,
        'IDENTITY_CONFLICT',
        'Credencial indisponível.'
      );
    user.email = email;
    await this.repository.update(user, previousEmail);
    return { email };
  }
  async changeOwnPassword(
    actor: { email: string },
    email: string,
    password: string
  ): Promise<void> {
    if (actor.email.trim().toLowerCase() !== email.trim().toLowerCase())
      throw new AppError(
        ErrorKindEnum.FORBIDDEN,
        'FORBIDDEN',
        'Somente o titular pode alterar a senha.'
      );
    const user = await this.repository.find(email);
    if (!user)
      throw new AppError(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    user.password = password;
    await user.hashPassword();
    await this.repository.update(user, email);
  }
  async changeAuthenticatedPassword(
    email: string,
    currentPassword: string,
    newPassword: string,
    revalidate: () => Promise<unknown>
  ): Promise<void> {
    const user = await this.repository.find(email);
    if (
      !user?.isActive ||
      user.isPending ||
      !(await user.comparePassword(currentPassword))
    )
      throw new SessionError('UNAUTHORIZED', 'Senha atual inválida.');
    const previousHash = user.password;
    user.password = newPassword;
    await user.hashPassword();
    await revalidate();
    const current = await this.repository.find(email);
    if (!current?.isActive || current.isPending || current.password !== previousHash)
      throw new SessionError('UNAUTHORIZED', 'Credencial alterada. Entre novamente.');
    await this.repository.update(user, email);
  }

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
  private assistedBinding(user: AuthUser): string {
    return createHmac('sha256', this.assistedIdentitySecret)
      .update(JSON.stringify([user.email, user.state, user.password]))
      .digest('base64url');
  }

  async assistedIdentity(email: string): Promise<string | null> {
    const user = await this.repository.find(email);
    return user ? this.assistedBinding(user) : null;
  }

  async verifyAssistedIdentity(email: string, password: string): Promise<string | null> {
    const user = await this.repository.find(email);
    if (
      !user?.isActive ||
      user.isPending ||
      !password.trim() ||
      !(await user.comparePassword(password))
    )
      return null;
    return this.assistedBinding(user);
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
