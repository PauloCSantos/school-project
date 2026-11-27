import { randomUUID } from 'crypto';
import {
  AcademicOperationReceipt,
  AcademicOperationReceipts,
  isAcademicCommandKey,
  isAcademicCommandMethod,
  isAcademicCommandPath,
} from '../../application/operation-receipts';
import { ErrorKindEnum } from '../../enums/enums';
import { AppError } from '../../errors/errors';
import { TokenData } from '../../type/sharedTypes';
import { HttpRequest, HttpResponseData, HttpServer } from './http.interface';
import { mapErrorToHttp } from './error.mapper';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | string[] | undefined>
>;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const route = '/api/v1/operation-receipts';

function badRequest(): never {
  throw new AppError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
}

export class AcademicOperationReceiptsRoute {
  constructor(
    private readonly http: HttpServer,
    private readonly receipts: AcademicOperationReceipts,
    private readonly validateAccess: (bearer: string) => Promise<TokenData | null>
  ) {}

  routes(): void {
    this.http.get(
      `${route}/:receiptId`,
      this.query((request, context) => {
        const { receiptId } = request.params;
        if (receiptId.length !== 36 || !uuidPattern.test(receiptId)) return badRequest();
        return this.receipts.get(context, receiptId.toLowerCase());
      }),
      [],
      { transaction: 'read' }
    );

    this.http.get(
      route,
      this.query((request, context) => {
        const key = request.headers['idempotency-key'];
        const { method, path } = request.query;
        if (
          !isAcademicCommandKey(key) ||
          !isAcademicCommandMethod(method) ||
          !isAcademicCommandPath(path)
        )
          return badRequest();
        return this.receipts.find(context, { key, method, path });
      }),
      [],
      { transaction: 'read' }
    );
  }

  private query(
    handler: (request: Request, context: TokenData) => Promise<AcademicOperationReceipt>
  ): (request: Request) => Promise<HttpResponseData> {
    return async request => {
      const requestId = randomUUID();
      const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
      try {
        const { authorization } = request.headers;
        const context =
          typeof authorization === 'string' && authorization.startsWith('Bearer ')
            ? await this.validateAccess(authorization.slice(7))
            : null;
        if (!context) {
          throw new AppError(
            ErrorKindEnum.UNAUTHORIZED,
            'UNAUTHORIZED',
            'Sessão inválida.'
          );
        }
        const { aggregateVersion: _aggregateVersion, ...data } = await handler(request, context);
        return {
          statusCode: 200,
          headers: { ...headers, ETag: '"1"' },
          body: { data, meta: { version: 1 } },
        };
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
