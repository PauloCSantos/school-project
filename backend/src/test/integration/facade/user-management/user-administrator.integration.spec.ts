import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { composeRegistration } from '@/test/support/onboarding';
import { RoleUsers, TokenData } from '@/modules/@shared/type/sharedTypes';

import MemoryAuthUserRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/user.repository';
import MemoryAdministratorRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/administrator.repository';

import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import CreateAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/create-user.usecase';
import DeleteAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/delete-user.usecase';
import FindAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/find-user.usecase';
import UpdateAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/update-user.usecase';
import LoginAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/login-user.usecase';
import AuthUserFacade from '@/modules/authentication-authorization-management/application/facade/facade/user.facade';

import CreateUserAdministrator from '@/modules/user-management/application/usecases/administrator/createUserAdministrator.usecase';
import DeleteUserAdministrator from '@/modules/user-management/application/usecases/administrator/deleteUserAdministrator.usecase';
import FindAllUserAdministrator from '@/modules/user-management/application/usecases/administrator/findAllUserAdministrator.usecase';
import FindUserAdministrator from '@/modules/user-management/application/usecases/administrator/findUserAdministrator.usecase';
import UpdateUserAdministrator from '@/modules/user-management/application/usecases/administrator/updateUserAdministrator.usecase';
import AdministratorFacade from '@/modules/user-management/application/facade/facade/administrator.facade';
import { EmailAuthValidatorService } from '@/modules/user-management/application/services/email-auth-validator.service';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import TokenServiceInterface from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import {
  PoliciesService,
  PoliciesServiceInterface,
} from '@/modules/@shared/application/services/policies.service';
import { AuthUserServiceInterface } from '@/modules/authentication-authorization-management/domain/service/interface/user-entity-service.interface';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';
import {
  TenantService,
  TenantServiceInterface,
} from '@/modules/authentication-authorization-management/domain/service/tenant.service';
import AuthUserGateway from '@/modules/authentication-authorization-management/application/gateway/user.gateway';
import UserAdministratorGateway from '@/modules/user-management/application/gateway/administrator.gateway';
import UserGateway from '@/modules/user-management/application/gateway/user.gateway';
import {
  UserService,
  UserServiceInterface,
} from '@/modules/user-management/application/services/user.service';
import MemoryUserRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/user.repository';
import FindUserAdministratorByBaseUser from '@/modules/user-management/application/usecases/administrator/findUserAdministratorByBaseUser.usecase';
import { UserCreationModeEnum } from '@/modules/user-management/domain/@shared/enums/creation-mode.enum';
import { CreateUserAdministratorInputDto } from '@/modules/user-management/application/dto/administrator-usecase.dto';

describe('User Administrator facade integration test', () => {
  let authUserRepository: AuthUserGateway;
  let tenantRepository: MemoryTenantRepository;
  let administratorRepository: UserAdministratorGateway;
  let userRepository: UserGateway;
  let emailAuthValidator: EmailAuthValidatorService;
  let authUserService: AuthUserServiceInterface;
  let tokenService: TokenServiceInterface;
  let tenantService: TenantServiceInterface;
  let userService: UserServiceInterface;
  let createAuthUser: CreateAuthUser;
  let deleteAuthUser: DeleteAuthUser;
  let findAuthUser: FindAuthUser;
  let updateAuthUser: UpdateAuthUser;
  let loginAuthUser: LoginAuthUser;
  let facadeAuthUser: AuthUserFacade;
  let policiesService: PoliciesServiceInterface;

  let createUserAdministrator: CreateUserAdministrator;
  let deleteUserAdministrator: DeleteUserAdministrator;
  let findAllUserAdministrator: FindAllUserAdministrator;
  let findUserAdministrator: FindUserAdministrator;
  let updateUserAdministrator: UpdateUserAdministrator;
  let findUserAdministratorByBaseUser: FindUserAdministratorByBaseUser;
  let facadeAdministrator: AdministratorFacade;

  const input: CreateUserAdministratorInputDto = {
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
    salary: {
      salary: 5000,
    },
    birthday: new Date('11-12-1995'),
    email: 'teste@teste.com',
    graduation: 'Math',
    creationMode: UserCreationModeEnum.FULL,
  };
  const input2: CreateUserAdministratorInputDto = {
    name: {
      firstName: 'Marie',
      lastName: 'Doe',
    },
    address: {
      street: 'Street B',
      city: 'City B',
      zip: '111111-111',
      number: 1,
      avenue: 'Bvenue B',
      state: 'State B',
    },
    salary: {
      salary: 8000,
    },
    birthday: new Date('11-12-1995'),
    email: 'teste2@test.com',
    graduation: 'Spanish',
    creationMode: UserCreationModeEnum.FULL,
  };
  const input3: CreateUserAdministratorInputDto = {
    name: {
      firstName: 'Paul',
      lastName: 'MCourtney',
    },
    address: {
      street: 'Street C',
      city: 'City C',
      zip: '111111-111',
      number: 1,
      avenue: 'Cvenue C',
      state: 'State C',
    },
    salary: {
      salary: 50000,
    },
    birthday: new Date('11-12-1995'),
    email: 'teste3@test.com',
    graduation: 'Japanese',
    creationMode: UserCreationModeEnum.FULL,
  };
  const token: TokenData = {
    email: 'teste@teste.com',
    masterId: 'validID',
    role: RoleUsersEnum.MASTER,
  };

  async function createAuthUserFor(email: string, n: number = 5) {
    await facadeAuthUser.createTenant({
      email,
      password: 'XpA2Jjd4',
      role: 'master' as RoleUsers,
      cnpj: `1234567800019${n}`,
    });
  }

  beforeEach(() => {
    const database = new MemoryDatabase();
    const peopleReferences = new PeopleReferencesService(
      new MemoryPeopleReferencesRepository(database),
      new MemoryUnitOfWork(database)
    );
    authUserService = new AuthUserService();
    authUserRepository = new MemoryAuthUserRepository(authUserService);
    administratorRepository = new MemoryAdministratorRepository();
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

    facadeAuthUser = new AuthUserFacade({
      createAuthUser,
      findAuthUser,
      updateAuthUser,
      deleteAuthUser,
      loginAuthUser,
    });

    createUserAdministrator = new CreateUserAdministrator(
      administratorRepository,
      emailAuthValidator,
      policiesService,
      userService
    );
    deleteUserAdministrator = new DeleteUserAdministrator(
      administratorRepository,
      policiesService
    );
    findAllUserAdministrator = new FindAllUserAdministrator(
      administratorRepository,
      policiesService,
      userService
    );
    findUserAdministrator = new FindUserAdministrator(
      administratorRepository,
      policiesService,
      userService
    );
    updateUserAdministrator = new UpdateUserAdministrator(
      administratorRepository,
      policiesService,
      userService
    );
    findUserAdministratorByBaseUser = new FindUserAdministratorByBaseUser(
      administratorRepository,
      userService
    );

    facadeAdministrator = new AdministratorFacade({
      createUserAdministrator,
      deleteUserAdministrator,
      findAllUserAdministrator,
      findUserAdministrator,
      updateUserAdministrator,
      findUserAdministratorByBaseUser,
    });
  });

  it('should create an Administrator user using the facade', async () => {
    await createAuthUserFor(input.email);
    const result = await facadeAdministrator.create(input, token);

    expect(result.id).toBeDefined();
  });

  it('should find an Administrator user using the facade', async () => {
    await createAuthUserFor(input.email);
    const result = await facadeAdministrator.create(input, token);
    const userAdministrator = await facadeAdministrator.find(result, token);

    expect(userAdministrator).toBeDefined();
  });

  it('should find all Administrator users using the facade', async () => {
    await createAuthUserFor(input.email, 1);
    await createAuthUserFor(input2.email, 2);
    await createAuthUserFor(input3.email, 3);

    await facadeAdministrator.create(input, token);
    await facadeAdministrator.create(input2, token);
    await facadeAdministrator.create(input3, token);
    const allUsers = await facadeAdministrator.findAll({}, token);

    expect(allUsers.length).toBe(3);
  });

  it('should delete an Administrator user using the facade', async () => {
    await createAuthUserFor(input.email, 1);
    await createAuthUserFor(input2.email, 2);
    await createAuthUserFor(input3.email, 3);

    await facadeAdministrator.create(input, token);
    const id2 = await facadeAdministrator.create(input2, token);
    await facadeAdministrator.create(input3, token);
    const result = await facadeAdministrator.delete({ id: id2.id }, token);
    //const allUsers = await facadeAdministrator.findAll({}, token);

    expect(result.message).toBe('Operation completed successfully');
    //expect(allUsers.length).toBe(2);
  });

  it('should update an Administrator user using the facade', async () => {
    await createAuthUserFor(input.email);
    const id = await facadeAdministrator.create(input, token);

    const result = await facadeAdministrator.update(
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
  it('should find a Administrator by user id using the facade', async () => {
    await createAuthUserFor(input.email);
    await facadeAdministrator.create(input, token);
    const userAdministrator =
      await facadeAdministrator.checkUserAdministratorFromToken(token);

    expect(userAdministrator).toBeDefined();
  });
});
