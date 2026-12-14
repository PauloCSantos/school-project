import { inject, Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { catchError, map, throwError } from 'rxjs';
import type { DisplayReference } from '../users';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { mapHttpError } from '../../core/mappers/http-error.mapper';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
export const weekdays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;
export type EventWrite = {
  name: string;
  occurredOn: string;
  weekday: string;
  startTime: string;
  type: string;
  place: string;
};
export type SchoolEvent = EventWrite & {
  id: string;
  creatorId: string;
  creator: DisplayReference;
  version: number;
  state: string;
};
export type EventPage = { data: SchoolEvent[]; page: { next: string | null } };
export class InvalidEventResponse extends Error {}
type EventReceiptFailure =
  | 'unavailable'
  | 'key-conflict'
  | 'authority'
  | 'invalid-request'
  | 'invalid-response'
  | 'temporary';

export class EventReceiptError extends Error {
  constructor(readonly reason: EventReceiptFailure) {
    super(reason);
  }
}

export function eventHttpError(error: unknown) {
  if (error instanceof ApiError) return error.envelope;
  return error instanceof HttpErrorResponse ? mapHttpError(error) : undefined;
}

function receiptError(error: unknown): EventReceiptError {
  if (error instanceof InvalidEventResponse) return new EventReceiptError('invalid-response');
  const http = eventHttpError(error);
  if (http && http.statusCode >= 200 && http.statusCode < 300)
    return new EventReceiptError('invalid-response');
  if (http?.statusCode === 401 || http?.statusCode === 403)
    return new EventReceiptError('authority');
  if (http?.statusCode === 404) return new EventReceiptError('unavailable');
  if (http?.statusCode === 409 && http.body.code === 'IDEMPOTENCY_CONFLICT')
    return new EventReceiptError('key-conflict');
  if (http?.statusCode === 400) return new EventReceiptError('invalid-request');
  return new EventReceiptError('temporary');
}
const object = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const text = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;
const uuid = (x: unknown): x is string =>
  typeof x === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
export function civilDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function weekday(value: string): string {
  return civilDate(value) ? weekdays[new Date(value + 'T12:00:00Z').getUTCDay()] : '';
}
export function today(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
export function eventRecord(value: unknown): SchoolEvent {
  if (
    !object(value) ||
    ![
      'id',
      'creatorId',
      'name',
      'occurredOn',
      'weekday',
      'startTime',
      'type',
      'place',
      'state',
    ].every((k) => text(value[k])) ||
    !uuid(value['id']) ||
    !uuid(value['creatorId']) ||
    !object(value['creator']) ||
    value['creator']['id'] !== value['creatorId'] ||
    !Object.keys(value['creator']).every((key) => ['id', 'displayName'].includes(key)) ||
    !(value['creator']['displayName'] === null || text(value['creator']['displayName'])) ||
    !['pending', 'active', 'inactive'].includes(String(value['state'])) ||
    String(value['name']).length > 160 ||
    String(value['type']).length > 100 ||
    String(value['place']).length > 300 ||
    !Number.isInteger(value['version']) ||
    Number(value['version']) < 1 ||
    !civilDate(String(value['occurredOn'])) ||
    weekday(String(value['occurredOn'])) !== value['weekday'] ||
    !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(String(value['startTime']))
  )
    throw new InvalidEventResponse('Resposta de evento inválida.');
  return value as SchoolEvent;
}
export function eventEnvelope(value: unknown): SchoolEvent {
  if (!object(value) || !object(value['meta'])) throw new InvalidEventResponse();
  const result = eventRecord(value['data']);
  if (value['meta']['version'] !== result.version) throw new InvalidEventResponse();
  return result;
}
function eventOperationResult(status: number, expected: number, body: unknown): SchoolEvent {
  if (status !== expected) throw new InvalidEventResponse();
  return eventEnvelope(body);
}
export function eventPage(value: unknown): EventPage {
  if (
    !object(value) ||
    !Array.isArray(value['data']) ||
    !object(value['page']) ||
    !(
      value['page']['next'] === null ||
      (text(value['page']['next']) && value['page']['next'].length <= 512)
    )
  )
    throw new InvalidEventResponse();
  const data = value['data'].map(eventRecord);
  if (
    new Set(data.map((x) => x.id)).size !== data.length ||
    (!data.length && value['page']['next'] !== null)
  )
    throw new InvalidEventResponse();
  return { data, page: { next: value['page']['next'] } };
}
@Injectable({ providedIn: 'root' })
export class EventsApi {
  private readonly http = inject(HttpClient);
  private readonly url = inject(API_BASE_URL) + '/api/v1/events';
  list(filters: { dateFrom?: string; dateTo?: string }, cursor?: string) {
    return this.http
      .get<unknown>(this.url, {
        params: { ...filters, 'page[size]': 25, ...(cursor ? { 'page[after]': cursor } : {}) },
      })
      .pipe(map(eventPage));
  }
  get(id: string) {
    return this.http
      .get<unknown>(this.url + '/' + encodeURIComponent(id), { observe: 'response' })
      .pipe(
        map((response) => eventOperationResult(response.status, 200, response.body)),
        map((event) => {
          if (event.id !== id) throw new InvalidEventResponse();
          return event;
        }),
      );
  }
  create(input: EventWrite, key: string) {
    return this.http
      .post<unknown>(this.url, input, {
        headers: { 'Idempotency-Key': key },
        observe: 'response',
      })
      .pipe(map((response) => eventOperationResult(response.status, 201, response.body)));
  }
  replayCreation(input: EventWrite, key: string) {
    return this.http
      .post<unknown>(this.url + '/creation-receipts', input, {
        headers: { 'Idempotency-Key': key },
        observe: 'response',
      })
      .pipe(
        map((response) => eventOperationResult(response.status, 200, response.body)),
        catchError((error: unknown) => throwError(() => receiptError(error))),
      );
  }
  patch(event: SchoolEvent, input: Partial<EventWrite>) {
    return this.http
      .patch<unknown>(this.url + '/' + encodeURIComponent(event.id), input, {
        headers: {
          'If-Match': '"' + event.version + '"',
          'Content-Type': 'application/merge-patch+json',
        },
        observe: 'response',
      })
      .pipe(map((response) => eventOperationResult(response.status, 200, response.body)));
  }
  deactivate(event: SchoolEvent) {
    return this.http
      .delete<unknown>(this.url + '/' + encodeURIComponent(event.id), {
        headers: { 'If-Match': '"' + event.version + '"' },
        observe: 'response',
      })
      .pipe(
        map((response) => {
          if (response.status !== 204) throw new InvalidEventResponse();
          return undefined;
        }),
      );
  }
}
