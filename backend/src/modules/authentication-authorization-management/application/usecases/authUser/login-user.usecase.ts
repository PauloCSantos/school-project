import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import AuthUser from '@/modules/authentication-authorization-management/domain/entity/user.entity';
import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import AuthUserGateway from '@/modules/authentication-authorization-management/application/gateway/user.gateway';
import TokenServiceInterface from '@/modules/authentication-authorization-management/domain/service/interface/token-service.interface';
import { AuthUserServiceInterface } from '@/modules/authentication-authorization-management/domain/service/interface/user-entity-service.interface';
import {
  LoginAuthUserInputDto,
  LoginAuthUserOutputDto,
} from '../../dto/user-usecase.dto';
import type { PeopleReferencesFacade } from '@/modules/user-management/application/public';
import { SessionError } from '../../errors/session.error';
import { InvalidCredentialsError } from '../../errors/invalid-credentials.error';

/**
 * Use case responsible for user authentication.
 *
 * Verifies user credentials, validates password, and generates an authentication token.
 */
export default class LoginAuthUser
  implements UseCaseInterface<LoginAuthUserInputDto, LoginAuthUserOutputDto>
{
  /**
   * Constructs a new instance of the LoginAuthUser use case.
   *
   * @param authUserRepository - Gateway implementation for data persistence
   * @param authUserService - Domain service for user-related logic
   * @param tokenService - Service for token generation and validation
   */
  constructor(
    private readonly authUserRepository: AuthUserGateway,
    private readonly authUserService: AuthUserServiceInterface,
    private readonly tokenService: TokenServiceInterface,
    private readonly people: PeopleReferencesFacade
  ) {}

  /**
   * Executes the user authentication process.
   *
   * @param input - Input data containing email, password and role
   * @returns Output data with the generated authentication token
   * @throws Error if user doesn't exist or credentials are invalid
   */
  async execute({
    email,
    password,
    masterId,
    role,
  }: LoginAuthUserInputDto): Promise<LoginAuthUserOutputDto> {
    const authUserVerification = await this.authUserRepository.find(email);

    if (
      !authUserVerification ||
      authUserVerification.isActive === false ||
      authUserVerification.isPending
    ) {
      throw new InvalidCredentialsError();
    }

    const authUser = new AuthUser(
      {
        email: authUserVerification.email,
        password: authUserVerification.password,
        isHashed: authUserVerification.isHashed,
      },
      this.authUserService
    );

    if (!(await authUser.comparePassword(password))) {
      throw new InvalidCredentialsError();
    }

    const memberships = (
      await this.people.membershipOptions({ email: authUser.email })
    ).filter(member => member.eligible);
    if (masterId && role) {
      if (
        !memberships.some(
          member => member.organizationId === masterId && member.role === role
        )
      )
        throw new SessionError('FORBIDDEN', 'Contexto indisponível.');
      const token = await this.tokenService.generateToken(authUser, masterId, role);
      return { token };
    }

    const contexts = new Map<string, RoleUsers[]>();
    for (const member of memberships) {
      const roles = contexts.get(member.organizationId) ?? [];
      if (!roles.includes(member.role)) roles.push(member.role);
      contexts.set(member.organizationId, roles);
    }
    const data = [...contexts].map(([id, roles]) => ({ id, roles }));

    return { data };
  }
}
