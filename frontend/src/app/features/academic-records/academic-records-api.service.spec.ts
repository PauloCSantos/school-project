import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AcademicRecordsApi } from './academic-records-api.service';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
describe('FEAT-007 canonical records transport', () => {
  let api: AcademicRecordsApi, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: '' },
      ],
    });
    api = TestBed.inject(AcademicRecordsApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('exhausts cursor pages instead of silently omitting rows beyond 100', () => {
    let ids: string[] = [];
    api.all('evaluations').subscribe((rows) => (ids = rows.map((x) => x.id)));
    const first = http.expectOne(
      (r) => r.url === '/api/v1/evaluations' && !r.params.has('page[after]'),
    );
    expect(first.request.params.get('page[size]')).toBe('100');
    first.flush({ data: [{ id: 'one' }], page: { next: 'cursor' } });
    http
      .expectOne((r) => r.params.get('page[after]') === 'cursor')
      .flush({ data: [{ id: 'last' }], page: { next: null } });
    expect(ids).toEqual(['one', 'last']);
  });
  it('sends canonical grade fields, idempotency key and merge patch version', () => {
    api.create('grades', { evaluationId: 'e', studentId: 'a', score: 0 }, 'stable-key').subscribe();
    const create = http.expectOne('/api/v1/grades');
    expect(create.request.headers.get('Idempotency-Key')).toBe('stable-key');
    expect(create.request.body.score).toBe(0);
    create.flush({ data: { id: 'g' }, meta: { version: 1 } });
    api.patch('grades', 'g', { score: 4 }, 3).subscribe();
    const patch = http.expectOne('/api/v1/grades/g');
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.headers.get('If-Match')).toBe('"3"');
    expect(patch.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    patch.flush({ data: { id: 'g' }, meta: { version: 4 } });
  });
  it('uses individual attendance entries preserving other present students', () => {
    api.entry('o', 'a', true, 2).subscribe();
    const add = http.expectOne('/api/v1/attendance-occurrences/o/entries/a');
    expect(add.request.method).toBe('PUT');
    expect(add.request.body).toEqual({});
    expect(add.request.headers.get('If-Match')).toBe('"2"');
    add.flush(null);
    api.entry('o', 'a', false, 3).subscribe();
    const remove = http.expectOne('/api/v1/attendance-occurrences/o/entries/a');
    expect(remove.request.method).toBe('DELETE');
    expect(remove.request.headers.get('If-Match')).toBe('"3"');
    remove.flush(null);
  });
  it('FR015 strips response projections and fields outside each write operation', () => {
    const enriched = {
      id: 'resource',
      version: 9,
      state: 'active',
      teacherId: 't',
      lessonId: 'l',
      type: 'Prova',
      maxScore: 5,
      evaluationId: 'e',
      studentId: 'a',
      score: 0,
      reason: 'Correção',
      occurredOn: '2026-10-19',
      weekday: 'monday',
      startTime: '08:00',
      presentStudentIds: ['a'],
      teacher: { id: 't', displayName: 'Professor' },
      student: { id: 'a', displayName: 'Aluno' },
      presentStudents: [{ id: 'a', displayName: 'Aluno' }],
    };
    for (const [kind, create, expected] of [
      ['evaluations', true, { teacherId: 't', lessonId: 'l', type: 'Prova', maxScore: 5 }],
      ['evaluations', false, { teacherId: 't', lessonId: 'l', type: 'Prova', maxScore: 5 }],
      ['grades', true, { evaluationId: 'e', studentId: 'a', score: 0 }],
      ['grades', false, { score: 0, reason: 'Correção' }],
      [
        'attendance-occurrences',
        true,
        {
          lessonId: 'l',
          occurredOn: '2026-10-19',
          weekday: 'monday',
          startTime: '08:00',
          presentStudentIds: ['a'],
        },
      ],
      [
        'attendance-occurrences',
        false,
        { occurredOn: '2026-10-19', weekday: 'monday', startTime: '08:00' },
      ],
    ] as const) {
      (create
        ? api.create(kind, enriched, 'key')
        : api.patch(kind, 'resource', enriched, 9)
      ).subscribe();
      const r = http.expectOne('/api/v1/' + kind + (create ? '' : '/resource'));
      expect(r.request.body).toEqual(expected);
      r.flush({ data: enriched, meta: { version: 9 } });
    }
  });
});
