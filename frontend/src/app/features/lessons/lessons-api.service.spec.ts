import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { LessonsApi, Lesson } from './lessons-api.service';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
describe('FEAT-005 canonical transport', () => {
  let api: LessonsApi, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: 'http://api' },
      ],
    });
    api = TestBed.inject(LessonsApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('AC-FR-007-01/04 follows opaque cursors, preserving references beyond page one', () => {
    let result: Lesson[] = [];
    api.all().subscribe((data) => (result = data));
    http
      .expectOne((r) => !r.params.has('page[after]'))
      .flush({ data: [{ id: 'one' }], page: { next: 'opaque+/=' } });
    http
      .expectOne(
        (r) => r.params.get('page[after]') === 'opaque+/=' && r.params.get('page[size]') === '100',
      )
      .flush({ data: [{ id: 'two' }], page: { next: null } });
    expect(result.map((x) => x.id)).toEqual(['one', 'two']);
  });
  it('AC-FR-007-01/03 sends required fields, explicit pairs and one protected creation key', () => {
    const body = {
      name: 'A',
      durationMinutes: 50,
      semester: 2,
      subjectId: 's',
      teacherId: 't',
      studentIds: ['a', 'b'],
      meetings: [
        { weekday: 'monday', startTime: '08:00' },
        { weekday: 'monday', startTime: '10:00' },
      ],
    };
    api.create(body, 'same-key').subscribe();
    const request = http.expectOne('http://api/api/v1/lessons');
    expect(request.request.headers.get('Idempotency-Key')).toBe('same-key');
    expect(request.request.body).toEqual(body);
    request.flush({});
  });
  it('AC-FR-009-01 protects a teacher transfer with current version and merge-patch', () => {
    api.patch('l', { teacherId: 'new' }, 4).subscribe();
    const request = http.expectOne('http://api/api/v1/lessons/l');
    expect(request.request.headers.get('If-Match')).toBe('"4"');
    expect(request.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(request.request.body).toEqual({ teacherId: 'new' });
    request.flush({});
  });
  it('AC-FR-007-03 removes only the selected meeting ID and preserves both creation protections', () => {
    api.removeMeeting('l', 'meeting-id', 3).subscribe();
    let request = http.expectOne('http://api/api/v1/lessons/l/meetings/meeting-id');
    expect(request.request.method).toBe('DELETE');
    expect(request.request.headers.get('If-Match')).toBe('"3"');
    request.flush(null);
    api.meeting('l', { weekday: 'tuesday', startTime: '08:00' }, 'key', 4).subscribe();
    request = http.expectOne('http://api/api/v1/lessons/l/meetings');
    expect(request.request.headers.get('Idempotency-Key')).toBe('key');
    expect(request.request.headers.get('If-Match')).toBe('"4"');
    request.flush({});
  });
  it('AC-FR-007-02/03 uses PUT/DELETE by student identity and version', () => {
    for (const add of [true, false]) {
      api.student('l', 'a', add, 5).subscribe();
      const request = http.expectOne('http://api/api/v1/lessons/l/students/a');
      expect(request.request.method).toBe(add ? 'PUT' : 'DELETE');
      expect(request.request.headers.get('If-Match')).toBe('"5"');
      request.flush(null);
    }
  });
  it('AC-FR-009-01 refreshes the real authorized evaluation adapter past its first page', () => {
    let count = 0;
    api.evaluations().subscribe((rows) => (count = rows.length));
    http
      .expectOne((r) => r.url === 'http://api/evaluations' && r.params.get('offset') === '0')
      .flush(Array.from({ length: 100 }, (_, i) => ({ id: String(i) })));
    http
      .expectOne((r) => r.params.get('offset') === '100' && r.params.get('quantity') === '100')
      .flush([{ id: 'last' }]);
    expect(count).toBe(101);
  });
  it('FR015 REGRESSION strips derived labels, state, versions and meeting IDs from enriched writes', () => {
    const enriched: Lesson = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Aula',
      durationMinutes: 50,
      semester: 1,
      subjectId: '22222222-2222-4222-8222-222222222222',
      teacherId: '33333333-3333-4333-8333-333333333333',
      teacher: { id: '33333333-3333-4333-8333-333333333333', displayName: 'Ana' },
      studentIds: [],
      students: [],
      state: 'active',
      version: 1,
      meetings: [
        { id: '44444444-4444-4444-8444-444444444444', weekday: 'monday', startTime: '08:00' },
      ],
    };
    api.create(enriched, '11111111-1111-4111-8111-111111111111').subscribe();
    const create = http.expectOne('http://api/api/v1/lessons');
    expect(create.request.body).toEqual({
      name: 'Aula',
      durationMinutes: 50,
      semester: 1,
      subjectId: enriched.subjectId,
      teacherId: enriched.teacherId,
      studentIds: [],
      meetings: [{ weekday: 'monday', startTime: '08:00' }],
    });
    create.flush({ data: enriched, meta: { version: 1 } }, { status: 201, statusText: 'Created' });
    api.patch(enriched.id, enriched, 1).subscribe();
    const patch = http.expectOne('http://api/api/v1/lessons/' + enriched.id);
    expect(patch.request.body).toEqual({
      name: 'Aula',
      durationMinutes: 50,
      semester: 1,
      subjectId: enriched.subjectId,
      teacherId: enriched.teacherId,
    });
    patch.flush({ data: enriched, meta: { version: 1 } });
  });
});
