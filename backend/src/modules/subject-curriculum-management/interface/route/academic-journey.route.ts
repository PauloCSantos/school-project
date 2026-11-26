import { randomUUID } from 'crypto';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import type {
  HttpRequest,
  HttpResponseData,
  HttpServer,
} from '@/modules/@shared/infraestructure/http/http.interface';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicSessions } from '../../application/public';
import {
  type AcademicJourneyService,
  attemptPath,
  journeyAdditionsPath,
  journeyPath,
} from '../../application/services/academic-journey.service';
import { academicBase } from '../../application/services/academic-structure-operations';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | string[] | undefined>
>;
type Handler = (request: Request, context: TokenData) => Promise<HttpResponseData>;

function list(body: unknown): HttpResponseData {
  return { statusCode: 200, body };
}

function resource(
  data: { version: number },
  receiptId?: string,
  statusCode = 200,
  version = data.version
): HttpResponseData {
  return {
    statusCode,
    headers: {
      ETag: '"' + version + '"',
      ...(receiptId
        ? { 'Operation-Receipt': academicBase + '/operation-receipts/' + receiptId }
        : {}),
    },
    body: { data, meta: { version } },
  };
}

export class AcademicJourneyRoute {
  constructor(
    private readonly http: HttpServer,
    private readonly sessions: AcademicSessions,
    private readonly journeys: AcademicJourneyService
  ) {}

  routes(): void {
    const journey = journeyPath + '/:journeyId';
    const attempt = attemptPath + '/:attemptId';
    this.get(journeyPath, async (r, t) =>
      list(await this.journeys.listJourneys(t, r.query))
    );
    this.get(journey, async (r, t) =>
      resource(await this.journeys.getJourney(t, r.params.journeyId))
    );
    this.get(journey + '/obligations', async (r, t) =>
      list(await this.journeys.listObligations(t, r.params.journeyId, r.query))
    );
    this.get(journey + '/adjustments', async (r, t) =>
      list(await this.journeys.listPlacements(t, r.params.journeyId, r.query))
    );
    this.get(journey + '/eligible-lessons', async (r, t) =>
      list(await this.journeys.listEligibleLessons(t, r.params.journeyId, r.query))
    );
    this.get(attemptPath, async (r, t) =>
      list(await this.journeys.listAttempts(t, r.query))
    );
    this.get(attempt, async (r, t) =>
      resource(await this.journeys.getAttempt(t, r.params.attemptId))
    );

    this.http.post(
      journeyPath,
      this.contextual(async (r, t) => {
        const result = await this.journeys.createJourney(
          t,
          r.body,
          r.headers['idempotency-key']
        );
        return resource(result.data, result.receiptId, 201);
      }),
      []
    );
    this.http.post(
      journey + '/adjustments',
      this.contextual(async (r, t) => {
        const result = await this.journeys.adjustPlacement(
          t,
          r.params.journeyId,
          r.body,
          r.headers['idempotency-key'],
          r.headers['if-match']
        );
        return resource(result.data, result.receiptId, 201, result.journeyVersion);
      }),
      []
    );
    this.http.post(
      journeyAdditionsPath(':curriculumId'),
      this.contextual(async (r, t) => {
        const result = await this.journeys.addFutureSubjects(
          t,
          r.params.curriculumId,
          r.body,
          r.headers['idempotency-key'],
          r.headers['if-match']
        );
        return resource(result.data, result.receiptId, 201);
      }),
      []
    );
    this.http.post(
      attemptPath,
      this.contextual(async (r, t) => {
        const result = await this.journeys.createAttempt(
          t,
          r.body,
          r.headers['idempotency-key']
        );
        return resource(result.data, result.receiptId, 201);
      }),
      []
    );
    this.http.put(
      attempt + '/participation',
      this.contextual(async (r, t) => {
        const result = await this.journeys.updateParticipation(
          t,
          r.params.attemptId,
          r.body,
          r.headers['idempotency-key'],
          r.headers['if-match']
        );
        return resource(result.data, result.receiptId);
      }),
      []
    );
    this.http.delete(
      attempt + '/participation',
      this.contextual(async (r, t) => {
        const result = await this.journeys.endParticipation(
          t,
          r.params.attemptId,
          r.headers['idempotency-key'],
          r.headers['if-match']
        );
        return resource(result.data, result.receiptId);
      }),
      []
    );
  }

  private get(path: string, handler: Handler): void {
    this.http.get(path, this.contextual(handler), [], { transaction: 'read' });
  }

  private contextual(handler: Handler): (request: Request) => Promise<HttpResponseData> {
    return async request => {
      const requestId = randomUUID();
      const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
      try {
        const { authorization } = request.headers;
        const context =
          typeof authorization === 'string' && authorization.startsWith('Bearer ')
            ? await this.sessions.validateToken(authorization.slice(7))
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
