import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AcademicRecordsApi } from './academic-records-api.service';
import { compareAcademicDecimals, previewConvertedGrade } from './academic-routine.forms';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
describe('FEAT-007 canonical records transport', () => {
  let api: AcademicRecordsApi, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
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
  it('uses entries on the individual record with its version', () => {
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
      present: false,
      teacher: { id: 't', displayName: 'Professor' },
      student: { id: 'a', displayName: 'Aluno' },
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
          studentId: 'a',
          occurredOn: '2026-10-19',
          weekday: 'monday',
          startTime: '08:00',
          present: false,
        },
      ],
      [
        'attendance-occurrences',
        false,
        { occurredOn: '2026-10-19', weekday: 'monday', startTime: '08:00', present: false },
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
  it('F01-FR007 exhausts requirements for the exact selected attempt with authoritative classifications', () => {
    const path = '/api/v1/academic/attempts/attempt-a/evaluation-requirements';
    let rows: unknown[] = [];
    api.requirements('attempt-a').subscribe((result) => (rows = result));
    const first = http.expectOne((r) => r.url === path && !r.params.has('page[after]'));
    first.flush({
      data: [{ evaluationId: 'eval-one', status: 'required_pending' }],
      page: { next: 'next+opaque' },
    });
    http
      .expectOne((r) => r.url === path && r.params.get('page[after]') === 'next+opaque')
      .flush({
        data: [
          { evaluationId: 'eval-two', status: 'required_recorded' },
          { evaluationId: 'eval-three', status: 'exempt' },
        ],
        page: { next: null },
      });
    expect(rows).toEqual([
      { evaluationId: 'eval-one', status: 'required_pending' },
      { evaluationId: 'eval-two', status: 'required_recorded' },
      { evaluationId: 'eval-three', status: 'exempt' },
    ]);
  });

  it('F01-FR009 sends one guarded batch and keeps zero and exact decimal scores', () => {
    const batch = {
      lessonVersion: 3,
      offeringVersions: [{ resourceId: 'offer-a', version: 4 }],
      items: [
        { studentId: 'one', attemptId: 'a', score: '0', expected: { kind: 'absent' as const } },
        {
          studentId: 'two',
          attemptId: 'b',
          score: '9.995',
          expected: { kind: 'existing' as const, gradeId: 'g', version: 2 },
        },
      ],
    };
    const write = api.writeGradeBatch('eval', 5, batch);
    write.response.subscribe();
    const request = http.expectOne('/api/v1/evaluations/eval/grade-batches');
    expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('If-Match')).toBe('"5"');
    expect(request.request.headers.get('Idempotency-Key')).toBe(write.command.key);
    expect(request.request.body).toEqual(batch);
    const receiptId = '00000000-1111-4111-8111-111111111111';
    request.flush(
      {
        data: {
          evaluationId: 'eval',
          receiptId,
          grades: [
            {
              id: 'grade-one',
              version: 1,
              state: 'active',
              evaluationId: 'eval',
              studentId: 'one',
              student: { id: 'one', displayName: null },
              attemptId: 'a',
              score: 0,
              exactScore: '0',
            },
            {
              id: 'g',
              version: 3,
              state: 'active',
              evaluationId: 'eval',
              studentId: 'two',
              student: { id: 'two', displayName: null },
              attemptId: 'b',
              score: 9.995,
              exactScore: '9.995',
            },
          ],
        },
        meta: { version: 5 },
      },
      { headers: { 'Operation-Receipt': '/api/v1/operation-receipts/' + receiptId } },
    );
    expect(write.command.receiptId).toBe(receiptId);
    http.expectNone('/api/v1/grades');
  });

  it('F01-FR011 uses the saved occurrence to create the first individual mark', () => {
    const oldMeeting = {
      id: 'historical',
      version: 3,
      lessonId: 'l',
      occurredOn: '2026-06-01',
      weekday: 'monday' as const,
      meetingId: 'removed-from-schedule',
      startMinute: 480,
      endMinute: 540,
      state: 'realized' as const,
      coverageVersion: 1,
    };
    const row = { studentId: 'a', attemptId: 'attempt', status: 'pending' as const };
    const creation = api.markAttendance(oldMeeting, row, false);
    creation.response.subscribe();
    const request = http.expectOne('/api/v1/attendance-occurrences');
    expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('Idempotency-Key')).toBe(creation.command.key);
    expect(request.request.body).toEqual({
      lessonId: 'l',
      studentId: 'a',
      occurredOn: '2026-06-01',
      weekday: 'monday',
      startTime: '08:00',
      present: false,
      realizedOccurrenceId: 'historical',
    });
    request.flush({ data: { id: 'individual', version: 1 }, meta: { version: 1 } });
    const update = api.markAttendance(
      oldMeeting,
      {
        ...row,
        status: 'recorded',
        attendanceId: 'individual',
        attendanceVersion: 1,
        present: false,
      },
      true,
    );
    update.response.subscribe();
    const versioned = http.expectOne('/api/v1/attendance-occurrences/individual/entries/a');
    expect(versioned.request.method).toBe('PUT');
    expect(versioned.request.headers.get('If-Match')).toBe('"1"');
    expect(versioned.request.headers.get('Idempotency-Key')).toBe(update.command.key);
    versioned.flush(null, { status: 204, statusText: 'No Content' });
  });
  it('F01-FR018 sends an exact linked grade as a JSON number without exponent notation', async () => {
    const minimum = '0.000000000001';
    const create = api.prepareCreate(
      'grades',
      { evaluationId: 'eval', studentId: 'student', attemptId: 'attempt', score: Number(minimum) },
      minimum,
    );
    create.response.subscribe((result) => {
      expect(result.body?.data.attemptId).toBe('attempt');
      expect(result.body?.data.exactScore).toBe(minimum);
    });
    const request = http.expectOne('/api/v1/grades');
    expect(request.request.headers.get('Idempotency-Key')).toBe(create.command.key);
    expect(request.request.detectContentTypeHeader()).toBe('application/json');
    const body = request.request.body;
    const json = body instanceof Blob ? await body.text() : String(body);
    expect(json).toMatch(/"score":0\.000000000001[,}]/);
    expect(JSON.parse(json)).toEqual({
      evaluationId: 'eval',
      studentId: 'student',
      attemptId: 'attempt',
      score: Number(minimum),
    });
    request.flush({
      data: {
        id: 'grade',
        version: 1,
        state: 'active',
        evaluationId: 'eval',
        studentId: 'student',
        student: { id: 'student', displayName: null },
        attemptId: 'attempt',
        score: Number(minimum),
        exactScore: minimum,
      },
      meta: { version: 1 },
    });
  });
});

describe('FEAT-013 decimais de publicação', () => {
  it('F01-FR018 arredonda somente o valor publicado e preserva equivalência numérica', () => {
    const inputs = [
      '0.891',
      '0.892',
      '0.893',
      '0.894',
      '0.895',
      '0.896',
      '0.897',
      '0.898',
      '0.899',
    ];
    expect(inputs.map((score) => previewConvertedGrade(score, '10', '10'))).toEqual([
      '0.89',
      '0.89',
      '0.89',
      '0.89',
      '0.90',
      '0.90',
      '0.90',
      '0.90',
      '0.90',
    ]);
    expect(previewConvertedGrade('9.995', '10', '10')).toBe('10.00');
    expect(previewConvertedGrade('9.995', '10', '9')).toBe('9.00');
    expect(compareAcademicDecimals('0,9', '0.90')).toBe(0);
  });
});
