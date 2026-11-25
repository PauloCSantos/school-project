import { UnitOfWork } from '../../application/unit-of-work';
import { mapErrorToHttp } from './error.mapper';
import express, { Application, Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';
import cors, { CorsOptions } from 'cors';
import { HttpServer, HttpRequest, HttpResponseData } from './http.interface';

const corsOptions: CorsOptions = {
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'If-Match',
    'Idempotency-Key',
    'X-Context-Transition-Proof',
  ],
  exposedHeaders: ['ETag', 'X-Request-Id'],
  credentials: true,
  optionsSuccessStatus: 204,
};

/**
 * Adapter that encapsulates Express and implements HttpServer.
 */
export class ExpressAdapter implements HttpServer {
  private readonly app: Application;

  constructor(
    private readonly unitOfWork?: UnitOfWork,
    private readonly options: {
      allowedOrigins?: string[];
      publicRegistration?: (
        work: () => Promise<HttpResponseData>
      ) => Promise<HttpResponseData>;
    } = {}
  ) {
    this.app = express();
    this.app.set('query parser', 'simple');
    const optionsCors = {
      ...corsOptions,
      origin: options.allowedOrigins ?? [],
    };
    this.app.use(cors(optionsCors));
    this.app.options('*', cors(optionsCors));

    this.app.use(
      express.json({ type: ['application/json', 'application/merge-patch+json'] })
    );
    this.app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
      const publicRegistration = this.isPublicRegistration(req);
      if (
        !publicRegistration &&
        !this.isSessionOperation(req) &&
        !this.isPeopleOperation(req) &&
        !/^\/api\/v1\/(subjects|curricula|lessons|schedules|evaluations|grades|attendance-occurrences|events)(?:\/|$)/i.test(
          req.path
        )
      )
        return next(error);
      const badRequest =
        error instanceof SyntaxError ||
        (typeof error === 'object' &&
          error !== null &&
          'status' in error &&
          typeof error.status === 'number' &&
          error.status >= 400 &&
          error.status < 500);
      if (publicRegistration) {
        const failure = badRequest
          ? { statusCode: 400, body: { code: 'BAD_REQUEST', message: 'Invalid request' } }
          : mapErrorToHttp(undefined);
        res.status(failure.statusCode).json(failure.body);
      } else {
        const registration = req.method === 'POST' &&
          req.path.replace(/\/$/, '').toLowerCase() === '/api/v1/people/registrations';
        this.sessionFailure(res, badRequest ? 400 : 500, registration);
      }
    });
  }

  private isPublicRegistration(req: Request): boolean {
    return (
      req.method === 'POST' &&
      req.path.replace(/\/$/, '').toLowerCase() === '/registertenant'
    );
  }

  private isSessionOperation(req: Request): boolean {
    const path = req.path.replace(/\/$/, '').toLowerCase();
    return (
      (req.method === 'POST' &&
        [
          '/api/v1/auth/context-options',
          '/api/v1/auth/sessions',
          '/api/v1/auth/sessions/refresh',
        ].includes(path)) ||
      (req.method === 'DELETE' && path === '/api/v1/auth/sessions/current') ||
      (req.method === 'PUT' && path === '/api/v1/auth/credentials/password') ||
      (req.method === 'GET' && path === '/api/v1/auth/context-options') ||
      /^\/api\/v1\/auth\/context-transitions(?:\/|$)/.test(path)
    );
  }

  private isPeopleOperation(req: Request): boolean {
    return /^\/api\/v1\/(people|memberships|profiles)(?:\/|$)/i.test(req.path);
  }

  private sessionFailure(res: Response, status: 400 | 500, registration = false): void {
    const requestId = randomUUID();
    res.set({
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      'X-Request-Id': requestId,
    });
    res.status(status).json({
      error: {
        code: registration
          ? status === 400 ? 'INVALID_REQUEST' : 'INTERNAL_SERVER_ERROR'
          : status === 400 ? 'BAD_REQUEST' : 'INTERNAL_ERROR',
        message: status === 400 ? 'Pedido inválido.' : 'Erro interno.',
        requestId,
      },
    });
  }

  get(
    path: string,
    handler: Parameters<HttpServer['post']>[1],
    middlewares: Parameters<HttpServer['post']>[2]
  ): void {
    this.app.get(path, this.handleRequest(handler, middlewares));
  }

  post(
    path: string,
    handler: Parameters<HttpServer['post']>[1],
    middlewares: Parameters<HttpServer['post']>[2]
  ): void {
    this.app.post(path, this.handleRequest(handler, middlewares));
  }

  put(
    path: string,
    handler: Parameters<HttpServer['put']>[1],
    middlewares: Parameters<HttpServer['put']>[2]
  ): void {
    this.app.put(path, this.handleRequest(handler, middlewares));
  }

  patch(
    path: string,
    handler: Parameters<HttpServer['post']>[1],
    middlewares: Parameters<HttpServer['post']>[2]
  ): void {
    this.app.patch(path, this.handleRequest(handler, middlewares));
  }

  delete(
    path: string,
    handler: Parameters<HttpServer['post']>[1],
    middlewares: Parameters<HttpServer['post']>[2]
  ): void {
    this.app.delete(path, this.handleRequest(handler, middlewares));
  }

  private handleRequest(
    handler: Parameters<HttpServer['post']>[1],
    middlewares: Parameters<HttpServer['post']>[2]
  ) {
    return (req: Request, res: Response): void => {
      const httpReq: HttpRequest = {
        params: req.params,
        query: req.query,
        body: req.body,
        headers: req.headers,
      };
      if (httpReq.body && typeof httpReq.body.email === 'string')
        httpReq.body.email = httpReq.body.email.trim().toLowerCase();
      let idx = -1;

      const runner = async (): Promise<HttpResponseData> => {
        idx++;
        if (idx < middlewares.length) {
          return middlewares[idx].handle(httpReq, runner);
        }
        return handler(httpReq);
      };

      const publicRegistration = this.isPublicRegistration(req);
      (publicRegistration
        ? this.options.publicRegistration?.(runner) ?? runner()
        : this.unitOfWork
          ? this.unitOfWork
              .write(async () => {
                const response = await runner();
                if (response.statusCode >= 400) throw new RejectedResponse(response);
                return response;
              })
              .catch((error: unknown) => {
                if (error instanceof RejectedResponse) return error.response;
                throw error;
              })
          : runner()
      )
        .then(response => {
          if (response.headers) res.set(response.headers);
          if (response.statusCode === 204) res.status(204).end();
          else res.status(response.statusCode).json(response.body);
        })
        .catch(() => {
          if (this.isSessionOperation(req) || this.isPeopleOperation(req))
            this.sessionFailure(res, 500);
          else {
            const failure = mapErrorToHttp(undefined);
            res.status(failure.statusCode).json(failure.body);
          }
        });
    };
  }

  /**
   * Available for use in tests with Supertest.
   */
  public getNativeServer(): Application {
    return this.app;
  }

  /**
   * Starts the server on the specified port.
   */
  public listen(port: number, cb?: () => void): void {
    this.app.listen(port, cb);
  }
}

/** Internal control flow: an HTTP refusal must discard the active write candidate. */
class RejectedResponse extends Error {
  constructor(readonly response: HttpResponseData) {
    super('Request refused');
  }
}
