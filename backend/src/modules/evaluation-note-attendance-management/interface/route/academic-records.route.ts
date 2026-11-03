import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { randomUUID } from 'crypto';
import {
  HttpServer,
  HttpRequest,
  HttpResponseData,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { AcademicRecordsService } from '../../application/services/academic-records.service';
type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;
export class AcademicRecordsRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly token: TokenService,
    private readonly service: AcademicRecordsService,
    private readonly database: MemoryDatabase
  ) {}
  routes(): void {
    const safe =
      (
        handler: (r: Request, t: TokenData) => Promise<HttpResponseData>,
        readOnly = false
      ) =>
      async (r: Request): Promise<HttpResponseData> => {
        const requestId = randomUUID(),
          headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
        try {
          const work = async () => {
            const auth = r.headers.authorization;
            const t = auth?.startsWith('Bearer ')
              ? await this.token.validateToken(auth.slice(7))
              : null;
            if (!t)
              throw new AppError(
                ErrorKindEnum.UNAUTHORIZED,
                'UNAUTHORIZED',
                'Sessão inválida.'
              );
            const response = await handler(r, t);
            return { ...response, headers: { ...headers, ...response.headers } };
          };
          return await (readOnly ? this.database.read(work) : this.database.write(work));
        } catch (e) {
          const mapped =
            e instanceof AppError
              ? mapErrorToHttp(e)
              : {
                  statusCode: 500,
                  body: { code: 'INTERNAL_ERROR', message: 'Erro interno.' },
                };
          return {
            statusCode: mapped.statusCode,
            body: { error: { ...mapped.body, requestId } },
            headers,
          };
        }
      };
    const response = (
      body: { meta?: { version: number } },
      statusCode = 200
    ): HttpResponseData => ({
      statusCode,
      body,
      ...(body.meta ? { headers: { ETag: '"' + body.meta.version + '"' } } : {}),
    });
    for (const [name, k] of [
      ['evaluations', 'evaluation'],
      ['grades', 'note'],
      ['attendance-occurrences', 'attendance'],
    ] as const) {
      const root = '/api/v1/' + name;
      this.server.get(
        root,
        safe(
          async (r, t) => ({
            statusCode: 200,
            body: await this.service.list(k, t, r.query),
          }),
          true
        ),
        []
      );
      this.server.post(
        root,
        safe(async (r, t) =>
          response(
            await this.service.create(k, t, r.body, r.headers['idempotency-key']),
            201
          )
        ),
        []
      );
      this.server.get(
        root + '/:id',
        safe(async (r, t) => response(await this.service.get(k, t, r.params.id)), true),
        []
      );
      this.server.patch(
        root + '/:id',
        safe(async (r, t) => {
          if (
            r.headers['content-type']?.split(';')[0].trim() !==
            'application/merge-patch+json'
          )
            throw new AppError(
              ErrorKindEnum.BAD_REQUEST,
              'BAD_REQUEST',
              'Use application/merge-patch+json.'
            );
          return response(
            await this.service.patch(k, t, r.params.id, r.body, r.headers['if-match'])
          );
        }),
        []
      );
      if (k !== 'attendance')
        this.server.delete(
          root + '/:id',
          safe(async (r, t) => {
            await this.service.deactivate(k, t, r.params.id, r.headers['if-match']);
            return { statusCode: 204, body: undefined };
          }),
          []
        );
      else
        for (const method of ['put', 'delete'] as const)
          this.server[method](
            root + '/:id/entries/:studentId',
            safe(async (r, t) => {
              await this.service.entry(
                t,
                r.params.id,
                r.params.studentId,
                r.headers['if-match'],
                method === 'delete'
              );
              return { statusCode: 204, body: undefined };
            }),
            []
          );
    }
  }
}
