import { MemoryDatabase } from '../memory/memory-database';
import express, { Application, Request, Response } from 'express';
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
          res.status(500).json({ message: 'Internal server error' });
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
