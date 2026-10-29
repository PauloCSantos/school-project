import {
  HttpServer,
  HttpResponseData,
  HttpRequest,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { CurriculumController } from '../controller/curriculum.controller';
import AuthUserMiddleware from '@/modules/@shared/application/middleware/authUser.middleware';
import {
  CreateCurriculumInputDto,
  FindAllCurriculumInputDto,
  FindCurriculumInputDto,
  UpdateCurriculumInputDto,
  DeleteCurriculumInputDto,
  AddSubjectsInputDto,
  RemoveSubjectsInputDto,
} from '../../application/dto/curriculum-usecase.dto';
import { createRequestMiddleware } from '@/modules/@shared/application/middleware/request.middleware';
import { FunctionCalledEnum, HttpStatus } from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { CurriculumNotFoundError } from '../../application/errors/curriculum-not-found.error';

/**
 * Route handler for curriculum management endpoints.
 * Maps HTTP requests to controller methods and handles request validation.
 */
export class CurriculumRoute {
  constructor(
    private readonly curriculumController: CurriculumController,
    private readonly httpGateway: HttpServer,
    private readonly authMiddleware: AuthUserMiddleware
  ) {}

  public routes(): void {
    const REQUIRED_FIELDS_ALL = ['quantity', 'offset'];
    const REQUIRED_FIELDS_ADD = ['id', 'newSubjectsList'];
    const REQUIRED_FIELDS_REMOVE = ['id', 'subjectsListToRemove'];
    const REQUIRED_FIELDS = ['name', 'subjectsList', 'yearsToComplete'];
    const REQUIRED_FIELD = ['id'];

    this.httpGateway.get('/curriculums', this.findAllCurriculums.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND_ALL, REQUIRED_FIELDS_ALL),
    ]);
    this.httpGateway.get('/curriculum/:id', this.findCurriculum.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND, REQUIRED_FIELD),
    ]);
    this.httpGateway.post('/curriculum', this.createCurriculum.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.CREATE, REQUIRED_FIELDS),
    ]);
    this.httpGateway.patch('/curriculum', this.updateCurriculum.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.UPDATE, REQUIRED_FIELD),
    ]);
    this.httpGateway.delete('/curriculum/:id', this.deleteCurriculum.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.DELETE, REQUIRED_FIELD),
    ]);
    this.httpGateway.post('/curriculum/subject/add', this.addSubjects.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.ADD, REQUIRED_FIELDS_ADD),
    ]);
    this.httpGateway.post('/curriculum/subject/remove', this.removeSubjects.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.REMOVE, REQUIRED_FIELDS_REMOVE),
    ]);
  }

  private async findAllCurriculums(
    req: HttpRequest<
      Record<string, never>,
      FindAllCurriculumInputDto,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { quantity, offset } = req.query;
      const response = await this.curriculumController.findAll(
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

  private async findCurriculum(
    req: HttpRequest<
      FindCurriculumInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.curriculumController.find({ id }, req.tokenData!);
      if (!response) {
        throw new CurriculumNotFoundError(id);
      }
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async createCurriculum(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateCurriculumInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.curriculumController.create(input, req.tokenData!);
      return { statusCode: HttpStatus.CREATED, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async updateCurriculum(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      UpdateCurriculumInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.curriculumController.update(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async deleteCurriculum(
    req: HttpRequest<
      DeleteCurriculumInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.curriculumController.delete({ id }, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async addSubjects(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      AddSubjectsInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.curriculumController.addSubjects(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async removeSubjects(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      RemoveSubjectsInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.curriculumController.removeSubjects(
        input,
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
