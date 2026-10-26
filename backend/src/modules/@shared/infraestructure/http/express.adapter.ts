import { MemoryDatabase } from '../memory/memory-database';
import express, { Application, Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';
import cors, { CorsOptions } from 'cors';
import { sessionOrigins } from '@/modules/authentication-authorization-management/interface/route/session.route';
import {
  HttpServer,
  HttpRequest,
  HttpResponseData,
  HttpMiddleware,
} from './http.interface';

const corsOptions: CorsOptions = {
  origin: sessionOrigins(),
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'If-Match', 'Idempotency-Key'],
  exposedHeaders: ['ETag', 'X-Request-Id'],
  credentials: true,
  optionsSuccessStatus: 204,
};

/**
 * Adapter that encapsulates Express and implements HttpServer.
 */
export class ExpressAdapter implements HttpServer {
  private readonly app: Application;

  constructor(private readonly database?: MemoryDatabase) {
    this.app = express();
    this.app.set('query parser', 'simple');
    this.app.use(cors(corsOptions));
    this.app.options('*', cors(corsOptions));

    this.app.use(
      express.json({ type: ['application/json', 'application/merge-patch+json'] })
    );
    this.app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
      if (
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
      this.sessionFailure(res, badRequest ? 400 : 500);
    });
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
      (req.method === 'DELETE' && path === '/api/v1/auth/sessions/current')
    );
  }

  private isPeopleOperation(req: Request): boolean {
    return /^\/api\/v1\/(people|memberships|profiles)(?:\/|$)/i.test(req.path);
  }

  private sessionFailure(res: Response, status: 400 | 500): void {
    const requestId = randomUUID();
    res.set({
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      'X-Request-Id': requestId,
    });
    res.status(status).json({
      error: {
        code: status === 400 ? 'BAD_REQUEST' : 'INTERNAL_ERROR',
        message: status === 400 ? 'Pedido inválido.' : 'Erro interno.',
        requestId,
      },
    });
  }

  get(
    path: string,
    handler: (req: HttpRequest<any, any, any, any>) => Promise<HttpResponseData>,
    middlewares: HttpMiddleware<any, any, any, any>[]
  ): void {
    this.app.get(path, this.handleRequest(handler, middlewares));
  }

  post(
    path: string,
    handler: (req: HttpRequest<any, any, any, any>) => Promise<HttpResponseData>,
    middlewares: HttpMiddleware<any, any, any, any>[]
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
    handler: (req: HttpRequest<any, any, any, any>) => Promise<HttpResponseData>,
    middlewares: HttpMiddleware<any, any, any, any>[]
  ): void {
    this.app.patch(path, this.handleRequest(handler, middlewares));
  }

  delete(
    path: string,
    handler: (req: HttpRequest<any, any, any, any>) => Promise<HttpResponseData>,
    middlewares: HttpMiddleware<any, any, any, any>[]
  ): void {
    this.app.delete(path, this.handleRequest(handler, middlewares));
  }

  private handleRequest(
    handler: (req: HttpRequest<any, any, any, any>) => Promise<HttpResponseData>,
    middlewares: HttpMiddleware<any, any, any, any>[]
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

      (this.database
        ? this.database.write(runner, response => response.statusCode < 400)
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
          else res.status(500).json({ message: 'Internal server error' });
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
