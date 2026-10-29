import {
  HttpServer,
  HttpResponseData,
  HttpRequest,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { SubjectController } from '../controller/subject.controller';
import AuthUserMiddleware from '@/modules/@shared/application/middleware/authUser.middleware';
import {
  CreateSubjectInputDto,
  FindAllSubjectInputDto,
  FindSubjectInputDto,
  UpdateSubjectInputDto,
  DeleteSubjectInputDto,
} from '../../application/dto/subject-usecase.dto';
import { createRequestMiddleware } from '@/modules/@shared/application/middleware/request.middleware';
import { FunctionCalledEnum, HttpStatus } from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { SubjectNotFoundError } from '../../application/errors/subject-not-found.error';

/**
 * Route handler for subject management endpoints.
 * Maps HTTP requests to controller methods and handles request validation.
 */
export class SubjectRoute {
  constructor(
    private readonly subjectController: SubjectController,
    private readonly httpGateway: HttpServer,
    private readonly authMiddleware: AuthUserMiddleware
  ) {}

  public routes(): void {
    const REQUIRED_FIELDS_ALL = ['quantity', 'offset'];
    const REQUIRED_FIELDS = ['name', 'description'];
    const REQUIRED_FIELD = ['id'];

    this.httpGateway.get('/subjects', this.findAllSubjects.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND_ALL, REQUIRED_FIELDS_ALL),
    ]);
    this.httpGateway.get('/subject/:id', this.findSubject.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND, REQUIRED_FIELD),
    ]);
    this.httpGateway.post('/subject', this.createSubject.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.CREATE, REQUIRED_FIELDS),
    ]);
    this.httpGateway.patch('/subject', this.updateSubject.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.UPDATE, REQUIRED_FIELD),
    ]);
    this.httpGateway.delete('/subject/:id', this.deleteSubject.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.DELETE, REQUIRED_FIELD),
    ]);
  }

  private async findAllSubjects(
    req: HttpRequest<
      Record<string, never>,
      FindAllSubjectInputDto,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { quantity, offset } = req.query;
      const response = await this.subjectController.findAll(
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

  private async findSubject(
    req: HttpRequest<
      FindSubjectInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.subjectController.find({ id }, req.tokenData!);
      if (!response) {
        throw new SubjectNotFoundError(id);
      }
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async createSubject(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateSubjectInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.subjectController.create(input, req.tokenData!);
      return { statusCode: HttpStatus.CREATED, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async updateSubject(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      UpdateSubjectInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.subjectController.update(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async deleteSubject(
    req: HttpRequest<
      DeleteSubjectInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.subjectController.delete({ id }, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private handleError(error: unknown): HttpResponseData {
    return mapErrorToHttp(error);
  }
}
