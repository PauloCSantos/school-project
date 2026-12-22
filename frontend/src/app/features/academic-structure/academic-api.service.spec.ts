import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { AcademicApi, Subject, Curriculum } from './academic-api.service';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';

const subject: Subject = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Matemática',
  description: '',
  state: 'active',
  version: 1,
};
const historical: Subject = {
  ...subject,
  id: '22222222-2222-4222-8222-222222222222',
  state: 'inactive',
};
const curriculum: Curriculum = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Curso',
  yearsToComplete: 2,
  subjectIds: [subject.id],
  state: 'active',
  version: 1,
};
const envelope = <T extends Subject | Curriculum>(data: T) => ({
  data,
  meta: { version: data.version },
});

describe('FEAT-004 canonical HTTP transport', () => {
  let api: AcademicApi, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: 'http://api' },
      ],
    });
    api = TestBed.inject(AcademicApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('AC-FR-006-01/02/03: follows opaque page.next and preserves ID selection beyond page one', () => {
    let ids: string[] = [];
    api.all<Subject>('subjects').subscribe((data) => (ids = data.map((x) => x.id)));
    const first = http.expectOne(
      (r) => r.url === 'http://api/api/v1/subjects' && !r.params.has('page[after]'),
    );
    expect(first.request.params.get('page[size]')).toBe('100');
    first.flush({ data: [historical], page: { next: 'opaque+/=' } });
    const next = http.expectOne((r) => r.params.get('page[after]') === 'opaque+/=');
    next.flush({ data: [subject], page: { next: null } });
    expect(ids).toEqual([historical.id, subject.id]);
  });
  it('AC-FR-006-01: creation key and merge-patch version use canonical headers and complete envelopes', () => {
    api
      .create('subjects', { name: subject.name, description: '' }, 'safe-key-0123456789')
      .subscribe();
    let request = http.expectOne('http://api/api/v1/subjects');
    expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('Idempotency-Key')).toBe('safe-key-0123456789');
    expect(request.request.body).toEqual({ name: subject.name, description: '' });
    request.flush(envelope(subject), { status: 201, statusText: 'Created' });
    api.patch('subjects', subject.id, { description: 'Changed' }, 3).subscribe();
    request = http.expectOne('http://api/api/v1/subjects/' + subject.id);
    expect(request.request.method).toBe('PATCH');
    expect(request.request.headers.get('If-Match')).toBe('"3"');
    expect(request.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(request.request.body).toEqual({ description: 'Changed' });
    request.flush(envelope({ ...subject, version: 4, description: 'Changed' }));
  });
  it('AC-FR-006-01: current resource reads and deactivation use the same resource identities', () => {
    for (const [kind, data] of [
      ['subjects', subject],
      ['curricula', curriculum],
    ] as const) {
      api.get(kind, data.id).subscribe((result) => expect(result.data).toEqual(data));
      let request = http.expectOne('http://api/api/v1/' + kind + '/' + data.id);
      expect(request.request.method).toBe('GET');
      request.flush(envelope(data));
      api.deactivate(kind, data.id, data.version).subscribe();
      request = http.expectOne('http://api/api/v1/' + kind + '/' + data.id);
      expect(request.request.method).toBe('DELETE');
      expect(request.request.headers.get('If-Match')).toBe('"1"');
      request.flush(null, { status: 204, statusText: 'No Content' });
    }
  });
  it('AC-FR-006-02/03: PUT and DELETE associations target IDs and curriculum version', () => {
    api.relation(curriculum.id, subject.id, true, 4).subscribe();
    let request = http.expectOne(
      'http://api/api/v1/curricula/' + curriculum.id + '/subjects/' + subject.id,
    );
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({});
    expect(request.request.headers.get('If-Match')).toBe('"4"');
    request.flush(null, { status: 204, statusText: 'No Content' });
    api.relation(curriculum.id, subject.id, false, 5).subscribe();
    request = http.expectOne(
      'http://api/api/v1/curricula/' + curriculum.id + '/subjects/' + subject.id,
    );
    expect(request.request.method).toBe('DELETE');
    expect(request.request.headers.get('If-Match')).toBe('"5"');
    request.flush(null, { status: 204, statusText: 'No Content' });
  });
  it('sends the complete desired ordinal mapping with the structure version and command key', () => {
    const body = { subjects: [{ subjectId: subject.id, ordinal: 4 }] };
    const operation = api.configureStructure(curriculum.id, 7, body);
    operation.response.subscribe();
    const req = http.expectOne(
      'http://api/api/v1/curricula/' + curriculum.id + '/academic-structure',
    );
    expect(req.request.method).toBe('PUT');
    expect(req.request.headers.get('If-Match')).toBe('"7"');
    expect(req.request.headers.get('Idempotency-Key')).toBe(operation.command.key);
    expect(req.request.body).toEqual(body);
    req.flush({ data: { ...body, version: 8 }, meta: { version: 8 } });
  });
});
