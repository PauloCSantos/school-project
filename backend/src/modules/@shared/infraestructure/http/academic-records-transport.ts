import { randomUUID } from 'crypto';
import { ErrorKindEnum } from '../../enums/enums';
import { AppError } from '../../errors/errors';
import type { TokenData } from '../../type/sharedTypes';
import type { MemoryDatabase } from '../memory/memory-database';
import { mapErrorToHttp } from './error.mapper';
import type { HttpRequest, HttpResponseData } from './http.interface';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;

export function academicRecordsTransport(
  token: { validateToken(token: string): Promise<TokenData | null> },
  database: MemoryDatabase
) {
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
      ...(receiptId
        ? { 'Operation-Receipt': '/api/v1/operation-receipts/' + receiptId }
        : {}),
    },
  });
  return { safe, response };
}
