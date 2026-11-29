import {
  HttpServer,
  HttpResponseData,
  HttpRequest,
} from '@/modules/@shared/infraestructure/http/http.interface';
import AuthUserMiddleware from '@/modules/@shared/interface/middleware/authUser.middleware';
import { UserMasterController } from '../controller/master.controller';
import {
  CreateUserMasterInputDto,
  FindUserMasterInputDto,
  UpdateUserMasterInputDto,
} from '../../application/dto/master-usecase.dto';
import { createRequestMiddleware } from '@/modules/@shared/interface/middleware/request.middleware';
import {
  FunctionCalledEnum,
  HttpStatus,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { UserNotFoundError } from '../../application/errors/user-not-found.error';

export class UserMasterRoute {
  constructor(
    private readonly userMasterController: UserMasterController,
    private readonly httpGateway: HttpServer,
    private readonly authMiddleware: AuthUserMiddleware
  ) {}

  public routes(includeLegacyWrites = true): void {
    const REQUIRED_FIELDS = [
      'name',
      'address',
      'email',
      'birthday',
      'cnpj',
      'creationMode',
    ];
    const REQUIRED_FIELD = ['id'];
    const REQUIRED_FIELDS_PARTIAL = ['email'];

    this.httpGateway.get('/user-master/:id', this.findUserMaster.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND, REQUIRED_FIELD),
    ]);

    if (!includeLegacyWrites) return;

    this.httpGateway.post('/user-master', this.createUserMaster.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(
        FunctionCalledEnum.CREATE,
        REQUIRED_FIELDS.filter(field => field !== 'cnpj'),
        REQUIRED_FIELDS_PARTIAL
      ),
    ]);

    this.httpGateway.patch('/user-master', this.updateUserMaster.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.UPDATE, REQUIRED_FIELDS),
    ]);
  }

  private async createUserMaster(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateUserMasterInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const reponse = await this.userMasterController.create(input, req.tokenData!);
      return { statusCode: HttpStatus.CREATED, body: reponse };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async findUserMaster(
    req: HttpRequest<
      FindUserMasterInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.userMasterController.find({ id }, req.tokenData!);
      if (!response) {
        throw new UserNotFoundError(RoleUsersEnum.MASTER, id);
      }
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async updateUserMaster(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      UpdateUserMasterInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.userMasterController.update(input, req.tokenData!);

      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private handleError(error: unknown): HttpResponseData {
    return mapErrorToHttp(error);
  }
}
