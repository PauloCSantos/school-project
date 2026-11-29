import type { HttpServer } from '@/modules/@shared/infraestructure/http/http.interface';
import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import type { AcademicEntryScoreService } from '../../application/services/academic-entry-score.service';
import {
  academicRecognitionPath,
  type AcademicRecognitionService,
} from '../../application/services/academic-recognition.service';
import { academicRecordsTransport } from './academic-records.route';

export class AcademicRecognitionRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly token: TokenService,
    private readonly recognition: AcademicRecognitionService,
    private readonly entryScore: AcademicEntryScoreService,
    private readonly database: MemoryDatabase
  ) {}

  routes(): void {
    const { safe, response } = academicRecordsTransport(this.token, this.database);
    const recognitionPath = academicRecognitionPath + '/:recognitionId';
    const revisionsPath = recognitionPath + '/revisions';
    this.server.post(
      academicRecognitionPath,
      safe(async (request, context) =>
        response(
          await this.recognition.create(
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
      academicRecognitionPath,
      safe(
        async (request, context) => ({
          statusCode: 200,
          body: await this.recognition.list(context, request.query),
        }),
        true
      ),
      [],
      { transaction: 'read' }
    );
    this.server.get(
      recognitionPath,
      safe(
        async (request, context) =>
          response(await this.recognition.get(context, request.params.recognitionId)),
        true
      ),
      [],
      { transaction: 'read' }
    );
    this.server.post(
      revisionsPath,
      safe(async (request, context) =>
        response(
          await this.recognition.revise(
            context,
            request.params.recognitionId,
            request.body,
            request.headers['idempotency-key'],
            request.headers['if-match']
          ),
          201
        )
      ),
      []
    );
    this.server.get(
      revisionsPath,
      safe(
        async (request, context) => ({
          statusCode: 200,
          body: await this.recognition.history(
            context,
            request.params.recognitionId,
            request.query
          ),
        }),
        true
      ),
      [],
      { transaction: 'read' }
    );
    this.server.put(
      '/api/v1/academic/attempts/:attemptId/entry-score',
      safe(async (request, context) =>
        response(
          await this.entryScore.confirm(
            context,
            request.params.attemptId,
            request.body,
            request.headers['idempotency-key'],
            request.headers['if-match']
          )
        )
      ),
      []
    );
    this.server.get(
      '/api/v1/academic/attempts/:attemptId/entry-score-history',
      safe(
        async (request, context) => ({
          statusCode: 200,
          body: await this.entryScore.list(
            context,
            request.params.attemptId,
            request.query
          ),
        }),
        true
      ),
      [],
      { transaction: 'read' }
    );
  }
}
