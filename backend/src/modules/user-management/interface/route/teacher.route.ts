import {
  HttpServer,
  HttpResponseData,
  HttpRequest,
} from '@/modules/@shared/infraestructure/http/http.interface';
import AuthUserMiddleware from '@/modules/@shared/interface/middleware/authUser.middleware';
import { UserTeacherController } from '../controller/teacher.controller';
import {
  CreateUserTeacherInputDto,
  FindAllUserTeacherInputDto,
  FindUserTeacherInputDto,
  UpdateUserTeacherInputDto,
  DeleteUserTeacherInputDto,
} from '../../application/dto/teacher-usecase.dto';
import { createRequestMiddleware } from '@/modules/@shared/interface/middleware/request.middleware';
import {
  FunctionCalledEnum,
  HttpStatus,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { UserNotFoundError } from '../../application/errors/user-not-found.error';

export class UserTeacherRoute {
  constructor(
    private readonly userTeacherController: UserTeacherController,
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
      'academicDegrees',
      'creationMode',
    ];
    const REQUIRED_FIELD = ['id'];
    const REQUIRED_FIELDS_PARTIAL = ['graduation', 'salary', 'academicDegrees'];

    this.httpGateway.get('/users-teacher', this.findAllUserTeachers.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND_ALL, REQUIRED_FIELDS_ALL),
    ]);

    this.httpGateway.get('/user-teacher/:id', this.findUserTeacher.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND, REQUIRED_FIELD),
    ]);

    if (!includeLegacyWrites) return;

    this.httpGateway.post('/user-teacher', this.createUserTeacher.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(
        FunctionCalledEnum.CREATE,
        REQUIRED_FIELDS,
        REQUIRED_FIELDS_PARTIAL
      ),
    ]);

    this.httpGateway.patch('/user-teacher', this.updateUserTeacher.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.UPDATE, REQUIRED_FIELDS),
    ]);

    this.httpGateway.delete('/user-teacher/:id', this.deleteUserTeacher.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.DELETE, REQUIRED_FIELD),
    ]);
  }

  private async findAllUserTeachers(
    req: HttpRequest<
      Record<string, never>,
      FindAllUserTeacherInputDto,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { quantity, offset } = req.query;
      const response = await this.userTeacherController.findAll(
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

  private async createUserTeacher(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateUserTeacherInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const resolve = await this.userTeacherController.create(input, req.tokenData!);
      return { statusCode: HttpStatus.CREATED, body: resolve };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async findUserTeacher(
    req: HttpRequest<
      FindUserTeacherInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.userTeacherController.find({ id }, req.tokenData!);
      if (!response) {
        throw new UserNotFoundError(RoleUsersEnum.TEACHER, id);
      }
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async updateUserTeacher(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      UpdateUserTeacherInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.userTeacherController.update(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async deleteUserTeacher(
    req: HttpRequest<
      DeleteUserTeacherInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.userTeacherController.delete({ id }, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private handleError(error: unknown): HttpResponseData {
    return mapErrorToHttp(error);
  }
}
