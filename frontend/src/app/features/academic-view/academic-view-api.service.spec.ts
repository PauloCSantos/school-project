import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import {
  AcademicViewApi,
  academicPage,
  InvalidAcademicResponse,
} from './academic-view-api.service';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const period = { dateFrom: '2026-10-01', dateTo: '2026-10-17' };
const valid = () => ({
  data: [
    {
      rowId: 'l:a:e',
      lesson: {
        id: id(1),
        name: 'Aula',
        semester: 2,
        meetings: [{ id: id(5), weekday: 'monday', startTime: '08:00' }],
      },
      student: { id: id(2), displayName: 'Aluno' },
      evaluation: { id: id(3), type: 'Prova', maxScore: 5 },
      grade: { id: id(4), score: 0 },
      attendance: { occurrenceCount: 1, presentCount: 1 },
    },
  ],
  page: { next: null },
  period: { ...period, scope: 'attendance-only' },
});
describe('FEAT-008 canonical transport and response mapper', () => {
  let api: AcademicViewApi, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: '' },
      ],
    });
    api = TestBed.inject(AcademicViewApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('D-041 uses civil dates and opaque cursor on GET with no context or role override', () => {
    api
      .query(period, 'opaque +/=')
      .subscribe((result) => expect(result.data[0].grade?.score).toBe(0));
    const request = http.expectOne((r) => r.url === '/api/v1/academic-view');
    expect(request.request.method).toBe('GET');
    expect(request.request.params.keys().sort()).toEqual([
      'dateFrom',
      'dateTo',
      'page[after]',
      'page[size]',
    ]);
    expect(request.request.params.get('page[after]')).toBe('opaque +/=');
    expect(request.request.params.get('page[size]')).toBe('25');
    request.flush(valid());
  });
  it('AC-FR-012-04 rejects malformed responses and foreign periods instead of treating them as empty/success', () => {
    const malformed: unknown[] = [
      null,
      {},
      { data: [], page: { next: null } },
      { ...valid(), period: { ...period, scope: 'all' } },
      { ...valid(), period: { ...period, dateFrom: '2026-09-01', scope: 'attendance-only' } },
      { ...valid(), page: {} },
    ];
    for (const value of malformed)
      expect(() => academicPage(value, period)).toThrowError(InvalidAcademicResponse);
  });
  it('D-042 rejects invalid relationships, scores, duplicate identities and attendance counts', () => {
    const source = valid();
    for (const patch of [
      { grade: { id: id(4), score: -1 } },
      { grade: { id: id(4), score: 6 } },
      { evaluation: null },
      { student: null },
      { attendance: { occurrenceCount: 1, presentCount: 2 } },
      { attendance: { occurrenceCount: 1.5, presentCount: 1 } },
      { lesson: {} },
    ]) {
      expect(() =>
        academicPage({ ...source, data: [{ ...source.data[0], ...patch }] }, period),
      ).toThrowError(InvalidAcademicResponse);
    }
    expect(() =>
      academicPage({ ...source, data: [source.data[0], source.data[0]] }, period),
    ).toThrowError(InvalidAcademicResponse);
  });
  it('D-042 accepts explicit nulls, valid zero and empty final page without invented defaults', () => {
    const source = valid();
    expect(academicPage(source, period).data[0].grade?.score).toBe(0);
    expect(
      academicPage(
        {
          ...source,
          data: [
            {
              ...source.data[0],
              student: null,
              evaluation: null,
              grade: null,
              attendance: { occurrenceCount: 1, presentCount: 0 },
            },
          ],
        },
        period,
      ).data[0].grade,
    ).toBeNull();
    expect(academicPage({ ...source, data: [] }, period).data).toEqual([]);
  });
  it('AC-FR-012-04 cancellation aborts pending HTTP request', () => {
    const subscription = api.query(period).subscribe();
    const request = http.expectOne((r) => r.url === '/api/v1/academic-view');
    subscription.unsubscribe();
    expect(request.cancelled).toBeTrue();
  });
});
