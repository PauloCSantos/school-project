import {
  HttpServer,
  HttpResponseData,
  HttpRequest,
} from '@/modules/@shared/infraestructure/http/http.interface';
import AuthUserMiddleware from '@/modules/@shared/interface/middleware/authUser.middleware';
import { UserWorkerController } from '../controller/worker.controller';
import {
  CreateUserWorkerInputDto,
  FindAllUserWorkerInputDto,
  FindUserWorkerInputDto,
  UpdateUserWorkerInputDto,
  DeleteUserWorkerInputDto,
} from '../../application/dto/worker-usecase.dto';
import { createRequestMiddleware } from '@/modules/@shared/interface/middleware/request.middleware';
import {
  FunctionCalledEnum,
  HttpStatus,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { UserNotFoundError } from '../../application/errors/user-not-found.error';

export class UserWorkerRoute {
  constructor(
    private readonly userWorkerController: UserWorkerController,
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
      'creationMode',
    ];
    const REQUIRED_FIELD = ['id'];
    const REQUIRED_FIELDS_PARTIAL = ['salary'];

    this.httpGateway.get('/users-worker', this.findAllUserWorkers.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND_ALL, REQUIRED_FIELDS_ALL),
    ]);

    this.httpGateway.get('/user-worker/:id', this.findUserWorker.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND, REQUIRED_FIELD),
    ]);

    if (!includeLegacyWrites) return;

    this.httpGateway.post('/user-worker', this.createUserWorker.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(
        FunctionCalledEnum.CREATE,
        REQUIRED_FIELDS,
        REQUIRED_FIELDS_PARTIAL
      ),
    ]);

    this.httpGateway.patch('/user-worker', this.updateUserWorker.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.UPDATE, REQUIRED_FIELDS),
    ]);

    this.httpGateway.delete('/user-worker/:id', this.deleteUserWorker.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.DELETE, REQUIRED_FIELD),
    ]);
  }

  private async findAllUserWorkers(
    req: HttpRequest<
      Record<string, never>,
      FindAllUserWorkerInputDto,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { quantity, offset } = req.query;
      const response = await this.userWorkerController.findAll(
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

  private async findUserWorker(
    req: HttpRequest<
      FindUserWorkerInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.userWorkerController.find({ id }, req.tokenData!);
      if (!response) {
        throw new UserNotFoundError(RoleUsersEnum.WORKER, id);
      }
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async createUserWorker(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateUserWorkerInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.userWorkerController.create(input, req.tokenData!);
      return { statusCode: HttpStatus.CREATED, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async updateUserWorker(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      UpdateUserWorkerInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.userWorkerController.update(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async deleteUserWorker(
    req: HttpRequest<
      DeleteUserWorkerInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.userWorkerController.delete({ id }, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private handleError(error: unknown): HttpResponseData {
    return mapErrorToHttp(error);
  }
}
