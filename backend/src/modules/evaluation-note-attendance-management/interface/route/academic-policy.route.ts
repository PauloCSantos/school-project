import { randomUUID } from 'crypto';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import type {
  HttpRequest,
  HttpResponseData,
  HttpServer,
} from '@/modules/@shared/infraestructure/http/http.interface';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicPolicy } from '../../application/public';
import {
  academicPolicyPath,
  AcademicPolicyService,
} from '../../application/services/academic-policy.service';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | string[] | undefined>
>;

function policyResponse(data: AcademicPolicy, receiptId?: string): HttpResponseData {
  const headers: Record<string, string> = { ETag: `"${data.version}"` };
  if (receiptId) headers['Operation-Receipt'] = '/api/v1/operation-receipts/' + receiptId;
  return {
    statusCode: receiptId ? 201 : 200,
    headers,
    body: { data, meta: { version: data.version } },
  };
}

export class AcademicPolicyRoute {
  constructor(
    private readonly http: HttpServer,
    private readonly service: AcademicPolicyService,
    private readonly validateAccess: (bearer: string) => Promise<TokenData | null>
  ) {}

  routes(): void {
    const read = { transaction: 'read' } as const;
    this.http.get(
      academicPolicyPath,
      this.contextual(async (request, context) => ({
        statusCode: 200,
        body: await this.service.list(context, request.query),
      })),
      [],
      read
    );
    this.http.get(
      academicPolicyPath + '/current',
      this.contextual(async (_request, context) =>
        policyResponse(await this.service.current(context))
      ),
      [],
      read
    );
    this.http.get(
      academicPolicyPath + '/:policyId',
      this.contextual(async (request, context) =>
        policyResponse(await this.service.get(context, request.params.policyId))
      ),
      [],
      read
    );
    this.http.post(
      academicPolicyPath,
      this.contextual(async (request, context) => {
        const { policy, receiptId } = await this.service.create(
          context,
          request.body,
          request.headers['idempotency-key']
        );
        return policyResponse(policy, receiptId);
      }),
      []
    );
  }

  private contextual(
    handler: (request: Request, context: TokenData) => Promise<HttpResponseData>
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
        if (!context)
          throw new AppError(
            ErrorKindEnum.UNAUTHORIZED,
            'UNAUTHORIZED',
            'Sessão inválida.'
          );
        const response = await handler(request, context);
        return { ...response, headers: { ...headers, ...response.headers } };
      } catch (error) {
        const mapped = mapErrorToHttp(error);
        return {
          statusCode: mapped.statusCode,
          headers,
          body: { error: { ...mapped.body, requestId } },
        };
      }
    };
  }
}
