import { randomUUID } from 'crypto';
import type { AcademicScheduleCoordinator } from '@/application/coordination/academic-schedule.coordinator';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import type {
  HttpRequest,
  HttpResponseData,
  HttpServer,
} from '@/modules/@shared/infraestructure/http/http.interface';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;

export function receiptHeader(receiptId?: string): Record<string, string> {
  return receiptId
    ? { 'Operation-Receipt': '/api/v1/operation-receipts/' + receiptId }
    : {};
}

function resource(data: { version: number }, receiptId?: string): HttpResponseData {
  return {
    statusCode: 200,
    headers: { ETag: '"' + data.version + '"', ...receiptHeader(receiptId) },
    body: { data, meta: { version: data.version } },
  };
}

export class AcademicScheduleRoute {
  constructor(
    private readonly http: HttpServer,
    private readonly sessions: {
      validateToken(token: string): Promise<TokenData | null>;
    },
    private readonly schedule: Pick<
      AcademicScheduleCoordinator,
      'get' | 'listOptions' | 'replace'
    >
  ) {}

  routes(): void {
    const schedulePath = '/api/v1/lessons/:lessonId/academic-schedule';
    this.http.get(
      '/api/v1/academic/meeting-options',
      this.contextual(async (request, context) => ({
        statusCode: 200,
        body: await this.schedule.listOptions(context, request.query),
      })),
      [],
      { transaction: 'read' }
    );
    this.http.get(
      schedulePath,
      this.contextual(async (request, context) =>
        resource(await this.schedule.get(context, request.params.lessonId))
      ),
      [],
      { transaction: 'read' }
    );
    this.http.put(
      schedulePath,
      this.contextual(async (request, context) => {
        const result = await this.schedule.replace(
          context,
          request.params.lessonId,
          request.body,
          request.headers['if-match'],
          request.headers['idempotency-key']
        );
        return resource(result.data, result.receiptId);
      }),
      []
    );
  }

  private contextual(
    handler: (request: Request, context: TokenData) => Promise<HttpResponseData>
  ) {
    return async (request: Request): Promise<HttpResponseData> => {
      const requestId = randomUUID();
      const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
      try {
        const bearer = request.headers.authorization;
        const context = bearer?.startsWith('Bearer ')
          ? await this.sessions.validateToken(bearer.slice(7))
          : null;
        if (!context)
          throw new AppError(
            ErrorKindEnum.UNAUTHORIZED,
            'UNAUTHORIZED',
            'Sessão inválida.'
          );
        const response = await handler(request, context);
        return { ...response, headers: { ...headers, ...response.headers } };
      } catch (error) {
        const failure = mapErrorToHttp(error);
        return {
          statusCode: failure.statusCode,
          headers,
          body: { error: { ...failure.body, requestId } },
        };
      }
    };
  }
}
