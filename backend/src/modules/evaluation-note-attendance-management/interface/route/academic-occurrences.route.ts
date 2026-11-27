import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import type TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import {
  AcademicOccurrencesService,
  occurrencePath,
} from '../../application/services/academic-occurrences.service';
import { academicRecordsTransport } from './academic-records.route';

export class AcademicOccurrencesRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly token: TokenService,
    private readonly service: AcademicOccurrencesService,
    private readonly database: MemoryDatabase
  ) {}

  routes(): void {
    const { safe, response } = academicRecordsTransport(this.token, this.database);
    const occurrence = occurrencePath + '/:occurrenceId';
    this.server.get(
      occurrencePath,
      safe(
        async (r, t) => ({
          statusCode: 200,
          body: await this.service.list(t, r.query),
        }),
        true
      ),
      [],
      { transaction: 'read' }
    );
    this.server.get(
      occurrence,
      safe(async (r, t) => {
        const data = await this.service.get(t, r.params.occurrenceId);
        return response({ data, meta: { version: data.version } });
      }, true),
      [],
      { transaction: 'read' }
    );
    this.server.get(
      occurrence + '/roster',
      safe(
        async (r, t) => ({
          statusCode: 200,
          body: await this.service.roster(t, r.params.occurrenceId, r.query),
        }),
        true
      ),
      [],
      { transaction: 'read' }
    );
    this.server.post(
      occurrencePath,
      safe(async (r, t) =>
        response(await this.service.declare(t, r.body, r.headers['idempotency-key']), 201)
      ),
      []
    );
    this.server.put(
      occurrence + '/state',
      safe(async (r, t) =>
        response(
          await this.service.setState(
            t,
            r.params.occurrenceId,
            r.body,
            r.headers['if-match'],
            r.headers['idempotency-key']
          )
        )
      ),
      []
    );
  }
}
