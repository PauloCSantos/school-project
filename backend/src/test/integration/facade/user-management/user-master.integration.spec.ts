import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { composeRegistration } from '@/test/support/onboarding';
import { RoleUsers, TokenData } from '@/modules/@shared/type/sharedTypes';
import MemoryAuthUserRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/user.repository';
import MemoryMasterRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/master.repository';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import CreateAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/create-user.usecase';
import DeleteAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/delete-user.usecase';
import FindAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/find-user.usecase';
import UpdateAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/update-user.usecase';
import LoginAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/login-user.usecase';
import AuthUserFacade from '@/modules/authentication-authorization-management/application/facade/facade/user.facade';
import CreateUserMaster from '@/modules/user-management/application/usecases/master/createUserMaster.usecase';
import FindUserMaster from '@/modules/user-management/application/usecases/master/findUserMaster.usecase';
import UpdateUserMaster from '@/modules/user-management/application/usecases/master/updateUserMaster.usecase';
import MasterFacade from '@/modules/user-management/application/facade/facade/master.facade';
import { EmailAuthValidatorService } from '@/modules/user-management/application/services/email-auth-validator.service';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import TokenServiceInterface from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import {
  PoliciesService,
  PoliciesServiceInterface,
} from '@/modules/@shared/application/services/policies.service';
import { AuthUserServiceInterface } from '@/modules/authentication-authorization-management/domain/service/interface/user-entity-service.interface';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import AuthUserGateway from '@/modules/authentication-authorization-management/application/gateway/user.gateway';
import UserMasterGateway from '@/modules/user-management/application/gateway/master.gateway';
import {
  TenantService,
  TenantServiceInterface,
} from '@/modules/authentication-authorization-management/domain/service/tenant.service';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';
import UserGateway from '@/modules/user-management/application/gateway/user.gateway';
import {
  UserService,
  UserServiceInterface,
} from '@/modules/user-management/application/services/user.service';
import MemoryUserRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/user.repository';
import FindUserMasterByBaseUser from '@/modules/user-management/application/usecases/master/findUserMasterByBaseUser.usecase';
import { UserCreationModeEnum } from '@/modules/user-management/domain/@shared/enums/creation-mode.enum';
import { CreateUserMasterInputDto } from '@/modules/user-management/application/dto/master-usecase.dto';

describe('User master facade integration test', () => {
  let authUserRepository: AuthUserGateway;
  let tenantRepository: MemoryTenantRepository;
  let masterRepository: UserMasterGateway;
  let userRepository: UserGateway;
  let emailAuthValidator: EmailAuthValidatorService;
  let authUserService: AuthUserServiceInterface;
  let tenantService: TenantServiceInterface;
  let tokenService: TokenServiceInterface;
  let userService: UserServiceInterface;
  let createAuthUser: CreateAuthUser;
  let deleteAuthUser: DeleteAuthUser;
  let findAuthUser: FindAuthUser;
  let updateAuthUser: UpdateAuthUser;
  let loginAuthUser: LoginAuthUser;
  let facadeAuthUser: AuthUserFacade;
  let policiesService: PoliciesServiceInterface;

  let createUserMaster: CreateUserMaster;
  let findUserMaster: FindUserMaster;
  let updateUserMaster: UpdateUserMaster;
  let findUserMasterByBaseUser: FindUserMasterByBaseUser;
  let facadeMaster: MasterFacade;

  const input: CreateUserMasterInputDto = {
    name: {
      firstName: 'John',
      lastName: 'Doe',
    },
    address: {
      street: 'Street A',
      city: 'City A',
      zip: '111111-111',
      number: 1,
      avenue: 'Avenue A',
      state: 'State A',
    },
    birthday: new Date('11-12-1995'),
    email: 'teste@teste.com',
    creationMode: UserCreationModeEnum.FULL,
  };
  const token: TokenData = {
    email: 'teste@teste.com',
    masterId: 'validID',
    role: RoleUsersEnum.MASTER,
  };

  async function createAuthUserFor(email: string) {
    const tenant = await facadeAuthUser.createTenant({
      email,
      password: 'XpA2Jjd4',
      role: 'master' as RoleUsers,
      cnpj: '12345678000195',
    });
    token.masterId = tenant.masterId;
  }

  beforeEach(() => {
    const database = new MemoryDatabase();
    const peopleReferences = new PeopleReferencesService(
      new MemoryPeopleReferencesRepository(database),
      new MemoryUnitOfWork(database)
    );
    authUserService = new AuthUserService();
    authUserRepository = new MemoryAuthUserRepository(authUserService);
    masterRepository = new MemoryMasterRepository();
    tenantRepository = new MemoryTenantRepository([], database);
    userRepository = new MemoryUserRepository();

    emailAuthValidator = new EmailAuthValidatorService(authUserRepository);
    tenantService = new TenantService(tenantRepository);
    tokenService = new TokenService('secretkey');
    userService = new UserService(userRepository);

    policiesService = new PoliciesService();
    createAuthUser = composeRegistration(
      authUserRepository,
      tenantRepository,
      authUserService,
      tenantService,
      policiesService
    );
    deleteAuthUser = new DeleteAuthUser(authUserRepository, policiesService);
    findAuthUser = new FindAuthUser(authUserRepository, policiesService);
    updateAuthUser = new UpdateAuthUser(
      authUserRepository,
      tenantRepository,
      authUserService,
      tenantService,
      policiesService
    );
    loginAuthUser = new LoginAuthUser(
      authUserRepository,
      authUserService,
      tokenService,
      peopleReferences
    );
    policiesService = new PoliciesService();

    facadeAuthUser = new AuthUserFacade({
      createAuthUser,
      findAuthUser,
      updateAuthUser,
      deleteAuthUser,
      loginAuthUser,
    });

    createUserMaster = new CreateUserMaster(
      masterRepository,
      emailAuthValidator,
      policiesService,
      userService,
      tenantService
    );
    findUserMaster = new FindUserMaster(masterRepository, policiesService, userService);
    updateUserMaster = new UpdateUserMaster(
      masterRepository,
      policiesService,
      userService
    );
    findUserMasterByBaseUser = new FindUserMasterByBaseUser(
      masterRepository,
      userService
    );

    facadeMaster = new MasterFacade({
      createUserMaster,
      findUserMaster,
      updateUserMaster,
      findUserMasterByBaseUser,
    });
  });

  it('should create a Master user using the facade', async () => {
    await createAuthUserFor(input.email);
    const result = await facadeMaster.create(input, token);

    expect(result.id).toBeDefined();
  });

  it('should find a Master user using the facade', async () => {
    await createAuthUserFor(input.email);
    const result = await facadeMaster.create(input, token);
    const userMaster = await facadeMaster.find(result, token);

    expect(userMaster).toBeDefined();
  });

  it('should update a Master user using the facade', async () => {
    await createAuthUserFor(input.email);
    const id = await facadeMaster.create(input, token);

    const result = await facadeMaster.update(
      {
        id: id.id,
        address: {
          street: 'Street B',
          city: 'City B',
          zip: '111111-111',
          number: 1,
          avenue: 'Avenue B',
          state: 'State B',
        },
      },
      token
    );

    expect(result).toBeDefined();
  });
  it('should find a Master by user id using the facade', async () => {
    await createAuthUserFor(input.email);
    await facadeMaster.create(input, token);
    const userMaster = await facadeMaster.checkUserMasterFromToken(token);

    expect(userMaster).toBeDefined();
  });
});
