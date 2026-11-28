import type { AcademicOfferingClosureCoordinator } from '@/application/coordination/academic-offering-closure.coordinator';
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
import type { AcademicSessions, AcademicStructure } from '../../application/public';
import type { AcademicCurriculumService } from '../../application/services/academic-curriculum.service';
import type { AcademicOfferingsService } from '../../application/services/academic-offerings.service';
import type { AcademicShiftsService } from '../../application/services/academic-shifts.service';
import {
  academicBase,
  curriculumStructurePath,
  offeringPath,
  readyCurriculumPath,
  shiftPath,
} from '../../application/services/academic-structure-operations';

type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | string[] | undefined>
>;
type Handler = (request: Request, context: TokenData) => Promise<HttpResponseData>;
type ConfigureStructure = (
  context: TokenData,
  curriculumId: string,
  body: unknown,
  match: unknown,
  key: unknown
) => Promise<{ data: AcademicStructure; receiptId: string }>;

function listResponse(data: unknown): HttpResponseData {
  return { statusCode: 200, body: data };
}

function resource(
  data: { version: number },
  receiptId?: string,
  statusCode = 200
): HttpResponseData {
  return {
    statusCode,
    headers: {
      ETag: '"' + data.version + '"',
      ...(receiptId
        ? { 'Operation-Receipt': academicBase + '/operation-receipts/' + receiptId }
        : {}),
    },
    body: { data, meta: { version: data.version } },
  };
}

export class AcademicOfferingsRoute {
  constructor(
    private readonly http: HttpServer,
    private readonly sessions: AcademicSessions,
    private readonly shifts: AcademicShiftsService,
    private readonly curricula: AcademicCurriculumService,
    private readonly configure: ConfigureStructure,
    private readonly offerings: AcademicOfferingsService
  ) {}

  routes(): void {
    const structure = curriculumStructurePath(':curriculumId');
    const shift = shiftPath + '/:shiftId';
    const offering = offeringPath + '/:offeringId';

    this.get(shiftPath, async (r, t) => listResponse(await this.shifts.list(t, r.query)));
    this.get(shift, async (r, t) => resource(await this.shifts.get(t, r.params.shiftId)));
    this.get(structure, async (r, t) =>
      resource(await this.curricula.get(t, r.params.curriculumId))
    );
    this.get(readyCurriculumPath, async (r, t) =>
      listResponse(await this.curricula.listReady(t, r.query))
    );
    this.get(offeringPath, async (r, t) =>
      listResponse(await this.offerings.list(t, r.query))
    );
    this.get(offering, async (r, t) =>
      resource(await this.offerings.get(t, r.params.offeringId))
    );
    this.get(offering + '/lessons', async (r, t) =>
      listResponse(await this.offerings.listLessons(t, r.params.offeringId, r.query))
    );

    this.http.post(
      shiftPath,
      this.contextual(async (r, t) => {
        const created = await this.shifts.write(t, r.body, r.headers['idempotency-key']);
        return resource(created.data, created.receiptId, 201);
      }),
      []
    );
    this.http.put(
      shift,
      this.contextual(async (r, t) => {
        const updated = await this.shifts.write(
          t,
          r.body,
          r.headers['idempotency-key'],
          r.params.shiftId,
          r.headers['if-match']
        );
        return resource(updated.data, updated.receiptId);
      }),
      []
    );
    this.http.put(
      structure,
      this.contextual(async (r, t) => {
        const configured = await this.configure(
          t,
          r.params.curriculumId,
          r.body,
          r.headers['if-match'],
          r.headers['idempotency-key']
        );
        return resource(configured.data, configured.receiptId);
      }),
      []
    );
    this.http.post(
      offeringPath,
      this.contextual(async (r, t) => {
        const created = await this.offerings.create(
          t,
          r.body,
          r.headers['idempotency-key']
        );
        return resource(created.data, created.receiptId, 201);
      }),
      []
    );
    this.http.put(
      offering + '/lessons/:lessonId',
      this.contextual(async (r, t) => {
        const attached = await this.offerings.associate(
          t,
          r.params.offeringId,
          r.params.lessonId,
          r.body,
          r.headers['if-match'],
          r.headers['idempotency-key']
        );
        return resource(attached.data, attached.receiptId);
      }),
      []
    );
  }

  closureRoutes(closure: AcademicOfferingClosureCoordinator): void {
    const offering = offeringPath + '/:offeringId';
    this.get(offering + '/pending-summary', async (r, t) => {
      const body = await closure.summary(t, r.params.offeringId);
      return {
        statusCode: 200,
        headers: { ETag: '"' + body.meta.version + '"' },
        body,
      };
    });
    this.get(offering + '/pending', async (r, t) =>
      listResponse(await closure.list(t, r.params.offeringId, r.query))
    );
    this.http.post(
      offering + '/close',
      this.contextual(async (r, t) => {
        const { data, receiptId } = await closure.close(
          t, r.params.offeringId, r.body, r.headers['if-match'], r.headers['idempotency-key']
        );
        return resource(data, receiptId);
      }),
      []
    );
  }

  private get(path: string, handler: Handler): void {
    this.http.get(path, this.contextual(handler), [], { transaction: 'read' });
  }

  private contextual(handler: Handler): (request: Request) => Promise<HttpResponseData> {
    return async request => {
      const requestId = randomUUID();
      const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
      try {
        const { authorization } = request.headers;
        const context =
          typeof authorization === 'string' && authorization.startsWith('Bearer ')
            ? await this.sessions.validateToken(authorization.slice(7))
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
        const failure = mapErrorToHttp(error);
        return {
          statusCode: failure.statusCode,
          headers,
          body: { error: { ...failure.body, requestId } },
        };
      }
    };
  }
}
