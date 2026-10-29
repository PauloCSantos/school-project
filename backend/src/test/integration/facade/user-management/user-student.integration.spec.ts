import { PeopleReferencesService } from '@/modules/user-management/application/services/people-references.facade';
import { MemoryPeopleReferencesRepository } from '@/modules/user-management/infrastructure/repositories/memory-repository/people-references.repository';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { composeRegistration } from '@/test/support/onboarding';
import { RoleUsers, TokenData } from '@/modules/@shared/type/sharedTypes';

import MemoryAuthUserRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/user.repository';
import MemoryStudentRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/student.repository';

import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import CreateAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/create-user.usecase';
import DeleteAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/delete-user.usecase';
import FindAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/find-user.usecase';
import UpdateAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/update-user.usecase';
import LoginAuthUser from '@/modules/authentication-authorization-management/application/usecases/authUser/login-user.usecase';
import AuthUserFacade from '@/modules/authentication-authorization-management/application/facade/facade/user.facade';

import CreateUserStudent from '@/modules/user-management/application/usecases/student/createUserStudent.usecase';
import DeleteUserStudent from '@/modules/user-management/application/usecases/student/deleteUserStudent.usecase';
import FindAllUserStudent from '@/modules/user-management/application/usecases/student/findAllUserStudent.usecase';
import FindUserStudent from '@/modules/user-management/application/usecases/student/findUserStudent.usecase';
import UpdateUserStudent from '@/modules/user-management/application/usecases/student/updateUserStudent.usecase';
import StudentFacade from '@/modules/user-management/application/facade/facade/student.facade';
import { EmailAuthValidatorService } from '@/modules/user-management/application/services/email-auth-validator.service';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import TokenServiceInterface from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import {
  PoliciesService,
  PoliciesServiceInterface,
} from '@/modules/@shared/application/services/policies.service';
import { AuthUserServiceInterface } from '@/modules/authentication-authorization-management/domain/service/interface/user-entity-service.interface';
import AuthUserGateway from '@/modules/authentication-authorization-management/application/gateway/user.gateway';
import UserStudentGateway from '@/modules/user-management/application/gateway/student.gateway';
import {
  TenantService,
  TenantServiceInterface,
} from '@/modules/authentication-authorization-management/domain/service/tenant.service';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import MemoryTenantRepository from '@/modules/authentication-authorization-management/infrastructure/repositories/memory-repository/tenant.repository';
import UserGateway from '@/modules/user-management/application/gateway/user.gateway';
import {
  UserService,
  UserServiceInterface,
} from '@/modules/user-management/application/services/user.service';
import MemoryUserRepository from '@/modules/user-management/infrastructure/repositories/memory-repository/user.repository';
import FindUserStudentByBaseUser from '@/modules/user-management/application/usecases/student/findUserStudentByBaseUser.usecase';
import { UserCreationModeEnum } from '@/modules/user-management/domain/@shared/enums/creation-mode.enum';
import { CreateUserStudentInputDto } from '@/modules/user-management/application/dto/student-usecase.dto';

describe('User Student facade integration test', () => {
  let authUserRepository: AuthUserGateway;
  let tenantRepository: MemoryTenantRepository;
  let studentRepository: UserStudentGateway;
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

  let createUserStudent: CreateUserStudent;
  let deleteUserStudent: DeleteUserStudent;
  let findAllUserStudent: FindAllUserStudent;
  let findUserStudent: FindUserStudent;
  let updateUserStudent: UpdateUserStudent;
  let findUserStudentByBaseUser: FindUserStudentByBaseUser;
  let facadeStudent: StudentFacade;

  let policiesService: PoliciesServiceInterface;

  const input: CreateUserStudentInputDto = {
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
    paymentYear: 20000,
    creationMode: UserCreationModeEnum.FULL,
  };
  const input2: CreateUserStudentInputDto = {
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
    birthday: new Date('11-12-1995'),
    email: 'teste2@test.com',
    paymentYear: 28000,
    creationMode: UserCreationModeEnum.FULL,
  };
  const input3: CreateUserStudentInputDto = {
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
    birthday: new Date('11-12-1995'),
    email: 'teste3@test.com',
    paymentYear: 32000,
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
    tenantRepository = new MemoryTenantRepository([], database);
    studentRepository = new MemoryStudentRepository();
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

    createUserStudent = new CreateUserStudent(
      studentRepository,
      emailAuthValidator,
      policiesService,
      userService
    );
    deleteUserStudent = new DeleteUserStudent(studentRepository, policiesService);
    findAllUserStudent = new FindAllUserStudent(
      studentRepository,
      policiesService,
      userService
    );
    findUserStudent = new FindUserStudent(
      studentRepository,
      policiesService,
      userService
    );
    updateUserStudent = new UpdateUserStudent(
      studentRepository,
      policiesService,
      userService
    );
    findUserStudentByBaseUser = new FindUserStudentByBaseUser(
      studentRepository,
      userService
    );

    facadeStudent = new StudentFacade({
      createUserStudent,
      deleteUserStudent,
      findAllUserStudent,
      findUserStudent,
      updateUserStudent,
      findUserStudentByBaseUser,
    });
  });

  it('should create a Student user using the facade', async () => {
    await createAuthUserFor(input.email);
    const result = await facadeStudent.create(input, token);
    expect(result.id).toBeDefined();
  });

  it('should find a Student user using the facade', async () => {
    await createAuthUserFor(input.email);
    const result = await facadeStudent.create(input, token);
    const userStudent = await facadeStudent.find(result, token);
    expect(userStudent).toBeDefined();
  });

  it('should find all Student users using the facade', async () => {
    await createAuthUserFor(input.email, 1);
    await createAuthUserFor(input2.email, 2);
    await createAuthUserFor(input3.email, 3);

    await facadeStudent.create(input, token);
    await facadeStudent.create(input2, token);
    await facadeStudent.create(input3, token);

    const allUsers = await facadeStudent.findAll({}, token);
    expect(allUsers.length).toBe(3);
  });

  it('should delete a Student user using the facade', async () => {
    await createAuthUserFor(input.email, 1);
    await createAuthUserFor(input2.email, 2);
    await createAuthUserFor(input3.email, 3);

    await facadeStudent.create(input, token);
    const id2 = await facadeStudent.create(input2, token);
    await facadeStudent.create(input3, token);
    const result = await facadeStudent.delete({ id: id2.id }, token);
    //const allUsers = await facadeStudent.findAll({}, token);
    expect(result.message).toBe('Operation completed successfully');
    //expect(allUsers.length).toBe(2);
  });

  it('should update a Student user using the facade', async () => {
    await createAuthUserFor(input.email);
    const id = await facadeStudent.create(input, token);
    const result = await facadeStudent.update(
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

  it('should find a Student by user id using the facade', async () => {
    await createAuthUserFor(input.email);
    await facadeStudent.create(input, token);
    const userStudent = await facadeStudent.checkUserStudentFromToken(token);

    expect(userStudent).toBeDefined();
  });
});
