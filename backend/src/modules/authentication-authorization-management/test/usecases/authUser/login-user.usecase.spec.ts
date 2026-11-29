import LoginAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/login-user.usecase';
import AuthUserGateway from '@/modules/authentication-authorization-management/application/gateway/user.gateway';
import TokenServiceInterface from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { AuthUserServiceInterface } from '@/modules/authentication-authorization-management/domain/service/interface/user-entity-service.interface';
import type { PeopleReferencesFacade } from '@/modules/user-management/application/public';
import { LoginAuthUserInputDto } from '@/modules/authentication-authorization-management/application/dto/user-usecase.dto';
import AuthUser, {
  AuthUserProps,
} from '@/modules/authentication-authorization-management/domain/entity/user.entity';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';

describe('LoginAuthUser Use Case', () => {
  let repository: jest.Mocked<AuthUserGateway>;
  let authUserService: jest.Mocked<AuthUserServiceInterface>;
  let tokenService: jest.Mocked<TokenServiceInterface>;
  let tenantService: jest.Mocked<PeopleReferencesFacade>;
  let usecase: LoginAuthUser;
  let input: LoginAuthUserInputDto;
  let existingUserProps: AuthUserProps;

  beforeEach(() => {
    repository = {
      find: jest.fn(),
    } as unknown as jest.Mocked<AuthUserGateway>;

    authUserService = {
      comparePassword: jest.fn(),
    } as unknown as jest.Mocked<AuthUserServiceInterface>;

    tokenService = {
      generateToken: jest.fn(),
    } as unknown as jest.Mocked<TokenServiceInterface>;

    tenantService = {
      membershipOptions: jest.fn(),
    } as unknown as jest.Mocked<PeopleReferencesFacade>;

    usecase = new LoginAuthUser(repository, authUserService, tokenService, tenantService);

    input = {
      email: 'user@example.com',
      password: 'plain-password',
    };

    existingUserProps = {
      email: 'user@example.com',
      password: 'hashed-password',
      isHashed: true,
    };
  });

  it('should throw error when user not found', async () => {
    repository.find.mockResolvedValue(null);

    await expect(usecase.execute(input)).rejects.toThrow(
      'Invalid credentials. Please check your email and password and try again'
    );

    expect(repository.find).toHaveBeenCalledWith(input.email);
    expect(authUserService.comparePassword).not.toHaveBeenCalled();
    expect(tokenService.generateToken).not.toHaveBeenCalled();
    expect(tenantService.membershipOptions).not.toHaveBeenCalled();
  });

  it('should return available tenants and roles when no tenantId and role provided', async () => {
    repository.find.mockResolvedValue(existingUserProps as unknown as AuthUser);
    authUserService.comparePassword.mockResolvedValue(true);

    const stubData = [
      {
        id: 'tenant1',
        roles: [RoleUsersEnum.ADMINISTRATOR, RoleUsersEnum.MASTER],
      },
      { id: 'tenant2', roles: [RoleUsersEnum.MASTER] },
    ];
    tenantService.membershipOptions.mockResolvedValue(
      stubData.flatMap(context =>
        context.roles.map(role => ({
          organizationId: context.id,
          personId: 'person',
          role,
          state: 'active' as const,
          eligible: true,
        }))
      )
    );

    const output = await usecase.execute(input);

    expect(output).toEqual({ data: stubData });
    expect(repository.find).toHaveBeenCalledWith(input.email);
    expect(authUserService.comparePassword).toHaveBeenCalledWith(
      input.password,
      existingUserProps.password
    );
    expect(tokenService.generateToken).not.toHaveBeenCalled();
    expect(tenantService.membershipOptions).toHaveBeenCalledWith({ email: input.email });
  });

  it('should generate token when tenantId and role provided', async () => {
    const masterId = 'master-123';
    const role = RoleUsersEnum.ADMINISTRATOR;
    const tokenValue = 'fake-jwt-token';

    repository.find.mockResolvedValue(existingUserProps as unknown as AuthUser);
    authUserService.comparePassword.mockResolvedValue(true);
    tenantService.membershipOptions.mockResolvedValue([
      {
        organizationId: masterId,
        personId: 'person',
        role,
        state: 'active',
        eligible: true,
      },
    ]);
    tokenService.generateToken.mockResolvedValue(tokenValue);

    const output = await usecase.execute({
      email: input.email,
      password: input.password,
      masterId,
      role,
    });

    expect(output).toEqual({ token: tokenValue });
    expect(repository.find).toHaveBeenCalledWith(input.email);
    expect(authUserService.comparePassword).toHaveBeenCalledWith(
      input.password,
      existingUserProps.password
    );
    expect(tenantService.membershipOptions).toHaveBeenCalledWith({ email: input.email });
    expect(tokenService.generateToken).toHaveBeenCalledWith(
      expect.any(AuthUser),
      masterId,
      role
    );
  });

  it('should throw error when password is invalid', async () => {
    repository.find.mockResolvedValue(existingUserProps as unknown as AuthUser);
    authUserService.comparePassword.mockResolvedValue(false);

    await expect(usecase.execute(input)).rejects.toThrow(
      'Invalid credentials. Please check your email and password and try again'
    );

    expect(repository.find).toHaveBeenCalledWith(input.email);
    expect(authUserService.comparePassword).toHaveBeenCalledWith(
      input.password,
      existingUserProps.password
    );
    expect(tokenService.generateToken).not.toHaveBeenCalled();
    expect(tenantService.membershipOptions).not.toHaveBeenCalled();
  });
});
