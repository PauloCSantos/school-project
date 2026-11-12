import { randomUUID } from 'crypto';
import {
  HttpServer,
  HttpRequest,
  HttpResponseData,
} from '@/modules/@shared/infraestructure/http/http.interface';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { AppError } from '@/modules/@shared/errors/errors';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { AcademicViewService } from '../application/academic-view.service';

export class AcademicViewRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly token: TokenService,
    private readonly service: AcademicViewService,
    private readonly unitOfWork: UnitOfWork
  ) {}
  routes(): void {
    this.server.get(
      '/api/v1/academic-view',
      async (
        request: HttpRequest<
          Record<string, string>,
          Record<string, unknown>,
          unknown,
          Record<string, string | undefined>
        >
      ): Promise<HttpResponseData> => {
        const requestId = randomUUID();
        const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
        try {
          return await this.unitOfWork.read(async () => {
            const auth = request.headers.authorization;
            const token = auth?.startsWith('Bearer ')
              ? await this.token.validateToken(auth.slice(7))
              : null;
            if (!token)
              throw new AppError(
                ErrorKindEnum.UNAUTHORIZED,
                'UNAUTHORIZED',
                'Sessão inválida.'
              );
            return {
              statusCode: 200,
              body: await this.service.list(token, request.query),
              headers,
            };
          });
        } catch (error) {
          const mapped = mapErrorToHttp(error);
          return {
            statusCode: mapped.statusCode,
            headers,
            body: {
              error: {
                ...(mapped.body as { code: string; message: string }),
                requestId,
              },
            },
          };
        }
      },
      []
    );
  }
}
