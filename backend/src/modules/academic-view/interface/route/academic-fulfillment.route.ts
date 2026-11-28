import {
  academicConclusionsPath,
  type AcademicConclusionCoordinator,
} from '@/application/coordination/academic-conclusion.coordinator';
import type { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { academicRecordsTransport } from '@/modules/@shared/infraestructure/http/academic-records-transport';

export class AcademicFulfillmentRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly token: TokenService,
    private readonly service: AcademicConclusionCoordinator,
    private readonly database: MemoryDatabase
  ) {}

  routes(): void {
    const { safe, response } = academicRecordsTransport(this.token, this.database);
    const conclusions = academicConclusionsPath(':journeyId');
    this.server.get(
      '/api/v1/academic/journeys/:journeyId/fulfillment',
      safe(async (request, context) => {
        const body = await this.service.read(context, request.params.journeyId);
        const validator = body.meta.version ?? body.meta.projectionTag;
        return { statusCode: 200, headers: { ETag: '"' + validator + '"' }, body };
      }, true),
      [],
      { transaction: 'read' }
    );
    this.server.get(
      conclusions,
      safe(
        async (request, context) => ({
          statusCode: 200,
          body: await this.service.list(context, request.params.journeyId, request.query),
        }),
        true
      ),
      [],
      { transaction: 'read' }
    );
    this.server.post(
      conclusions,
      safe(async (request, context) =>
        response(
          await this.service.confirm(
            context,
            request.params.journeyId,
            request.body,
            request.headers['idempotency-key'],
            request.headers['if-match']
          ),
          201
        )
      ),
      []
    );
  }
}
