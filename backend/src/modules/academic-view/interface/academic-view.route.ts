import { randomUUID } from 'crypto';
import {
  HttpServer,
  HttpRequest,
  HttpResponseData,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import {
  AcademicViewError,
  AcademicViewService,
} from '../application/academic-view.service';

export class AcademicViewRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly token: TokenService,
    private readonly service: AcademicViewService,
    private readonly database: MemoryDatabase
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
          return await this.database.read(async () => {
            const auth = request.headers.authorization;
            const token = auth?.startsWith('Bearer ')
              ? await this.token.validateToken(auth.slice(7))
              : null;
            if (!token)
              throw new AcademicViewError(401, 'UNAUTHORIZED', 'Sessão inválida.');
            return {
              statusCode: 200,
              body: await this.service.list(token, request.query),
              headers,
            };
          });
        } catch (error) {
          const known = error instanceof AcademicViewError;
          return {
            statusCode: known ? error.status : 500,
            headers,
            body: {
              error: {
                code: known ? error.code : 'INTERNAL_ERROR',
                message: known ? error.message : 'Erro interno.',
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
