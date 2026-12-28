import { UnitOfWork } from '../../application/unit-of-work';
import { mapErrorToHttp } from './error.mapper';
import express, { Application, Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';
import { IncomingMessage } from 'http';
import cors, { CorsOptions } from 'cors';
// Match the decoder used by the locked Express body parser, including the BOM.
import { decode } from 'iconv-lite';
import { HttpServer, HttpRequest, HttpResponseData } from './http.interface';
import { jsonNumberLexemes } from './json-number-lexemes';

const exposedHeaders = ['ETag', 'X-Request-Id'];
const corsOptions: CorsOptions = {
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'If-Match',
    'Idempotency-Key',
    'Idempotency-Mode',
    'X-Context-Transition-Proof',
    'X-Context-Refresh-Slot',
    'X-Assisted-First-Access-Proof',
  ],
  exposedHeaders,
  credentials: true,
  optionsSuccessStatus: 204,
};

/**
 * Adapter that encapsulates Express and implements HttpServer.
 */
export class ExpressAdapter implements HttpServer {
  private readonly app: Application;
  private readonly parserInput = new WeakMap<
    IncomingMessage,
    { buffer: Buffer; encoding: string }
  >();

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
    this.app.options('/{*path}', cors(optionsCors));
    this.app.use((req, res, next) => {
      if (!this.isReceiptOperation(req) && !this.isAcademicStructureOperation(req))
        return next();
      try {
        decodeURI(req.path);
      } catch {
        this.sessionFailure(res, 400);
        return;
      }
      next();
    });

    this.app.use(
      express.json({
        type: ['application/json', 'application/merge-patch+json'],
        verify: (req, _res, buffer, encoding) => {
          if (buffer.length > 0) this.parserInput.set(req, { buffer, encoding });
        },
      })
    );
    this.app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
      this.parserInput.delete(req);
      const publicRegistration = this.isPublicRegistration(req);
      if (
        !publicRegistration &&
        !this.isSessionOperation(req) &&
        !this.isPeopleOperation(req) &&
        !this.isReceiptOperation(req) &&
        !this.isAcademicStructureOperation(req) &&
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
      /^\/api\/v1\/auth\/(?:context-transitions|assisted-first-access)(?:\/|$)/.test(path)
    );
  }

  private isPeopleOperation(req: Request): boolean {
    return /^\/api\/v1\/(people|memberships|profiles)(?:\/|$)/i.test(req.path);
  }

  private isReceiptOperation(req: Request): boolean {
    return /^\/api\/v1\/operation-receipts(?:\/|$)/i.test(req.path);
  }

  private isAcademicStructureOperation(req: Request): boolean {
    return /^\/api\/v1\/(?:academic\/(?:policies|shifts|offerings|curriculum-options|meeting-options)(?:\/|$)|academic\/(?:recoveries|attempts\/[^/]+\/recoveries|recognitions\/[^/]+\/revisions|journeys\/[^/]+\/(?:results|fulfillment|conclusions|obligations))\/?$|curricula\/[^/]+\/academic-structure\/?$|lessons\/[^/]+\/academic-schedule\/?$)/i.test(
      req.path
    );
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
    middlewares: Parameters<HttpServer['post']>[2],
    options?: Parameters<HttpServer['get']>[3]
  ): void {
    this.app.get(path, this.handleRequest(handler, middlewares, options?.transaction));
  }

  post(
    path: string,
    handler: Parameters<HttpServer['post']>[1],
    middlewares: Parameters<HttpServer['post']>[2],
    options?: Parameters<HttpServer['post']>[3]
  ): void {
    this.app.post(path, this.handleRequest(handler, middlewares, options?.transaction));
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
    middlewares: Parameters<HttpServer['post']>[2],
    transaction?: 'read' | 'explicit'
  ) {
    return (req: Request, res: Response): void => {
      let parserInput = this.parserInput.get(req);
      this.parserInput.delete(req);
      let lexemes: ReadonlyMap<string, string> | undefined;
      const httpReq: HttpRequest = {
        params: req.params,
        query: req.query,
        // Preserve the Express 4 empty body for requests without parsed JSON.
        body: req.body === undefined ? {} : req.body,
        headers: req.headers,
        clientAddress: req.ip,
        get jsonNumberLexemes() {
          if (parserInput) {
            const { buffer, encoding } = parserInput;
            parserInput = undefined;
            lexemes = jsonNumberLexemes(decode(buffer, encoding));
          }
          return lexemes;
        },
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

      this.runInTransaction(runner, this.isPublicRegistration(req), transaction)
        .then(response => {
          if (response.headers) res.set(response.headers);
          if (
            res.hasHeader('Access-Control-Allow-Origin') &&
            (this.isReceiptOperation(req) || res.hasHeader('Operation-Receipt'))
          ) {
            res.set(
              'Access-Control-Expose-Headers',
              [...exposedHeaders, 'Operation-Receipt'].join(',')
            );
          }
          if (response.statusCode === 204) res.status(204).end();
          else if (transaction === 'read' && this.isAcademicStructureOperation(req)) {
            // These ETags identify a resource version within the authorized school.
            res
              .status(response.statusCode)
              .set('Content-Type', 'application/json; charset=utf-8')
              .end(JSON.stringify(response.body));
          } else res.status(response.statusCode).json(response.body);
        })
        .catch(() => {
          if (
            this.isSessionOperation(req) ||
            this.isPeopleOperation(req) ||
            this.isReceiptOperation(req) ||
            this.isAcademicStructureOperation(req)
          )
            this.sessionFailure(res, 500);
          else {
            const failure = mapErrorToHttp(undefined);
            res.status(failure.statusCode).json(failure.body);
          }
        })
        .finally(() => {
          parserInput = undefined;
          lexemes = undefined;
        });
    };
  }

  private runInTransaction(
    runner: () => Promise<HttpResponseData>,
    publicRegistration: boolean,
    transaction?: 'read' | 'explicit'
  ): Promise<HttpResponseData> {
    if (publicRegistration) return this.options.publicRegistration?.(runner) ?? runner();
    if (!this.unitOfWork || transaction === 'explicit') return runner();
    if (transaction === 'read') return this.unitOfWork.read(runner);
    return this.unitOfWork
      .write(async () => {
        const response = await runner();
        if (response.statusCode >= 400) throw new RejectedResponse(response);
        return response;
      })
      .catch((error: unknown) => {
        if (error instanceof RejectedResponse) return error.response;
        throw error;
      });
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
