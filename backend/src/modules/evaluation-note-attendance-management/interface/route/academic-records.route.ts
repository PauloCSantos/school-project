import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { randomUUID } from 'crypto';
import {
  HttpServer,
  HttpRequest,
  HttpResponseData,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { FunctionCalledEnum as Action, ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { AcademicRecordsService } from '../../application/services/academic-records.service';
import type { AcademicGradeCoordinator } from '@/application/coordination/academic-grade.coordinator';
import type { AcademicEvaluationCoordinator } from '@/application/coordination/academic-evaluation.coordinator';
import type { AcademicOccurrencesService } from '../../application/services/academic-occurrences.service';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;
export function academicRecordsTransport(token: TokenService, database: MemoryDatabase) {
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
            ? await token.validateToken(auth.slice(7))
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
        return await (readOnly ? database.read(work) : database.write(work));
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
  const response = <T extends { meta?: { version: number }; receiptId?: string }>(
    { receiptId, ...body }: T,
    statusCode = 200
  ): HttpResponseData => ({
    statusCode,
    body: statusCode === 204 ? undefined : body,
    headers: {
      ...(body.meta ? { ETag: '"' + body.meta.version + '"' } : {}),
      ...(receiptId ? { 'Operation-Receipt': '/api/v1/operation-receipts/' + receiptId } : {}),
    },
  });
  return { safe, response };
}

export class AcademicRecordsRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly token: TokenService,
    private readonly service: AcademicRecordsService,
    private readonly database: MemoryDatabase,
    private readonly grades: Pick<AcademicGradeCoordinator, 'create' | 'correct' | 'deactivate'>,
    private readonly evaluations: Pick<AcademicEvaluationCoordinator, 'create' | 'patch' | 'deactivate'>,
    private readonly occurrences: Pick<AcademicOccurrencesService, 'createMark' | 'updateMark'>
  ) {}
  routes(): void {
    const { safe, response } = academicRecordsTransport(this.token, this.database);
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
        safe(async (r, t) => {
          const body = r.body as Record<string, unknown> | null;
          const key = r.headers['idempotency-key'];
          if (k === 'note' && body && Object.hasOwn(body, 'attemptId'))
            return response(await this.grades.create(t, body, key, r.jsonNumberLexemes?.get('/score')), 201);

          if (k === 'evaluation')
            return response(await this.evaluations.create(
              t, r.body, key, r.jsonNumberLexemes?.get('/maxScore')
            ), 201);
          if (k === 'attendance' && body && Object.hasOwn(body, 'realizedOccurrenceId'))
            return response(await this.occurrences.createMark(t, r.body, key), 201);
          return response(await this.service.create(k, t, r.body, key), 201);
        }),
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
          const body = r.body as Record<string, unknown> | null;
          const match = r.headers['if-match'];
          if (k === 'note' && body && Object.hasOwn(body, 'attemptId'))
            return response(await this.grades.correct(
              t, r.params.id, body, r.headers['idempotency-key'], match, r.jsonNumberLexemes?.get('/score')
            ));

          if (k === 'evaluation')
            return response(await this.evaluations.patch(
              t, r.params.id, r.body, r.headers['idempotency-key'], match, r.jsonNumberLexemes?.get('/maxScore')
            ));
          if (
            k === 'attendance' &&
            (await this.service.get(k, t, r.params.id)).data.realizedOccurrenceId
          ) {
            const path = root + '/' + r.params.id;
            return response(await this.occurrences.updateMark(
              t, r.params.id, undefined, match, r.headers['idempotency-key'],
              { method: 'PATCH', action: Action.UPDATE, path, body: r.body }
            ));
          }
          return response(await this.service.patch(k, t, r.params.id, r.body, match));
        }),
        []
      );
      if (k !== 'attendance')
        this.server.delete(
          root + '/:id',
          safe(async (r, t) => {
            const match = r.headers['if-match'];
            if (k === 'evaluation') {
              const receiptId = await this.evaluations.deactivate(
                t, r.params.id, r.headers['idempotency-key'], match
              );
              return response({ receiptId }, 204);
            }
            const note = await this.service.get('note', t, r.params.id);
            if (note.data.attemptId) {
              const receiptId = await this.grades.deactivate(t, r.params.id, r.headers['idempotency-key'], match);
              return response({ receiptId }, 204);
            }
            await this.service.deactivate(k, t, r.params.id, match);
            return { statusCode: 204, body: undefined };
          }),
          []
        );
      else
        for (const method of ['put', 'delete'] as const)
          this.server[method](
            root + '/:id/entries/:studentId',
            safe(async (r, t) => {
              if ((await this.service.get('attendance', t, r.params.id)).data.realizedOccurrenceId) {
                const path = root + '/' + r.params.id + '/entries/' + r.params.studentId;
                const present = method === 'put';
                return response(await this.occurrences.updateMark(
                  t, r.params.id, r.params.studentId, r.headers['if-match'], r.headers['idempotency-key'],
                  { method: present ? 'PUT' : 'DELETE', action: present ? Action.ADD : Action.REMOVE,
                    path, body: { present } }
                ), 204);
              }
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
