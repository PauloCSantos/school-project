import type { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import {
  academicRecoveryPath,
  type AcademicRecoveryService,
} from '../../application/services/academic-recovery.service';
import { academicRecordsTransport } from './academic-records.route';

export class AcademicRecoveryRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly token: TokenService,
    private readonly service: AcademicRecoveryService,
    private readonly database: MemoryDatabase
  ) {}

  routes(): void {
    const { safe, response } = academicRecordsTransport(this.token, this.database);
    this.server.post(
      academicRecoveryPath,
      safe(async (request, context) =>
        response(
          await this.service.record(
            context,
            request.body,
            request.headers['idempotency-key']
          ),
          201
        )
      ),
      []
    );
    this.server.get(
      '/api/v1/academic/attempts/:attemptId/recoveries',
      safe(
        async (request, context) => ({
          statusCode: 200,
          body: await this.service.list(context, request.params.attemptId, request.query),
        }),
        true
      ),
      [],
      { transaction: 'read' }
    );
  }
}
