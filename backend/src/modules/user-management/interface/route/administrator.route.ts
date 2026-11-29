import {
  HttpServer,
  HttpResponseData,
  HttpRequest,
} from '@/modules/@shared/infraestructure/http/http.interface';
import AuthUserMiddleware from '@/modules/@shared/interface/middleware/authUser.middleware';
import { UserAdministratorController } from '../controller/administrator.controller';
import {
  CreateUserAdministratorInputDto,
  FindAllUserAdministratorInputDto,
  FindUserAdministratorInputDto,
  UpdateUserAdministratorInputDto,
  DeleteUserAdministratorInputDto,
} from '../../application/dto/administrator-usecase.dto';
import { createRequestMiddleware } from '@/modules/@shared/interface/middleware/request.middleware';
import {
  FunctionCalledEnum,
  HttpStatus,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { UserNotFoundError } from '../../application/errors/user-not-found.error';

export class UserAdministratorRoute {
  constructor(
    private readonly userAdministratorController: UserAdministratorController,
    private readonly httpGateway: HttpServer,
    private readonly authMiddleware: AuthUserMiddleware
  ) {}

  public routes(includeLegacyWrites = true): void {
    const REQUIRED_FIELDS_ALL = ['quantity', 'offset'];
    const REQUIRED_FIELDS = [
      'name',
      'address',
      'email',
      'birthday',
      'salary',
      'graduation',
      'creationMode',
    ];
    const REQUIRED_FIELD = ['id'];
    const REQUIRED_FIELDS_PARTIAL = ['email', 'salary', 'graduation'];

    this.httpGateway.get(
      '/users-administrator',
      this.findAllUserAdministrators.bind(this),
      [
        this.authMiddleware,
        createRequestMiddleware(FunctionCalledEnum.FIND_ALL, REQUIRED_FIELDS_ALL),
      ]
    );

    this.httpGateway.get(
      '/user-administrator/:id',
      this.findUserAdministrator.bind(this),
      [
        this.authMiddleware,
        createRequestMiddleware(FunctionCalledEnum.FIND, REQUIRED_FIELD),
      ]
    );

    if (!includeLegacyWrites) return;

    this.httpGateway.post(
      '/user-administrator',
      this.createUserAdministrator.bind(this),
      [
        this.authMiddleware,
        createRequestMiddleware(
          FunctionCalledEnum.CREATE,
          REQUIRED_FIELDS,
          REQUIRED_FIELDS_PARTIAL
        ),
      ]
    );

    this.httpGateway.patch(
      '/user-administrator',
      this.updateUserAdministrator.bind(this),
      [
        this.authMiddleware,
        createRequestMiddleware(FunctionCalledEnum.UPDATE, REQUIRED_FIELDS),
      ]
    );

    this.httpGateway.delete(
      '/user-administrator/:id',
      this.deleteUserAdministrator.bind(this),
      [
        this.authMiddleware,
        createRequestMiddleware(FunctionCalledEnum.DELETE, REQUIRED_FIELD),
      ]
    );
  }

  private async findAllUserAdministrators(
    req: HttpRequest<
      Record<string, never>,
      FindAllUserAdministratorInputDto,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { quantity, offset } = req.query;
      const response = await this.userAdministratorController.findAll(
        {
          quantity,
          offset,
        },
        req.tokenData!
      );
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async findUserAdministrator(
    req: HttpRequest<
      FindUserAdministratorInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.userAdministratorController.find(
        { id },
        req.tokenData!
      );
      if (!response) {
        throw new UserNotFoundError(RoleUsersEnum.ADMINISTRATOR, id);
      }
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async createUserAdministrator(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateUserAdministratorInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.userAdministratorController.create(
        input,
        req.tokenData!
      );
      return { statusCode: HttpStatus.CREATED, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async updateUserAdministrator(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      UpdateUserAdministratorInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const updatedAdministrator = await this.userAdministratorController.update(
        input,
        req.tokenData!
      );
      return { statusCode: HttpStatus.OK, body: updatedAdministrator };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async deleteUserAdministrator(
    req: HttpRequest<
      DeleteUserAdministratorInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.userAdministratorController.delete(
        { id },
        req.tokenData!
      );
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private handleError(error: unknown): HttpResponseData {
    return mapErrorToHttp(error);
  }
}
