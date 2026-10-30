import { AppError } from '@/modules/@shared/errors/errors';
import { randomUUID } from 'crypto';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { CanonicalLessonService } from '../../application/usecases/lesson/canonical.service';
import {
  HttpServer,
  HttpResponseData,
  HttpRequest,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { LessonController } from '../controller/lesson.controller';
import AuthUserMiddleware from '@/modules/@shared/application/middleware/authUser.middleware';
import {
  CreateLessonInputDto,
  FindAllLessonInputDto,
  FindLessonInputDto,
  UpdateLessonInputDto,
  DeleteLessonInputDto,
  AddStudentsInputDto,
  RemoveStudentsInputDto,
  AddDayInputDto,
  RemoveDayInputDto,
  AddTimeInputDto,
  RemoveTimeInputDto,
} from '../../application/dto/lesson-usecase.dto';
import { createRequestMiddleware } from '@/modules/@shared/application/middleware/request.middleware';
import {
  ErrorKindEnum,
  FunctionCalledEnum,
  HttpStatus,
} from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { ScheduleNotFoundError } from '../../application/errors/schedule-not-found.error';

/**
 * Route handler for lesson management endpoints.
 * Maps HTTP requests to controller methods and handles request validation.
 */
export default class LessonRoute {
  constructor(
    private readonly lessonController: LessonController,
    private readonly httpGateway: HttpServer,
    private readonly authMiddleware: AuthUserMiddleware,
    private readonly token?: TokenService,
    private readonly canonical?: CanonicalLessonService,
    private readonly transfers?: { patch: CanonicalLessonService['patch'] }
  ) {}

  public routes(): void {
    if (this.canonical && this.token) this.canonicalRoutes();
    const REQUIRED_FIELDS_ALL = ['quantity', 'offset'];
    const REQUIRED_FIELDS = [
      'name',
      'duration',
      'teacher',
      'studentsList',
      'subject',
      'days',
      'times',
      'semester',
    ];
    const REQUIRED_FIELD = ['id'];
    const REQUIRED_FIELDS_ADD_STUDENT = ['id', 'newStudentsList'];
    const REQUIRED_FIELDS_REMOVE_STUDENT = ['id', 'studentsListToRemove'];
    const REQUIRED_FIELDS_ADD_DAY = ['id', 'newDaysList'];
    const REQUIRED_FIELDS_REMOVE_DAY = ['id', 'daysListToRemove'];
    const REQUIRED_FIELDS_ADD_TIME = ['id', 'newTimesList'];
    const REQUIRED_FIELDS_REMOVE_TIME = ['id', 'timesListToRemove'];

    this.httpGateway.get('/lessons', this.findAllLessons.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND_ALL, REQUIRED_FIELDS_ALL),
    ]);
    this.httpGateway.get('/lesson/:id', this.findLesson.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND, REQUIRED_FIELD),
    ]);
    this.httpGateway.post('/lesson', this.createLesson.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.CREATE, REQUIRED_FIELDS),
    ]);
    this.httpGateway.patch('/lesson', this.updateLesson.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.UPDATE, REQUIRED_FIELD),
    ]);
    this.httpGateway.delete('/lesson/:id', this.deleteLesson.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.DELETE, REQUIRED_FIELD),
    ]);
    this.httpGateway.post('/lesson/student/add', this.addStudents.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.ADD, REQUIRED_FIELDS_ADD_STUDENT),
    ]);
    this.httpGateway.post('/lesson/student/remove', this.removeStudents.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.REMOVE, REQUIRED_FIELDS_REMOVE_STUDENT),
    ]);
    this.httpGateway.post('/lesson/day/add', this.addDay.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.ADD, REQUIRED_FIELDS_ADD_DAY),
    ]);
    this.httpGateway.post('/lesson/day/remove', this.removeDay.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.REMOVE, REQUIRED_FIELDS_REMOVE_DAY),
    ]);
    this.httpGateway.post('/lesson/time/add', this.addTime.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.ADD, REQUIRED_FIELDS_ADD_TIME),
    ]);
    this.httpGateway.post('/lesson/time/remove', this.removeTime.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.REMOVE, REQUIRED_FIELDS_REMOVE_TIME),
    ]);
  }

  private canonicalRoutes(): void {
    const service = this.canonical!;
    const server = this.httpGateway;
    const root = '/api/v1/lessons';
    type Request = HttpRequest<
      Record<string, string>,
      Record<string, unknown>,
      unknown,
      Record<string, string | undefined>
    >;
    const safe =
      (handler: (r: Request, t: TokenData) => Promise<HttpResponseData>) =>
      async (r: Request): Promise<HttpResponseData> => {
        const requestId = randomUUID();
        const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
        try {
          const auth = r.headers.authorization;
          const t = auth?.startsWith('Bearer ')
            ? await this.token!.validateToken(auth.slice(7))
            : null;
          if (!t)
            throw new AppError(
              ErrorKindEnum.UNAUTHORIZED,
              'UNAUTHORIZED',
              'Sessão inválida.'
            );
          const response = await handler(r, t);
          return { ...response, headers: { ...headers, ...response.headers } };
        } catch (error) {
          const mapped = mapErrorToHttp(error);
          return {
            statusCode: mapped.statusCode,
            body: { error: { ...mapped.body, requestId } },
            headers,
          };
        }
      };
    const response = (
      body: { meta?: { version: number } },
      statusCode = 200
    ): HttpResponseData => ({
      statusCode,
      body,
      ...(body.meta ? { headers: { ETag: '"' + body.meta.version + '"' } } : {}),
    });
    server.get(
      root,
      safe(async (r, t) => ({ statusCode: 200, body: await service.list(t, r.query) })),
      []
    );
    server.post(
      root,
      safe(async (r, t) =>
        response(await service.create(t, r.body, r.headers['idempotency-key']), 201)
      ),
      []
    );
    server.get(
      root + '/:id',
      safe(async (r, t) => response(await service.get(t, r.params.id))),
      []
    );
    server.patch(
      root + '/:id',
      safe(async (r, t) => {
        if (
          r.headers['content-type']?.split(';')[0].trim() !==
          'application/merge-patch+json'
        )
          throw new AppError(
            ErrorKindEnum.BAD_REQUEST,
            'BAD_REQUEST',
            'Use application/merge-patch+json.'
          );
        return response(
          await (this.transfers ?? service).patch(
            t,
            r.params.id,
            r.body,
            r.headers['if-match']
          )
        );
      }),
      []
    );
    server.delete(
      root + '/:id',
      safe(async (r, t) => {
        await service.deactivate(t, r.params.id, r.headers['if-match']);
        return { statusCode: 204, body: undefined };
      }),
      []
    );
    for (const method of ['put', 'delete'] as const)
      server[method](
        root + '/:id/students/:studentId',
        safe(async (r, t) => {
          await service.student(
            t,
            r.params.id,
            r.params.studentId,
            r.headers['if-match'],
            method === 'delete'
          );
          return { statusCode: 204, body: undefined };
        }),
        []
      );
    server.post(
      root + '/:id/meetings',
      safe(async (r, t) => ({
        statusCode: 201,
        body: await service.addMeeting(
          t,
          r.params.id,
          r.body,
          r.headers['if-match'],
          r.headers['idempotency-key']
        ),
      })),
      []
    );
    server.delete(
      root + '/:id/meetings/:meetingId',
      safe(async (r, t) => {
        await service.removeMeeting(
          t,
          r.params.id,
          r.params.meetingId,
          r.headers['if-match']
        );
        return { statusCode: 204, body: undefined };
      }),
      []
    );
  }

  private async findAllLessons(
    req: HttpRequest<
      Record<string, never>,
      FindAllLessonInputDto,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { quantity, offset } = req.query;
      const lessons = await this.lessonController.findAll(
        { quantity, offset },
        req.tokenData!
      );
      return { statusCode: HttpStatus.OK, body: lessons };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async findLesson(
    req: HttpRequest<
      FindLessonInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const lesson = await this.lessonController.find({ id }, req.tokenData!);
      if (!lesson) {
        throw new ScheduleNotFoundError(id);
      }
      return { statusCode: HttpStatus.OK, body: lesson };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async createLesson(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateLessonInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const lesson = await this.lessonController.create(input, req.tokenData!);
      return { statusCode: HttpStatus.CREATED, body: lesson };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async updateLesson(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      UpdateLessonInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.lessonController.update(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async deleteLesson(
    req: HttpRequest<
      DeleteLessonInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.lessonController.delete({ id }, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async addStudents(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      AddStudentsInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.lessonController.addStudents(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async removeStudents(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      RemoveStudentsInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.lessonController.removeStudents(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async addDay(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      AddDayInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.lessonController.addDay(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async removeDay(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      RemoveDayInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.lessonController.removeDay(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async addTime(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      AddTimeInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.lessonController.addTime(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async removeTime(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      RemoveTimeInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.lessonController.removeTime(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private handleError(error: unknown): HttpResponseData {
    return mapErrorToHttp(error);
  }
}
