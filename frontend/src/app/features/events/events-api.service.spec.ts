import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import {
  EventsApi,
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
        provideHttpClient(),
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
