import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { LessonsApi, Lesson } from './lessons-api.service';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
describe('FEAT-005 canonical transport', () => {
  let api: LessonsApi, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: 'http://api' },
      ],
    });
    api = TestBed.inject(LessonsApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('AC-R12-007-01/03 sends every served offering without reserving a meeting option', () => {
    api.meetingOptions('teacher', 60, ['one', 'two'], 'lesson', 'opaque').subscribe();
    const req = http.expectOne((r) => r.url === 'http://api/api/v1/academic/meeting-options');
    expect(req.request.method).toBe('GET');
    expect(req.request.params.getAll('offeringIds')).toEqual(['one', 'two']);
    expect(req.request.params.get('durationMinutes')).toBe('60');
    expect(req.request.params.get('lessonId')).toBe('lesson');
    expect(req.request.params.get('page[after]')).toBe('opaque');
    expect(req.request.headers.has('Idempotency-Key')).toBeFalse();
    req.flush({ data: [], page: { next: null } });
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
