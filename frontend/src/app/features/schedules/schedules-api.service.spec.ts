import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { AcademicParticipationApi } from '../../core/services/academic-participation-api.service';
import { SchedulesApi, Schedule } from './schedules-api.service';
describe('FEAT-006 canonical schedules transport', () => {
  let api: SchedulesApi, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: 'http://api' },
      ],
    });
    api = TestBed.inject(SchedulesApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('AC-FR-008-03 follows every opaque role-scoped schedule cursor', () => {
    let result: Schedule[] = [];
    api.all().subscribe((rows) => (result = rows));
    http
      .expectOne((r) => !r.params.has('page[after]'))
      .flush({ data: [{ id: 'one' }], page: { next: 'opaque+/=' } });
    http
      .expectOne((r) => r.params.get('page[after]') === 'opaque+/=')
      .flush({ data: [{ id: 'two' }], page: { next: null } });
    expect(result.map((x) => x.id)).toEqual(['one', 'two']);
  });
  it('D037/D038 requests five server-eligible options without student or semester overrides', () => {
    api.eligible('schedule', 'opaque').subscribe();
    const r = http.expectOne(
      (x) => x.url === 'http://api/api/v1/schedules/schedule/eligible-lessons',
    );
    expect(r.request.params.keys().sort()).toEqual(['page[after]', 'page[size]']);
    expect(r.request.params.get('page[size]')).toBe('5');
    expect(r.request.params.get('page[after]')).toBe('opaque');
    r.flush({ data: [], page: { next: null }, period: { year: 2027, semester: 1 } });
  });
  it('AC-R12-006-02 keeps the journey catalog’s explicit calendar separate from legacy semester', () => {
    api.journeyCatalog('journey', 2026, 2).subscribe();
    const req = http.expectOne(
      (r) => r.url === 'http://api/api/v1/academic/journeys/journey/eligible-lessons',
    );
    expect(req.request.params.get('year')).toBe('2026');
    expect(req.request.params.get('calendarPeriod')).toBe('2');
    expect(req.request.params.has('semester')).toBeFalse();
    req.flush({ data: [], page: { next: null } });
  });
  it('AC-003 requests exactly one calendar page and returns the opaque next cursor', () => {
    let next: string | null = null;
    api.journeyCatalogPage('journey', 2026, 2, 'opaque+/=').subscribe((page) => next = page.page.next);
    const req = http.expectOne((r) => r.url.endsWith('/journeys/journey/eligible-lessons'));
    expect(req.request.params.get('page[size]')).toBe('5');
    expect(req.request.params.get('page[after]')).toBe('opaque+/=');
    expect(req.request.params.get('year')).toBe('2026');
    expect(req.request.params.get('calendarPeriod')).toBe('2');
    req.flush({ data: [], page: { next: 'another-cursor' } });
    expect<string | null>(next).toBe('another-cursor');
  });
  it('AC-R12-006-05 sends the explicit management participation without removing coverage fields', () => {
    const client = TestBed.inject(AcademicParticipationApi);
    const body = {
      journeyId: '00000001-1111-4111-8111-111111111111',
      journeyVersion: 5,
      offeringId: '00000002-1111-4111-8111-111111111111',
      offeringVersion: 3,
      lessonId: '00000003-1111-4111-8111-111111111111',
      lessonVersion: 2,
      obligationId: '00000004-1111-4111-8111-111111111111',
      participationFrom: '2026-03-01',
      participationTo: '2026-06-30',
      localEvaluationIds: ['00000005-1111-4111-8111-111111111111'],
      coveredEvaluationIds: ['00000006-1111-4111-8111-111111111111'],
    };
    const write = client.createAttempt(body);
    write.response.subscribe();
    const req = http.expectOne({ url: 'http://api/api/v1/academic/attempts', method: 'POST' });
    expect(req.request.body).toEqual(body);
    expect(req.request.headers.get('Idempotency-Key')).toBe(write.command.key);
    req.flush(
      {
        data: {
          journeyId: body.journeyId,
          offeringId: body.offeringId,
          lessonId: body.lessonId,
          obligationId: body.obligationId,
          participationFrom: body.participationFrom,
          participationTo: body.participationTo,
          localEvaluationIds: body.localEvaluationIds,
          coveredEvaluationIds: body.coveredEvaluationIds,
          id: '00000007-1111-4111-8111-111111111111',
          studentId: '00000008-1111-4111-8111-111111111111',
          destinationCurriculumId: '00000009-1111-4111-8111-111111111111',
          originCurriculumId: '00000009-1111-4111-8111-111111111111',
          state: 'active',
          version: 1,
        },
        meta: { version: 1 },
      },
      { status: 201, statusText: 'Created', headers: { ETag: '"1"' } },
    );
  });

  it('AC-R12-005-04 versions selected journeys and the curriculum structure on future additions', () => {
    const structure = {
      id: 'structure',
      version: 8,
      curriculumId: 'curriculum',
      subjects: [],
      readiness: 'ready' as const,
      missingOrdinals: [],
      shiftLocked: true,
    };
    const body = {
      journeys: [{ resourceId: 'journey', version: 5 }],
      subjects: [{ subjectId: 'discipline', ordinal: 4 }],
      reason: 'Inclusão futura',
    };
    const { command, response } = api.addFutureSubjects(structure, body);
    response.subscribe();
    const req = http.expectOne('http://api/api/v1/curricula/curriculum/journey-additions');
    expect(req.request.body).toEqual(body);
    expect(req.request.headers.get('If-Match')).toBe('"8"');
    expect(req.request.headers.get('Idempotency-Key')).toBe(command.key);
    req.flush({ data: structure, meta: { version: 8 } });
  });
  it('AC-FR-008-01/02 sends identities and the same protected creation key', () => {
    const body = { studentId: 'student', curriculumId: 'curriculum', lessonIds: ['one', 'two'] };
    api.create(body, 'key').subscribe();
    const r = http.expectOne('http://api/api/v1/schedules');
    expect(r.request.body).toEqual(body);
    expect(r.request.headers.get('Idempotency-Key')).toBe('key');
    r.flush({});
  });
  it('AC-FR-008-01 protects each association and inactivation with the grade version', () => {
    for (const add of [true, false]) {
      api.lesson('grade', 'lesson', add, 7).subscribe();
      const r = http.expectOne('http://api/api/v1/schedules/grade/lessons/lesson');
      expect(r.request.method).toBe(add ? 'PUT' : 'DELETE');
      expect(r.request.headers.get('If-Match')).toBe('"7"');
      r.flush(null);
    }
    api.deactivate('grade', 8).subscribe();
    const r = http.expectOne('http://api/api/v1/schedules/grade');
    expect(r.request.method).toBe('DELETE');
    expect(r.request.headers.get('If-Match')).toBe('"8"');
    r.flush(null);
  });
  it('D036 changes only the curriculum with merge-patch, retaining server authority over all lessons', () => {
    api.patch('grade', 'new', 4).subscribe();
    const r = http.expectOne('http://api/api/v1/schedules/grade');
    expect(r.request.body).toEqual({ curriculumId: 'new' });
    expect(r.request.headers.get('If-Match')).toBe('"4"');
    expect(r.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    r.flush({});
  });
  it('AC-FR-015-06 REGRESSION: strips read-only labels from an enriched creation resource', () => {
    const body = {
      studentId: 'student',
      curriculumId: 'curriculum',
      lessonIds: [],
      student: { id: 'student', displayName: 'Ana' },
      id: 'grade',
      version: 1,
    };
    api.create(body, 'same-key').subscribe();
    const req = http.expectOne('http://api/api/v1/schedules');
    expect(req.request.body).toEqual({
      studentId: 'student',
      curriculumId: 'curriculum',
      lessonIds: [],
    });
    req.flush({});
  });
});
