import { randomUUID } from 'node:crypto';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import type {
  HttpRequest,
  HttpResponseData,
  HttpServer,
} from '@/modules/@shared/infraestructure/http/http.interface';
import type { AssistedFirstAccessOperations } from '../../application/public';

type Request = HttpRequest<
  { attemptId: string },
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;

export class AssistedFirstAccessRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly firstAccess: AssistedFirstAccessOperations
  ) {}

  routes(): void {
    const path = '/api/v1/auth/assisted-first-access/attempts';
    this.server.post(
      path,
      this.respond(async request => ({
        statusCode: 201,
        body: await this.firstAccess.start(request.clientAddress ?? 'unknown'),
      })),
      []
    );
    this.server.post(
      path + '/:attemptId/review',
      this.respond(async request => ({
        statusCode: 200,
        body: await this.firstAccess.review(
          request.clientAddress ?? 'unknown',
          request.params.attemptId,
          this.proof(request),
          request.body
        ),
      })),
      []
    );
    this.server.post(
      path + '/:attemptId/confirmation',
      this.respond(async request => {
        const key = request.headers['idempotency-key'];
        const mode = request.headers['idempotency-mode'];
        if (
          typeof key !== 'string' ||
          key.length < 16 ||
          key.length > 128 ||
          (mode !== undefined && mode !== 'replay-only')
        )
          throw new AppError(
            ErrorKindEnum.BAD_REQUEST,
            'BAD_REQUEST',
            'Cabeçalhos de confirmação inválidos.'
          );
        return {
          statusCode: 200,
          body: await this.firstAccess.confirm(
            request.clientAddress ?? 'unknown',
            request.params.attemptId,
            this.proof(request),
            request.body,
            key,
            mode === 'replay-only'
          ),
        };
      }),
      [],
      { transaction: 'explicit' }
    );
  }

  private proof(request: Request): string {
    const proof = request.headers['x-assisted-first-access-proof'];
    if (typeof proof !== 'string' || !proof.length || proof.length > 256)
      throw new AppError(
        ErrorKindEnum.NOT_FOUND,
        'NOT_FOUND',
        'Primeiro acesso indisponível.'
      );
    return proof;
  }

  private respond(handler: (request: Request) => Promise<HttpResponseData>) {
    return async (request: Request): Promise<HttpResponseData> => {
      const requestId = randomUUID();
      const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
      try {
        const response = await handler(request);
        return { ...response, headers };
      } catch (error) {
        const response = mapErrorToHttp(error);
        return {
          statusCode:
            error instanceof AppError && error.code === 'RATE_LIMITED'
              ? 429
              : response.statusCode,
          body: { error: { ...response.body, requestId } },
          headers,
        };
      }
    };
  }
}
