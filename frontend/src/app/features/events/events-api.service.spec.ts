import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import {
  EventsApi,
  EventReceiptError,
  eventPage,
  eventEnvelope,
  civilDate,
  weekday,
  SchoolEvent,
} from './events-api.service';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
export const sampleEvent = (): SchoolEvent => ({
  id: '00000000-0000-4000-8000-000000000001',
  creatorId: '00000000-0000-4000-8000-000000000090',
  creator: { id: '00000000-0000-4000-8000-000000000090', displayName: 'Ana Martins' },
  name: 'Mostra',
  occurredOn: '2099-12-01',
  weekday: weekday('2099-12-01'),
  startTime: '10:00',
  type: 'Encontro',
  place: 'Sala A',
  version: 1,
  state: 'active',
});
describe('FEAT-009 canonical transport — AC-FR-013-01/03', () => {
  let api: EventsApi, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: '' },
      ],
    });
    api = TestBed.inject(EventsApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('sends civil filters and opaque cursors without authority overrides', () => {
    api.list({ dateFrom: '2026-10-17', dateTo: '2026-10-18' }, 'opaque +/=').subscribe();
    const r = http.expectOne((r) => r.url === '/api/v1/events');
    expect(r.request.params.get('page[size]')).toBe('25');
    expect(r.request.params.get('page[after]')).toBe('opaque +/=');
    expect(r.request.params.get('dateFrom')).toBe('2026-10-17');
    r.flush({ data: [], page: { next: null } });
  });
  it('uses immutable server creator and canonical idempotency/version headers', () => {
    const e = sampleEvent();
    const { name, occurredOn, weekday, startTime, type, place } = e;
    const input = { name, occurredOn, weekday, startTime, type, place };
    api.create(input, 'synthetic-idempotency-key').subscribe();
    const post = http.expectOne('/api/v1/events');
    expect(post.request.headers.get('Idempotency-Key')).toBe('synthetic-idempotency-key');
    expect(post.request.body.creatorId).toBeUndefined();
    post.flush({ data: e, meta: { version: 1 } }, { status: 201, statusText: 'Created' });
    api.patch(e, { name: 'Novo' }).subscribe();
    const patch = http.expectOne('/api/v1/events/00000000-0000-4000-8000-000000000001');
    expect(patch.request.headers.get('If-Match')).toBe('"1"');
    expect(patch.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(patch.request.body).toEqual({ name: 'Novo' });
    patch.flush({ data: e, meta: { version: 1 } });
    api.deactivate(e).subscribe();
    const del = http.expectOne('/api/v1/events/00000000-0000-4000-8000-000000000001');
    expect(del.request.method).toBe('DELETE');
    expect(del.request.headers.get('If-Match')).toBe('"1"');
    del.flush(null, { status: 204, statusText: 'No Content' });
  });
  it('AC-003 does not treat a well-formed body with an unexpected write status as confirmation', () => {
    const event = sampleEvent();
    const { name, occurredOn, weekday, startTime, type, place } = event;
    const input = { name, occurredOn, weekday, startTime, type, place };
    const next = jasmine.createSpy('next');
    const error = jasmine.createSpy('error');
    api.create(input, 'synthetic-idempotency-key').subscribe({ next, error });
    const create = http.expectOne({ method: 'POST', url: '/api/v1/events' });
    create.flush({ data: event, meta: { version: 1 } }, { status: 202, statusText: 'Accepted' });
    api.patch(event, { name }).subscribe({ next, error });
    const patch = http.expectOne({ method: 'PATCH', url: '/api/v1/events/' + event.id });
    patch.flush({ data: event, meta: { version: 1 } }, { status: 201, statusText: 'Created' });
    expect(next).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(2);
  });
  it('AC-002 queries the original receipt through its own POST with the exact key and values', () => {
    const event = sampleEvent();
    const { name, occurredOn, weekday, startTime, type, place } = event;
    const input = { name, occurredOn, weekday, startTime, type, place };
    const key = 'synthetic-idempotency-key';
    const received = jasmine.createSpy('received');
    api.replayCreation(input, key).subscribe(received);
    const receipt = http.expectOne({ method: 'POST', url: '/api/v1/events/creation-receipts' });
    expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
    expect(receipt.request.body).toEqual(input);
    receipt.flush({ data: event, meta: { version: 1 } });
    expect(received).toHaveBeenCalledOnceWith(event);
    http.expectNone({ method: 'POST', url: '/api/v1/events' });
  });
  it('AC-002 distinguishes receipt errors without confirming or resending the original POST', () => {
    const event = sampleEvent();
    const { name, occurredOn, weekday, startTime, type, place } = event;
    const input = { name, occurredOn, weekday, startTime, type, place };
    for (const { status, body, reason } of [
      { status: 404, body: null, reason: 'unavailable' },
      {
        status: 404,
        body: { error: { code: 'EVENT_REPLAY_UNAVAILABLE', message: 'Indisponível.' } },
        reason: 'unavailable',
      },
      {
        status: 409,
        body: { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Divergente.' } },
        reason: 'key-conflict',
      },
      { status: 409, body: null, reason: 'temporary' },
      { status: 401, body: null, reason: 'authority' },
      { status: 403, body: null, reason: 'authority' },
      { status: 400, body: null, reason: 'invalid-request' },
      { status: 500, body: null, reason: 'temporary' },
      { status: 201, body: { data: event, meta: { version: 1 } }, reason: 'invalid-response' },
      { status: 200, body: { data: event, meta: { version: 2 } }, reason: 'invalid-response' },
      { status: 200, body: '{', reason: 'invalid-response' },
    ]) {
      const next = jasmine.createSpy('next');
      const error = jasmine.createSpy('error');
      api.replayCreation(input, 'synthetic-idempotency-key').subscribe({ next, error });
      const receipt = http.expectOne({ method: 'POST', url: '/api/v1/events/creation-receipts' });
      receipt.flush(body, { status, statusText: 'Test response' });
      expect(error).toHaveBeenCalledOnceWith(jasmine.any(EventReceiptError));
      expect(error.calls.mostRecent().args[0].reason).toBe(reason);
      expect(next).not.toHaveBeenCalled();
      http.expectNone({ method: 'POST', url: '/api/v1/events' });
    }
  });
  it('accepts authorized detail only for the requested identity and HTTP 200', () => {
    const event = sampleEvent();
    const path = '/api/v1/events/' + event.id;
    const next = jasmine.createSpy('next');
    const error = jasmine.createSpy('error');
    api.get(event.id).subscribe({ next, error });
    http.expectOne({ method: 'GET', url: path }).flush({
      data: { ...event, id: '00000000-0000-4000-8000-000000000002' },
      meta: { version: 1 },
    });
    api.get(event.id).subscribe({ next, error });
    http
      .expectOne({ method: 'GET', url: path })
      .flush({ data: event, meta: { version: 1 } }, { status: 202, statusText: 'Accepted' });
    const inactive = { ...event, state: 'inactive', version: 2 };
    api.get(event.id).subscribe({ next, error });
    http.expectOne({ method: 'GET', url: path }).flush({ data: inactive, meta: { version: 2 } });
    expect(error).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenCalledOnceWith(inactive);
  });
  it('rejects malformed success, date/day mismatch, bad version and duplicate page rows', () => {
    const e = sampleEvent();
    expect(civilDate('2026-02-30')).toBeFalse();
    expect(civilDate('2028-02-29')).toBeTrue();
    for (const value of [
      null,
      {},
      { data: { ...e, weekday: 'wrong' }, meta: { version: 1 } },
      { data: e, meta: { version: 2 } },
    ])
      expect(() => eventEnvelope(value)).toThrow();
    expect(() => eventPage({ data: [e, e], page: { next: null } })).toThrow();
    expect(() => eventPage({ data: [], page: { next: 'cursor' } })).toThrow();
  });
});
