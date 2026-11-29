import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { randomUUID } from 'crypto';
import {
  HttpRequest,
  HttpResponseData,
  HttpServer,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  AcademicEnvelope,
  AcademicSessions,
  AcademicStructureFacade,
} from '../../application/public';
import { AcademicError } from '../../application/services/academic.service';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;
export class AcademicRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly token: AcademicSessions,
    private readonly academic: AcademicStructureFacade
  ) {}
  routes(): void {
    for (const kind of ['subjects', 'curricula'] as const) {
      const path = '/api/v1/' + kind;
      this.server.get(
        path,
        this.safe(async (r, t) => ({
          statusCode: 200,
          body: await this.academic.list(t, kind, r.query),
        })),
        [],
        { transaction: 'read' }
      );
      this.server.post(
        path,
        this.safe(async (r, t) =>
          this.response(
            await this.academic.create(t, kind, r.body, r.headers['idempotency-key']),
            201
          )
        ),
        []
      );
      this.server.get(
        path + '/:id',
        this.safe(async (r, t) =>
          this.response(await this.academic.get(t, kind, r.params.id))
        ),
        [],
        { transaction: 'read' }
      );
      this.server.patch(
        path + '/:id',
        this.safe(async (r, t) => {
          if (
            r.headers['content-type']?.split(';')[0].trim() !==
            'application/merge-patch+json'
          )
            throw new AcademicError(
              ErrorKindEnum.BAD_REQUEST,
              'BAD_REQUEST',
              'Use application/merge-patch+json.'
            );
          return this.response(
            await this.academic.patch(
              t,
              kind,
              r.params.id,
              r.body,
              r.headers['if-match'],
              r.headers['idempotency-key']
            )
          );
        }),
        []
      );
      this.server.delete(
        path + '/:id',
        this.safe(async (r, t) => {
          const result = await this.academic.deactivate(
            t,
            kind,
            r.params.id,
            r.headers['if-match'],
            r.headers['idempotency-key']
          );
          return this.noContent(result?.receiptId);
        }),
        []
      );
    }
    const relationship = '/api/v1/curricula/:curriculumId/subjects/:subjectId';
    for (const method of ['put', 'delete'] as const) {
      this.server[method](
        relationship,
        this.safe(async (r, t) => {
          const result = await this.academic.associate(
            t,
            r.params.curriculumId,
            r.params.subjectId,
            r.headers['if-match'],
            method === 'delete',
            r.headers['idempotency-key']
          );
          return this.noContent(result?.receiptId);
        }),
        []
      );
    }
  }
  private response(
    { receiptId, ...body }: AcademicEnvelope & { receiptId?: string },
    statusCode = 200
  ): HttpResponseData {
    return {
      statusCode,
      body,
      headers: { ETag: '"' + body.meta.version + '"', ...this.receiptHeader(receiptId) },
    };
  }
  private noContent(receiptId?: string): HttpResponseData {
    return { statusCode: 204, body: undefined, headers: this.receiptHeader(receiptId) };
  }
  private receiptHeader(receiptId?: string): Record<string, string> {
    return receiptId
      ? { 'Operation-Receipt': '/api/v1/operation-receipts/' + receiptId }
      : {};
  }
  private safe(handler: (r: Request, t: TokenData) => Promise<HttpResponseData>) {
    return async (r: Request): Promise<HttpResponseData> => {
      const requestId = randomUUID();
      const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
      try {
        const auth = r.headers.authorization;
        const t = auth?.startsWith('Bearer ')
          ? await this.token.validateToken(auth.slice(7))
          : null;
        if (!t)
          throw new AcademicError(
            ErrorKindEnum.UNAUTHORIZED,
            'UNAUTHORIZED',
            'Sessão inválida.'
          );
        const result = await handler(r, t);
        return { ...result, headers: { ...headers, ...result.headers } };
      } catch (e) {
        const mapped = mapErrorToHttp(e);
        return {
          statusCode: mapped.statusCode,
          body: { error: { ...mapped.body, requestId } },
          headers,
        };
      }
    };
  }
}
