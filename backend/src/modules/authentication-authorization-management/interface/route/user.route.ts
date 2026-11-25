import {
  HttpServer,
  HttpResponseData,
  HttpRequest,
  HttpMiddleware,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { CredentialAuthorizationService } from '../../application/services/credential-authorization.service';
import AuthUserController from '../controller/user.controller';
import {
  AddRoleInputDto,
  CreateAuthUserInputDto,
  FindAuthUserInputDto,
  LoginAuthUserInputDto,
  UpdateAuthUserInputDto,
} from '../../application/dto/user-usecase.dto';
import { createRequestMiddleware } from '@/modules/@shared/interface/middleware/request.middleware';
import {
  FunctionCalledEnum,
  HttpStatus,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { ValidationError } from '@/modules/@shared/application/errors/validation.error';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { AuthUserNotFoundError } from '../../application/errors/auth-user-not-found.error';

export default class AuthUserRoute {
  constructor(
    private readonly authUserController: AuthUserController,
    private readonly httpGateway: HttpServer,
    private readonly authMiddleware: HttpMiddleware,
    private readonly credentials: Pick<CredentialAuthorizationService, 'authorize'>
  ) {}

  public routes(includeLegacyWrites = true): void {
    const REQUIRED_FIELDS = ['email', 'password', 'role'];
    const REQUIRED_FIELD = ['email'];

    this.httpGateway.get('/authUser/:email', this.findAuthUser.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND, REQUIRED_FIELD),
    ]);

    this.httpGateway.post('/registerTenant', this.registerTenant.bind(this), []);

    this.httpGateway.post('/login', this.loginAuthUser.bind(this), [
      createRequestMiddleware(FunctionCalledEnum.CREATE, REQUIRED_FIELDS),
    ]);

    this.httpGateway.post('/checkRegistration', this.checkRegistration.bind(this), [
      this.authMiddleware,
    ]);

    if (!includeLegacyWrites) return;

    this.httpGateway.patch('/authUser', this.updateAuthUser.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.UPDATE, REQUIRED_FIELDS),
    ]);

    this.httpGateway.delete('/authUser/:email', this.deleteAuthUser.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.DELETE, REQUIRED_FIELD),
    ]);

    this.httpGateway.post('/register', this.createAuthUser.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.CREATE, REQUIRED_FIELDS),
    ]);

    this.httpGateway.post('/authUser/add', this.addRole.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.CREATE, [...REQUIRED_FIELD, 'role']),
    ]);
  }

  private async registerTenant(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateAuthUserInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    // Public onboarding has its own DTO; authenticated creationMode is unrelated.
    for (const field of ['email', 'password', 'role', 'cnpj'] as const) {
      if (req.body?.[field] === undefined) {
        return {
          statusCode: HttpStatus.BAD_REQUEST,
          body: {
            code: 'BAD_REQUEST',
            message: 'Missing required field',
            details: { field },
          },
        };
      }
      if (typeof req.body[field] !== 'string') {
        return this.handleError(new ValidationError(`Field ${field} must be a string`));
      }
    }
    if (req.body.role !== RoleUsersEnum.MASTER) {
      return this.handleError(
        new ValidationError('Organization registration requires the master role')
      );
    }
    return this.createAuthUser(req);
  }

  private async createAuthUser(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateAuthUserInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.authUserController.create(input, req.tokenData!);
      return {
        statusCode: HttpStatus.CREATED,
        body: response,
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async findAuthUser(
    req: HttpRequest<
      FindAuthUserInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const email = req.params.email.trim().toLowerCase();
      await this.credentials.authorize(email, FunctionCalledEnum.FIND, req.tokenData!);
      const response = await this.authUserController.find({ email }, req.tokenData!);
      if (!response) {
        throw new AuthUserNotFoundError(email);
      }
      return {
        statusCode: HttpStatus.OK,
        body: response,
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async updateAuthUser(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      UpdateAuthUserInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      await this.credentials.authorize(
        input.email,
        FunctionCalledEnum.UPDATE,
        req.tokenData!,
        input.authUserDataToUpdate.role
      );
      const response = await this.authUserController.update(input, req.tokenData!);
      return {
        statusCode: HttpStatus.OK,
        body: response,
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async deleteAuthUser(
    req: HttpRequest<
      FindAuthUserInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const email = req.params.email.trim().toLowerCase();
      await this.credentials.authorize(email, FunctionCalledEnum.DELETE, req.tokenData!);
      const response = await this.authUserController.delete({ email }, req.tokenData!);
      return {
        statusCode: HttpStatus.OK,
        body: response,
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async loginAuthUser(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      LoginAuthUserInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { email, password, role, masterId } = req.body;
      const response = await this.authUserController.login({
        email,
        password,
        role,
        masterId,
      });
      return {
        statusCode: HttpStatus.OK,
        body: response,
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async checkRegistration(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const token = req.tokenData!;
      const response = await this.authUserController.checkUserRegistration(token);
      return {
        statusCode: HttpStatus.OK,
        body: { registered: response },
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async addRole(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      AddRoleInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const token = req.tokenData!;

      await this.authUserController.addNewRole(input, token);
      return {
        statusCode: HttpStatus.NO_CONTENT,
        body: undefined,
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private handleError(error: unknown): HttpResponseData {
    return mapErrorToHttp(error);
  }
}
