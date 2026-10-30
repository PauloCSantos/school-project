import { randomUUID } from 'crypto';
import { AppError } from '@/modules/@shared/errors/errors';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import {
  CanonicalScheduleService,
  ScheduleHttpError,
} from '../../application/usecases/schedule/canonical.service';
import {
  HttpServer,
  HttpResponseData,
  HttpRequest,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { ScheduleController } from '../controller/schedule.controller';
import AuthUserMiddleware from '@/modules/@shared/application/middleware/authUser.middleware';
import {
  CreateScheduleInputDto,
  FindAllScheduleInputDto,
  UpdateScheduleInputDto,
  AddLessonsInputDto,
  RemoveLessonsInputDto,
  FindScheduleInputDto,
  DeleteScheduleInputDto,
} from '../../application/dto/schedule-usecase.dto';
import { createRequestMiddleware } from '@/modules/@shared/application/middleware/request.middleware';
import { FunctionCalledEnum, HttpStatus } from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { ScheduleNotFoundError } from '../../application/errors/schedule-not-found.error';

/**
 * Route handler for schedule management endpoint.
 */
export default class ScheduleRoute {
  constructor(
    private readonly scheduleController: ScheduleController,
    private readonly httpGateway: HttpServer,
    private readonly authMiddleware: AuthUserMiddleware,
    private readonly token?: TokenService,
    private readonly canonical?: CanonicalScheduleService
  ) {}

  public routes(): void {
    if (this.canonical && this.token) this.canonicalRoutes();
    const REQUIRED_FIELDS_ALL = ['quantity', 'offset'];
    const REQUIRED_FIELDS_ADD = ['id', 'newLessonsList'];
    const REQUIRED_FIELDS_REMOVE = ['id', 'lessonsListToRemove'];
    const REQUIRED_FIELDS = ['student', 'curriculum', 'lessonsList'];
    const REQUIRED_FIELD = ['id'];

    this.httpGateway.get('/schedules', this.findAllSchedules.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND_ALL, REQUIRED_FIELDS_ALL),
    ]);
    this.httpGateway.post('/schedule', this.createSchedule.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.CREATE, REQUIRED_FIELDS),
    ]);
    this.httpGateway.get('/schedule/:id', this.findSchedule.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND, REQUIRED_FIELD),
    ]);
    this.httpGateway.patch('/schedule', this.updateSchedule.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.UPDATE, REQUIRED_FIELDS),
    ]);
    this.httpGateway.delete('/schedule/:id', this.deleteSchedule.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.DELETE, REQUIRED_FIELD),
    ]);
    this.httpGateway.post('/schedule/lesson/add', this.addLessons.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.ADD, REQUIRED_FIELDS_ADD),
    ]);
    this.httpGateway.post('/schedule/lesson/remove', this.removeLessons.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.REMOVE, REQUIRED_FIELDS_REMOVE),
    ]);
  }

  private canonicalRoutes(): void {
    const service = this.canonical!,
      server = this.httpGateway,
      root = '/api/v1/schedules';
    type Request = HttpRequest<
      Record<string, string>,
      Record<string, unknown>,
      unknown,
      Record<string, string | undefined>
    >;
    const safe =
      (handler: (r: Request, t: TokenData) => Promise<HttpResponseData>) =>
      async (r: Request): Promise<HttpResponseData> => {
        const requestId = randomUUID(),
          headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
        try {
          const auth = r.headers.authorization;
          const t = auth?.startsWith('Bearer ')
            ? await this.token!.validateToken(auth.slice(7))
            : null;
          if (!t) throw new ScheduleHttpError(401, 'UNAUTHORIZED', 'Sessão inválida.');
          const response = await handler(r, t);
          return { ...response, headers: { ...headers, ...response.headers } };
        } catch (error) {
          const mapped =
            error instanceof ScheduleHttpError
              ? {
                  statusCode: error.status,
                  body: { code: error.code, message: error.message },
                }
              : error instanceof AppError
                ? mapErrorToHttp(error)
                : {
                    statusCode: 500,
                    body: { code: 'INTERNAL_ERROR', message: 'Erro interno.' },
                  };
          return {
            statusCode: mapped.statusCode,
            body: { error: { ...mapped.body, requestId } },
            headers,
          };
        }
      };
    const response = (
      body: { meta: { version: number } },
      statusCode = 200
    ): HttpResponseData => ({
      statusCode,
      body,
      headers: { ETag: '"' + body.meta.version + '"' },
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
    server.get(
      root + '/:id/eligible-lessons',
      safe(async (r, t) => ({
        statusCode: 200,
        body: await service.listEligible(t, r.params.id, r.query),
      })),
      []
    );
    server.patch(
      root + '/:id',
      safe(async (r, t) => {
        if (
          r.headers['content-type']?.split(';')[0].trim() !==
          'application/merge-patch+json'
        )
          throw new ScheduleHttpError(
            400,
            'BAD_REQUEST',
            'Use application/merge-patch+json.'
          );
        return response(
          await service.patch(t, r.params.id, r.body, r.headers['if-match'])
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
        root + '/:id/lessons/:lessonId',
        safe(async (r, t) => {
          if (
            r.body !== undefined &&
            (r.body === null ||
              typeof r.body !== 'object' ||
              Array.isArray(r.body) ||
              Object.keys(r.body).length)
          )
            throw new ScheduleHttpError(400, 'BAD_REQUEST', 'Pedido inválido.');
          await service.lesson(
            t,
            r.params.id,
            r.params.lessonId,
            r.headers['if-match'],
            method === 'delete'
          );
          return { statusCode: 204, body: undefined };
        }),
        []
      );
  }

  private async findAllSchedules(
    req: HttpRequest<
      Record<string, never>,
      FindAllScheduleInputDto,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { quantity, offset } = req.query;
      const schedules = await this.scheduleController.findAll(
        {
          quantity,
          offset,
        },
        req.tokenData!
      );
      return { statusCode: HttpStatus.OK, body: schedules };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async createSchedule(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateScheduleInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const schedule = await this.scheduleController.create(input, req.tokenData!);
      return { statusCode: HttpStatus.CREATED, body: schedule };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async findSchedule(
    req: HttpRequest<
      FindScheduleInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.scheduleController.find({ id }, req.tokenData!);
      if (!response) {
        throw new ScheduleNotFoundError(id);
      }
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async updateSchedule(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      UpdateScheduleInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.scheduleController.update(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async deleteSchedule(
    req: HttpRequest<
      DeleteScheduleInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.scheduleController.delete({ id }, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async addLessons(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      AddLessonsInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.scheduleController.addLessons(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async removeLessons(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      RemoveLessonsInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.scheduleController.removeLessons(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private handleError(error: unknown): HttpResponseData {
    return mapErrorToHttp(error);
  }
}
