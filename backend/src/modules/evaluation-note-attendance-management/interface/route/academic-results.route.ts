import { randomUUID } from 'crypto';
import type { AcademicDistributionCoordinator } from '@/application/coordination/academic-distribution.coordinator';
import type { AcademicGradeCoordinator } from '@/application/coordination/academic-grade.coordinator';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import type {
  HttpRequest,
  HttpResponseData,
  HttpServer,
} from '@/modules/@shared/infraestructure/http/http.interface';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicResultsQueryService } from '@/modules/academic-view/application/academic-results-query.service';
import type TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;
type Handler = (request: Request, context: TokenData) => Promise<HttpResponseData>;

const api = '/api/v1';

function result(body: unknown): HttpResponseData {
  return { statusCode: 200, body };
}

function versioned<T>(body: { data: T; meta: { version: number } }, receiptId?: string) {
  return {
    ...result({ data: body.data, meta: body.meta }),
    headers: {
      ETag: '"' + body.meta.version + '"',
      ...(receiptId
        ? { 'Operation-Receipt': api + '/operation-receipts/' + receiptId }
        : {}),
    },
  };
}

export class AcademicResultsRoute {
  constructor(
    private readonly http: HttpServer,
    private readonly sessions: TokenService,
    private readonly distributions: Pick<
      AcademicDistributionCoordinator,
      'get' | 'replace'
    >,
    private readonly grades: Pick<AcademicGradeCoordinator, 'writeBatch'>,
    private readonly queries: AcademicResultsQueryService
  ) {}

  routes(): void {
    const distribution = api + '/lessons/:lessonId/academic-distribution';
    this.http.get(
      distribution,
      this.contextual(async (r, context) =>
        versioned(await this.distributions.get(context, r.params.lessonId))
      ),
      [],
      { transaction: 'read' }
    );
    this.http.put(
      distribution,
      this.contextual(async (r, context) => {
        const response = await this.distributions.replace(
          context,
          r.params.lessonId,
          r.body,
          r.headers['if-match'],
          r.headers['idempotency-key']
        );
        return versioned(response, response.receiptId);
      }),
      []
    );
    this.http.post(
      api + '/evaluations/:evaluationId/grade-batches',
      this.contextual(async (r, context) => {
        const response = await this.grades.writeBatch(
          context,
          r.params.evaluationId,
          r.body,
          r.headers['idempotency-key'],
          r.headers['if-match']
        );
        return versioned(response, response.data.receiptId);
      }),
      []
    );
    this.http.get(
      api + '/academic/attempts/:attemptId/evaluation-requirements',
      this.contextual(async (r, context) =>
        result(
          await this.queries.evaluationRequirements(context, r.params.attemptId, r.query)
        )
      ),
      [],
      { transaction: 'read' }
    );
    this.http.get(
      api + '/academic/journeys/:journeyId/results',
      this.contextual(async (r, context) =>
        result(await this.queries.currentResults(context, r.params.journeyId, r.query))
      ),
      [],
      { transaction: 'read' }
    );
  }

  private contextual(handler: Handler) {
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
