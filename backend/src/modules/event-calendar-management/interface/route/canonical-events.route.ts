import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { randomUUID } from 'crypto';
import {
  HttpServer,
  HttpRequest,
  HttpResponseData,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { AppError } from '@/modules/@shared/errors/errors';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import type { EventFacade } from '../../application/public';
import { EventError } from '../../domain/errors/event.error';
type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;
export class CanonicalEventsRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly events: EventFacade
  ) {}
  routes() {
    const handle =
      (
        work: (r: Request, raw: string) => Promise<unknown>,
        status = 200,
        legacy = false
      ) =>
      async (r: Request): Promise<HttpResponseData> => {
        const requestId = randomUUID();
        const headers = { 'Cache-Control': 'no-store', 'X-Request-Id': requestId };
        try {
          const auth = r.headers.authorization;
          if (!auth?.startsWith('Bearer '))
            throw new EventError(
              ErrorKindEnum.UNAUTHORIZED,
              'UNAUTHORIZED',
              'Sessão inválida.'
            );
          const result = await work(r, auth.slice(7));
          return {
            statusCode: status,
            body: legacy ? this.legacyResult(result) : result,
            headers,
          };
        } catch (e) {
          const mapped = e instanceof AppError ? mapErrorToHttp(e) : undefined;
          return {
            statusCode: mapped?.statusCode ?? 500,
            headers,
            body: {
              error: {
                code: mapped?.body.code ?? 'INTERNAL_ERROR',
                message: mapped?.body.message ?? 'Erro interno.',
                requestId,
              },
            },
          };
        }
      };
    this.server.get(
      '/api/v1/events',
      handle((r, raw) => this.events.list(raw, r.query)),
      []
    );
    this.server.post(
      '/api/v1/events',
      handle(
        (r, raw) => this.events.create(raw, r.body, r.headers['idempotency-key']),
        201
      ),
      []
    );
    this.server.post(
      '/api/v1/events/creation-receipts',
      handle((r, raw) =>
        this.events.replayCreation(raw, r.body, r.headers['idempotency-key'])
      ),
      [],
      { transaction: 'read' }
    );
    this.server.get(
      '/api/v1/events/:eventId',
      handle((r, raw) => this.events.get(raw, r.params.eventId)),
      []
    );
    this.server.patch(
      '/api/v1/events/:eventId',
      handle((r, raw) => {
        if (
          r.headers['content-type']?.split(';')[0].trim() !==
          'application/merge-patch+json'
        )
          throw new EventError(
            ErrorKindEnum.BAD_REQUEST,
            'BAD_REQUEST',
            'Use application/merge-patch+json.'
          );
        return this.events.patch(raw, r.params.eventId, r.body, r.headers['if-match']);
      }),
      []
    );
    this.server.delete(
      '/api/v1/events/:eventId',
      handle(
        (r, raw) => this.events.remove(raw, r.params.eventId, r.headers['if-match']),
        204
      ),
      []
    );
    this.server.get(
      '/events',
      handle(
        async (r, raw) => {
          const quantity = Number(r.query.quantity ?? 10),
            offset = Number(r.query.offset ?? 0);
          if (
            !Number.isInteger(quantity) ||
            quantity < 1 ||
            quantity > 100 ||
            !Number.isInteger(offset) ||
            offset < 0
          )
            throw new EventError(
              ErrorKindEnum.BAD_REQUEST,
              'BAD_REQUEST',
              'Paginação inválida.'
            );
          let cursor: string | null = null;
          const rows: unknown[] = [];
          do {
            const page = await this.events.list(raw, {
              'page[size]': '100',
              ...(cursor ? { 'page[after]': cursor } : {}),
            });
            rows.push(...page.data);
            cursor = page.page.next;
          } while (cursor);
          return { data: rows.slice(offset, offset + quantity) };
        },
        200,
        true
      ),
      []
    );
    this.server.get(
      '/event/:id',
      handle((r, raw) => this.events.get(raw, r.params.id), 200, true),
      []
    );
    this.server.post(
      '/event',
      handle(
        (r, raw) => {
          const { value, creator } = this.legacyInput(r.body);
          return this.events.create(
            raw,
            value,
            r.headers['idempotency-key'] ?? randomUUID(),
            creator
          );
        },
        201,
        true
      ),
      []
    );
    this.server.patch(
      '/event',
      handle(
        async (r, raw) => {
          const { value, creator } = this.legacyInput(r.body);
          const current = await this.events.get(raw, this.legacyId(r.body));
          return this.events.patch(
            raw,
            this.legacyId(r.body),
            value,
            r.headers['if-match'] ?? `"${current.meta.version}"`,
            creator
          );
        },
        200,
        true
      ),
      []
    );
    this.server.delete(
      '/event/:id',
      handle(
        async (r, raw) => {
          const current = await this.events.get(raw, r.params.id);
          await this.events.remove(
            raw,
            r.params.id,
            r.headers['if-match'] ?? `"${current.meta.version}"`
          );
          return { message: 'Operation completed successfully' };
        },
        200,
        true
      ),
      []
    );
  }
  private legacyId(value: unknown): string {
    if (
      !value ||
      typeof value !== 'object' ||
      typeof (value as Record<string, unknown>).id !== 'string'
    )
      throw new EventError(
        ErrorKindEnum.BAD_REQUEST,
        'BAD_REQUEST',
        'Identificador inválido.'
      );
    return (value as Record<string, unknown>).id as string;
  }
  private legacyInput(value: unknown) {
    const body = value as Record<string, unknown>;
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some(
        k =>
          ![
            'id',
            'creator',
            'creatorId',
            'name',
            'date',
            'day',
            'hour',
            'type',
            'place',
          ].includes(k)
      )
    )
      throw new EventError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
    if (
      body.creator !== undefined &&
      body.creatorId !== undefined &&
      body.creator !== body.creatorId
    )
      throw new EventError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Criador inválido.');
    const result: Record<string, unknown> = {};
    for (const [old, key] of [
      ['name', 'name'],
      ['date', 'occurredOn'],
      ['day', 'weekday'],
      ['hour', 'startTime'],
      ['type', 'type'],
      ['place', 'place'],
    ]) {
      const field = body[old];
      if (field !== undefined)
        result[key] =
          old === 'date' &&
          typeof field === 'string' &&
          /^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?Z$/.test(field)
            ? field.slice(0, 10)
            : field;
    }
    const dayMap: Record<string, string> = {
      mon: 'monday',
      tue: 'tuesday',
      wed: 'wednesday',
      thu: 'thursday',
      fri: 'friday',
      sat: 'saturday',
      sun: 'sunday',
    };
    if (typeof result.weekday === 'string')
      result.weekday = dayMap[result.weekday] ?? result.weekday;
    return { value: result, creator: body.creator ?? body.creatorId };
  }
  private legacyResult(result: unknown): unknown {
    if (!result || typeof result !== 'object' || !('data' in result)) return result;
    type Row = {
      id: string;
      creatorId: string;
      name: string;
      occurredOn: string;
      weekday: string;
      startTime: string;
      type: string;
      place: string;
    };
    const convert = (r: Row) => ({
      id: r.id,
      creator: r.creatorId,
      name: r.name,
      date: r.occurredOn + 'T00:00:00.000Z',
      day: (
        {
          monday: 'mon',
          tuesday: 'tue',
          wednesday: 'wed',
          thursday: 'thu',
          friday: 'fri',
          saturday: 'sat',
          sunday: 'sun',
        } as Record<string, string>
      )[r.weekday],
      hour: r.startTime,
      type: r.type,
      place: r.place,
    });
    const data = result.data as Row | Row[];
    return Array.isArray(data) ? data.map(convert) : convert(data);
  }
}
