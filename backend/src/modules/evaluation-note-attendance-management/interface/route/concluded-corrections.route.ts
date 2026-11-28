import type { ConcludedRecordCorrectionCoordinator } from '@/application/coordination/concluded-record-correction.coordinator';
import { academicRecordsTransport } from '@/modules/@shared/infraestructure/http/academic-records-transport';
import type { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';

export class ConcludedCorrectionsRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly token: TokenService,
    private readonly corrections: ConcludedRecordCorrectionCoordinator,
    private readonly database: MemoryDatabase
  ) {}

  routes(): void {
    const { safe, response } = academicRecordsTransport(this.token, this.database);
    const path = '/api/v1/academic/offerings/:offeringId';
    this.server.get(
      path + '/corrections',
      safe(
        async (request, context) => ({
          statusCode: 200,
          body: await this.corrections.list(
            context,
            request.params.offeringId,
            request.query
          ),
        }),
        true
      ),
      [],
      { transaction: 'read' }
    );
    for (const [suffix, mode] of [
      ['/corrections', 'correction'],
      ['/reversals', 'reversal'],
    ] as const) {
      this.server.post(
        path + suffix,
        safe(async (request, context) =>
          response(
            await this.corrections.write(
              context,
              request.params.offeringId,
              mode,
              request.body,
              request.headers['if-match'],
              request.headers['idempotency-key']
            ),
            201
          )
        ),
        []
      );
    }
  }
}
