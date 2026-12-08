import { TokenData } from '../../type/sharedTypes';

export interface HttpRequest<P = any, Q = any, B = any, H = any> {
  params: P;
  query: Q;
  body: B;
  headers: H;
  tokenData?: TokenData;
  readonly clientAddress?: string;
  readonly jsonNumberLexemes?: ReadonlyMap<string, string>;
}

export interface HttpResponseData {
  headers?: Record<string, string | string[]>;
  statusCode: number;
  body: any;
}

export interface HttpMiddleware<P = any, Q = any, B = any, H = any> {
  handle(
    request: HttpRequest<P, Q, B, H>,
    next: () => Promise<HttpResponseData>
  ): Promise<HttpResponseData>;
}

export interface HttpController<P = any, Q = any, B = any, H = any> {
  handle(request: HttpRequest<P, Q, B, H>): Promise<HttpResponseData>;
}

/**
 * HTTP server abstraction for registering routes and middlewares.
 */
export interface HttpServer {
  put: HttpServer['patch'];
  get(
    path: string,
    handler: (req: HttpRequest<any, any, any, any>) => Promise<HttpResponseData>,
    middlewares: HttpMiddleware<any, any, any, any>[],
    options?: { transaction: 'read' }
  ): void;
  post(
    path: string,
    handler: (req: HttpRequest<any, any, any, any>) => Promise<HttpResponseData>,
    middlewares: HttpMiddleware<any, any, any, any>[],
    options?: { transaction: 'read' | 'explicit' }
  ): void;
  patch(
    path: string,
    handler: (req: HttpRequest<any, any, any, any>) => Promise<HttpResponseData>,
    middlewares: HttpMiddleware<any, any, any, any>[]
  ): void;
  delete(
    path: string,
    handler: (req: HttpRequest<any, any, any, any>) => Promise<HttpResponseData>,
    middlewares: HttpMiddleware<any, any, any, any>[]
  ): void;
}
