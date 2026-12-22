import { Location } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  TestRequest,
} from '@angular/common/http/testing';
import { NavigationEnd, provideRouter, Router } from '@angular/router';
import { filter, firstValueFrom } from 'rxjs';
import { RouterTestingHarness } from '@angular/router/testing';
import { AcademicViewComponent } from './academic-view.component';
import { AcademicRow } from './academic-view-api.service';
import { AuthService } from '../../core/services/auth.service';
import { clearBrowserSessionFixture, synchronousSessionLocks } from '../../core/services/session-lock.testing';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { baseUrlInterceptor } from '../../core/interceptors/base-url.interceptor';
import { routes } from '../../app.routes';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const period = { dateFrom: '2026-10-05', dateTo: '2026-10-12' };
const row = (n = 1): AcademicRow => ({
  rowId: `${id(n)}/${id(90)}/${id(1000 + n)}`,
  lesson: {
    id: id(n),
    name: `Aula ${n}`,
    semester: 2,
    meetings: [{ id: id(70), weekday: 'monday', startTime: '08:00' }],
  },
  student: { id: id(90), displayName: 'Aluno sintético' },
  evaluation: { id: id(1000 + n), type: 'Prova vigente', maxScore: 10 },
  grade: { id: id(2000 + n), score: 0 },
  attendance: { occurrenceCount: 2, presentCount: 1 },
});
const page = (data: AcademicRow[] = [row()], next: string | null = null) => ({
  data,
  page: { next },
  period: { ...period, scope: 'attendance-only' },
});

describe('FEAT-008 integration: real component, form, API, auth and HTTP boundary', () => {
  let http: HttpTestingController, auth: AuthService;
  beforeEach(async () => {
    clearBrowserSessionFixture('');
    await TestBed.configureTestingModule({
      imports: [AcademicViewComponent],
      providers: [
        provideRouter(routes),
        provideHttpClient(
          withXhr(),
          withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor]),
        ),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: '' },
        synchronousSessionLocks,
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    session();
  });
  afterEach(() => clearBrowserSessionFixture(''));
  afterEach(() => http.verify());
  function session(
    role: 'master' | 'administrator' | 'teacher' | 'student' | 'worker' = 'master',
    organizationId = id(99),
  ) {
    auth.setSession({
      accessToken: 'synthetic-access',
      expiresIn: 900,
      context: { organizationId, role },
    });
  }
  async function stable(f: ComponentFixture<AcademicViewComponent>) {
    await f.whenStable();
    f.detectChanges();
  }
  async function create() {
    const f = TestBed.createComponent(AcademicViewComponent);
    f.detectChanges();
    await stable(f);
    await dates(f);
    return f;
  }
  async function dates(
    f: ComponentFixture<AcademicViewComponent>,
    from = period.dateFrom,
    to = period.dateTo,
  ) {
    for (const [name, value] of [
      ['dateFrom', from],
      ['dateTo', to],
    ]) {
      const input = (f.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
        `[name="${name}"]`,
      )!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await stable(f);
  }
  function submit(f: ComponentFixture<AcademicViewComponent>) {
    f.nativeElement
      .querySelector('form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    f.detectChanges();
  }
  function request(cursor?: string): TestRequest {
    const r = http.expectOne((q) => q.url === '/api/v1/academic-view');
    expect(r.request.method).toBe('GET');
    expect(r.request.headers.get('Authorization')).toBe('Bearer synthetic-access');
    expect(r.request.body).toBeNull();
    expect(r.request.withCredentials).toBeFalse();
    expect(r.request.params.keys().sort()).toEqual([
      'dateFrom',
      'dateTo',
      ...(cursor ? ['page[after]'] : []),
      'page[size]',
    ]);
    expect(r.request.params.get('page[size]')).toBe('25');
    expect(r.request.params.get('page[after]')).toBe(cursor ?? null);
    return r;
  }
  function error(r: TestRequest, status: number) {
    r.flush(
      { error: { code: 'QUERY_ERROR', message: 'Pedido recusado.', requestId: id(500) } },
      { status, statusText: 'Error' },
    );
  }

  // PRD: API mocks mirror getAcademicView. Authority and aggregation are tested separately by B1.
  it('AC-FR-012-01/02 D041/D042 reads 26 rows across opaque pages with exact interval/auth, no directory calls or mixed pages', async () => {
    for (const role of ['master', 'administrator', 'teacher', 'student'] as const) {
      session(role);
      const f = await create();
      submit(f);
      expect(f.componentInstance.state()).toBe('loading');
      const first = request();
      expect(first.request.params.get('dateFrom')).toBe(period.dateFrom);
      expect(first.request.params.get('dateTo')).toBe(period.dateTo);
      first.flush(
        page(
          Array.from({ length: 25 }, (_, n) => row(n + 1)),
          'opaque +/=',
        ),
      );
      await stable(f);
      expect(f.nativeElement.querySelectorAll('tbody tr')).toHaveSize(25);
      const firstIds = f.componentInstance.rows().map((x) => x.rowId);
      expect(f.nativeElement.textContent).toContain('0 / 10');
      expect(f.nativeElement.textContent).toContain('somente as presenças');
      const next = [...f.nativeElement.querySelectorAll('button')].find(
        (b: unknown) => (b as HTMLButtonElement).textContent?.includes('Próxima página'),
      ) as HTMLButtonElement;
      next.focus();
      expect(document.activeElement).toBe(next);
      next.click();
      f.detectChanges();
      expect(f.nativeElement.querySelectorAll('tbody tr')).toHaveSize(0);
      const second = request('opaque +/=');
      expect(second.request.params.get('dateFrom')).toBe(period.dateFrom);
      expect(second.request.params.get('dateTo')).toBe(period.dateTo);
      second.flush(page([row(26)]));
      await stable(f);
      expect(f.componentInstance.rows().map((x) => x.lesson.id)).toEqual([id(26)]);
      expect(new Set([...firstIds, ...f.componentInstance.rows().map((x) => x.rowId)]).size).toBe(
        26,
      );
      expect(f.nativeElement.querySelectorAll('tbody tr')).toHaveSize(1);
      expect(next.disabled).toBeTrue();
      http.expectNone((r) => /\/people|\/profiles|\/event/.test(r.url));
      f.destroy();
    }
  });

  it('AC-FR-012-03 distinguishes null/zero, no occurrences, no student and repeated attendance by evaluation', async () => {
    const f = await create();
    submit(f);
    request().flush(
      page([
        row(),
        {
          ...row(),
          rowId: `${id(1)}/${id(90)}/${id(81)}`,
          evaluation: { id: id(81), type: 'Trabalho', maxScore: 20 },
          grade: null,
        },
        {
          ...row(2),
          rowId: `${id(2)}/${id(90)}/~no-evaluation`,
          attendance: { occurrenceCount: 0, presentCount: 0 },
          evaluation: null,
          grade: null,
        },
        {
          ...row(3),
          rowId: `${id(3)}/~no-student/${id(1003)}`,
          student: null,
          grade: null,
          attendance: { occurrenceCount: 2, presentCount: 0 },
        },
      ]),
    );
    await stable(f);
    const text = f.nativeElement.textContent;
    for (const label of [
      '0 / 10',
      'Sem nota',
      'Sem avaliação',
      'Sem aluno vinculado',
      'Sem ocorrências no período',
      'situação vigente',
      'não devem ser somados',
    ])
      expect(text).toContain(label);
    expect(f.nativeElement.querySelectorAll('tbody tr')).toHaveSize(4);
    expect(text).toContain('um registro inexistente é não registrado');
    expect(f.nativeElement.querySelectorAll('tbody tr')[0].textContent).toContain('1 de 2');
    expect(f.nativeElement.querySelectorAll('tbody tr')[1].textContent).toContain('1 de 2');
    expect(f.nativeElement.querySelector('app-record-list')).not.toBeNull();
    expect(f.nativeElement.querySelector('app-context-badge')).not.toBeNull();
    expect(f.nativeElement.querySelector('app-state-banner')).not.toBeNull();
    expect(f.nativeElement.querySelectorAll('th[scope="col"]')).toHaveSize(4);
    expect(f.nativeElement.querySelector('[role="status"]').getAttribute('aria-live')).toBe(
      'polite',
    );
    f.destroy();
  });

  it('AC-FR-012-04 keeps empty, refusal, conflict, transport failure and invalid successful body distinct, clearing prior rows', async () => {
    const f = await create();
    for (const status of [403, 404, 409, 422, 500, 0, -1, 200]) {
      submit(f);
      request().flush(page([row()], 'next'));
      f.componentInstance.nextPage();
      const next = request('next');
      if (status === 0) next.error(new ProgressEvent('error'));
      else if (status === -1) next.flush({ ...page(), period: { ...period, scope: 'all' } });
      else if (status === 200) next.flush(page([]));
      else error(next, status);
      await stable(f);
      expect(f.componentInstance.state()).toBe(
        status === 200
          ? 'empty'
          : status === -1
            ? 'unknown'
            : status === 403 || status === 404
              ? 'denied'
              : status === 409
                ? 'conflict'
                : 'error',
      );
      expect(f.componentInstance.rows()).toEqual([]);
      expect(f.componentInstance.next()).toBeNull();
      f.componentInstance.nextPage();
      http.expectNone('/api/v1/academic-view');
    }
    submit(f);
    const restarted = request();
    expect(restarted.request.params.has('page[after]')).toBeFalse();
    restarted.flush(page());
    f.destroy();
  });

  it('AC-FR-012-04 filter and context changes cancel real pending transport and clear former rows/cursor', async () => {
    const f = await create();
    submit(f);
    const initial = request();
    await dates(f, '2026-10-06');
    expect(initial.cancelled).toBeTrue();
    expect(f.componentInstance.rows()).toEqual([]);
    submit(f);
    const changed = request();
    expect(changed.request.params.get('dateFrom')).toBe('2026-10-06');
    session('student', id(98));
    expect(changed.cancelled).toBeTrue();
    await stable(f);
    expect(f.componentInstance.rows()).toEqual([]);
    expect(f.componentInstance.next()).toBeNull();
    expect(f.componentInstance.form.controls.dateFrom.value).toBe('');
    expect(f.componentInstance.form.controls.dateTo.value).toBe('');
    expect(f.nativeElement.textContent).toContain(id(98));
    expect(f.nativeElement.textContent).not.toContain(id(99));
    f.destroy();
  });

  it('AC-FR-012-04 refresh failure expires real session, cancels state and never turns expired access into empty', async () => {
    const f = await create();
    submit(f);
    request().flush(page([row()], 'next'));
    f.componentInstance.nextPage();
    error(request('next'), 401);
    const refresh = http.expectOne('/api/v1/auth/sessions/refresh');
    expect(refresh.request.method).toBe('POST');
    expect(refresh.request.withCredentials).toBeTrue();
    error(refresh, 401);
    await stable(f);
    expect(auth.context()).toBeNull();
    expect(f.componentInstance.rows()).toEqual([]);
    expect(f.componentInstance.next()).toBeNull();
    expect(f.componentInstance.state()).toBe('expired');
    expect(f.nativeElement.querySelector('form')).toBeNull();
    f.destroy();
  });

  it('AC-FR-012-04 rejects invalid dates locally and permits single-day civil query', async () => {
    const f = await create();
    for (const [from, to] of [
      ['', period.dateTo],
      ['2026-02-30', period.dateTo],
      ['2026-10-13', period.dateTo],
    ]) {
      // Direct assignment reaches impossible civil values that the browser date input normalizes to empty.
      f.componentInstance.form.setValue({ dateFrom: from, dateTo: to });
      submit(f);
      expect(f.componentInstance.state()).toBe('invalid');
      http.expectNone('/api/v1/academic-view');
    }
    await dates(f, period.dateFrom, period.dateFrom);
    submit(f);
    const single = request();
    expect(single.request.params.get('dateTo')).toBe(period.dateFrom);
    single.flush({
      ...page(),
      period: { dateFrom: period.dateFrom, dateTo: period.dateFrom, scope: 'attendance-only' },
    });
    await stable(f);
    expect(f.componentInstance.state()).toBe('result');
    f.destroy();
  });

  it('R1.3 AC-002: pagina a presença no mesmo dia e mantém a nota vigente ao mudar o período', async () => {
    const f = await create();
    const shared = row();
    const once = { dateFrom: period.dateFrom, dateTo: period.dateFrom, scope: 'attendance-only' };
    const later = { dateFrom: '2026-10-06', dateTo: '2026-10-06', scope: 'attendance-only' };
    await dates(f, once.dateFrom, once.dateTo);
    submit(f);
    const first = request();
    expect(first.request.params.get('dateTo')).toBe(once.dateFrom);
    first.flush({ ...page([shared], 'period-cursor'), period: once });
    await stable(f);
    f.componentInstance.nextPage();
    const next = request('period-cursor');
    expect(next.request.params.get('dateFrom')).toBe(once.dateFrom);
    expect(next.request.params.get('dateTo')).toBe(once.dateTo);
    next.flush({ ...page([row(2)]), period: once });
    await stable(f);
    expect(f.componentInstance.rows()[0].rowId).toBe(row(2).rowId);

    await dates(f, later.dateFrom, later.dateTo);
    expect(f.componentInstance.next()).toBeNull();
    submit(f);
    const changed = request();
    expect(changed.request.params.get('dateFrom')).toBe(later.dateFrom);
    changed.flush({
      ...page([{ ...shared, attendance: { occurrenceCount: 0, presentCount: 0 } }]),
      period: later,
    });
    await stable(f);
    const current = f.componentInstance.rows()[0];
    expect(current.evaluation).toEqual(shared.evaluation);
    expect(current.grade).toEqual(shared.grade);
    expect(current.attendance).toEqual({ occurrenceCount: 0, presentCount: 0 });
  });

  it('AC-FR-012-01/04 integrates lazy route, session guard and sidebar for readers and denies collaborator without API request', async () => {
    const harness = await RouterTestingHarness.create();
    for (const role of ['master', 'administrator', 'teacher', 'student', 'worker'] as const) {
      session(role);
      await TestBed.inject(Router).navigateByUrl('/consulta-academica');
      harness.detectChanges();
      const root = harness.routeNativeElement!;
      expect(root.querySelector('app-academic-view')).not.toBeNull();
      expect(root.querySelector('[href="/consulta-academica"]') !== null).toBe(role !== 'worker');
      expect(root.querySelector('form') !== null).toBe(role !== 'worker');
      for (const destination of [
        'profile',
        ...(role === 'worker'
          ? []
          : ['academic-records', 'schedules', 'lessons', 'academic-structure']),
      ]) {
        expect(root.querySelector(`[href="/${destination}"]`)).not.toBeNull();
      }
      http.expectNone('/api/v1/academic-view');
    }
  });

  // REGRESSION: runtime mapper must reject malformed identity/presence before showing success.
  it('AC-FR-012-04 rejects malformed UUIDs and impossible presence without student over real HTTP', async () => {
    const f = await create();
    for (const data of [
      { ...row(), lesson: { ...row().lesson, id: 'not-a-uuid' } },
      { ...row(), student: { id: 'student', displayName: 'Aluno' } },
      { ...row(), evaluation: { id: 'evaluation', type: 'Prova', maxScore: 10 } },
      { ...row(), grade: { id: 'grade', score: 0 } },
      {
        ...row(),
        lesson: {
          ...row().lesson,
          meetings: [{ id: 'meeting', weekday: 'monday', startTime: '08:00' }],
        },
      },
      { ...row(), student: null, grade: null, attendance: { occurrenceCount: 1, presentCount: 1 } },
    ]) {
      submit(f);
      request().flush(page([data]));
      await stable(f);
      expect(f.componentInstance.state()).toBe('unknown');
      expect(f.componentInstance.rows()).toEqual([]);
    }
    f.destroy();
  });

  const journeysPath = '/api/v1/academic/journeys';
  const choice = (index: number) => ({
    id: id(index),
    studentId: id(90),
    enteredOn: '2026-02-10',
    currentOrdinal: 2,
  });
  const responsePage = <T>(data: T[], next: string | null = null) => ({
    data,
    page: { next },
  });
  function action(f: ComponentFixture<AcademicViewComponent>, label: string) {
    const root = f.nativeElement as HTMLElement;
    const button = [...root.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
    expect(button).toBeDefined();
    button?.click();
    f.detectChanges();
  }
  function chooseJourney(f: ComponentFixture<AcademicViewComponent>, index: number) {
    const root = f.nativeElement as HTMLElement;
    const select = root.querySelector<HTMLSelectElement>('select[name="academicResultJourney"]')!;
    select.value = id(index);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    f.detectChanges();
  }
  function scopedRequest(path: string, cursor?: string) {
    const request = http.expectOne((query) => query.url === path);
    expect(request.request.method).toBe('GET');
    expect(request.request.params.get('page[size]')).toBe('25');
    expect(request.request.params.get('page[after]')).toBe(cursor ?? null);
    expect(request.request.headers.get('Authorization')).toBe('Bearer synthetic-access');
    return request;
  }
  const result = (journeyId: string, obligationId: string) => ({
    journeyId,
    obligationId,
    attemptId: id(812),
    sourceKind: 'local',
    ceiling: '100.00',
    currentFinal: '0.00',
    regularFinal: '0.00',
    gradePercent: '0.00',
    attendancePercent: '85.00',
    attendanceStatus: 'calculated',
    status: 'failed',
  });

  const selectedPath = journeysPath + '/' + id(810);
  const tag = 'scope-' + 'f'.repeat(64);
  const labels = [
    { id: id(820), subjectName: 'História', ordinal: 1 },
    { id: id(821), subjectName: 'Química', ordinal: 1 },
  ];

  function fulfillmentResponse(
    journeyId: string,
    scope: 'journey' | 'own_journey' | 'authorized_obligations',
    version = 5,
    status: 'pending' | 'unfulfilled' | 'fulfilled' = 'unfulfilled',
  ) {
    const obligations = [
      { obligationId: id(820), status: scope === 'authorized_obligations' ? 'unfulfilled' : 'fulfilled' },
      ...(scope === 'authorized_obligations' ? [] : [{ obligationId: id(821), status: status === 'fulfilled' ? 'fulfilled' : status === 'unfulfilled' ? 'unfulfilled' : 'pending' }]),
    ];
    const base = {
      scope,
      journeyId,
      periods: [{
        ordinal: 1, status, obligations,
        obligationCount: obligations.length,
        fulfilledCount: obligations.filter(item => item.status === 'fulfilled').length,
      }],
    };
    return scope === 'journey' ? {
      data: { ...base, id: journeyId, version, status, conclusionState: 'pending_verification' },
      meta: { version },
    } : {
      data: scope === 'own_journey' ? { ...base, status } : base,
      meta: { projectionTag: tag },
    };
  }

  async function selected(
    scope: 'journey' | 'own_journey' | 'authorized_obligations' = 'journey',
    status: 'pending' | 'unfulfilled' | 'fulfilled' = 'unfulfilled',
  ) {
    const f = await create();
    action(f, 'Consultar percursos');
    scopedRequest(journeysPath).flush(responsePage([choice(810)]));
    await stable(f);
    chooseJourney(f, 810);
    scopedRequest(selectedPath + '/results').flush(responsePage([result(id(810), id(820))]));
    scopedRequest(selectedPath + '/obligations').flush(responsePage([labels[0]], scope === 'authorized_obligations' ? null : 'other-label'));
    if (scope !== 'authorized_obligations') {
      scopedRequest(selectedPath + '/obligations', 'other-label').flush(responsePage([labels[1]]));
    }
    http.expectOne(selectedPath + '/fulfillment').flush(fulfillmentResponse(id(810), scope, 5, status));
    await stable(f);
    return f;
  }

  it('R1.3 AC-002: resolves the destination obligation and follows result pages without showing another obligation', async () => {
    session('student');
    const harness = await RouterTestingHarness.create();
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/consulta-academica?journeyId=' + id(810) + '&obligationId=' + id(821));
    harness.detectChanges();
    const root = harness.routeNativeElement!;
    expect(root.textContent).toContain('Consultando a obrigação do percurso');
    scopedRequest(selectedPath + '/obligations').flush(responsePage(labels));
    const first = scopedRequest(selectedPath + '/results');
    expect(first.request.params.has('attemptId')).toBeFalse();
    http.expectOne(selectedPath + '/fulfillment').flush(fulfillmentResponse(id(810), 'own_journey'));
    harness.detectChanges();
    expect(root.textContent).toContain('Obrigação selecionada · Química · Ordinal 1');
    expect(root.textContent).not.toContain('História');

    first.flush(responsePage([result(id(810), id(820))], 'expected-scope +/='));
    scopedRequest(selectedPath + '/results', 'expected-scope +/=').flush(responsePage([{
      ...result(id(810), id(821)),
      sourceKind: 'partial_entry',
      currentFinal: '70.00',
      regularFinal: '70.00',
      gradePercent: '70.00',
      attendancePercent: null,
      attendanceStatus: 'not_assessable',
      presentCount: 0,
      realizedCount: 0,
      status: 'pending',
    }]));
    harness.detectChanges();
    expect(root.textContent).toContain('70.00 / 100.00');
    expect(root.textContent).toContain('Não apurável');
    expect(root.textContent).not.toContain('História');
    expect(root.textContent).not.toContain('Conferir validade');
    http.expectNone(journeysPath);
  });

  for (const status of [403, 404]) {
    it('R1.3 AC-003 reports history access loss on the selected obligation: ' + status, async () => {
      const harness = await RouterTestingHarness.create();
      await TestBed.inject(Router).navigateByUrl(
        '/consulta-academica?journeyId=' + id(810) + '&obligationId=' + id(821),
      );
      harness.detectChanges();
      const root = harness.routeNativeElement!;
      scopedRequest(selectedPath + '/obligations').flush(responsePage(labels));
      scopedRequest(selectedPath + '/results').flush(responsePage([result(id(810), id(821))]));
      http.expectOne(selectedPath + '/fulfillment').flush(fulfillmentResponse(id(810), 'journey'));
      harness.detectChanges();
      expect(root.textContent).toContain('Obrigação selecionada · Química');

      const history = root.querySelector<HTMLDetailsElement>('.conclusion-history')!;
      history.open = true;
      history.querySelector<HTMLButtonElement>('button')!.click();
      scopedRequest(selectedPath + '/conclusions').flush(
        { error: { code: status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', message: 'Acesso retirado.' } },
        { status, statusText: 'Unavailable' },
      );
      harness.detectChanges();

      expect(root.textContent).toContain('Obrigação indisponível no contexto atual.');
      expect(root.textContent).not.toContain('Obrigação selecionada');
      expect(root.textContent).not.toContain('Química');
      expect(root.querySelector('.conclusion-history')).toBeNull();
      http.expectNone(req => req.method !== 'GET');
    });
  }

  for (const invalidation of ['history-refused', 'before-return', 'during-list', 'during-detail'] as const) {
    it('REGRESSION R14-EGM-08 / AC-003: drops the Grades origin after invalidation ' + invalidation, async () => {
      const router = TestBed.inject(Router);
      router.setUpLocationChangeListener();
      const harness = await RouterTestingHarness.create('/schedules');
      const location = TestBed.inject(Location);
      const journey = {
        ...choice(810), curriculumId: id(815), baseDate: '2026-02-10', baseOrdinal: 1,
        status: 'ongoing', version: 5, policyId: id(816),
      };
      const obligations = labels.map(label => ({ ...label, subjectId: id(817), gradeCeiling: '100' }));
      const triggerSelector = '[data-grade-obligation="' + id(821) + '"]';
      const root = () => harness.routeNativeElement!;
      async function settle() {
        await harness.fixture.whenStable();
        harness.detectChanges();
      }
      function gradesLists() {
        for (const path of ['schedules', 'curricula', 'subjects', 'lessons', 'profiles/student', 'memberships']) {
          http.expectOne(request => request.url === '/api/v1/' + path, 'Grades: ' + path).flush(responsePage([]));
        }
      }
      function journeyLists() {
        http.expectOne(request => request.url === journeysPath, 'Grades: lista de percursos').flush(responsePage([journey]));
        http.expectOne(request => request.url === '/api/v1/academic/curriculum-options').flush(responsePage([]));
      }
      function gradesJourney() {
        http.expectOne(selectedPath).flush({ data: journey, meta: { version: journey.version } });
        http.expectOne(request => request.url === selectedPath + '/obligations').flush(responsePage(obligations));
        for (const path of ['/api/v1/academic/attempts', selectedPath + '/adjustments']) {
          http.expectOne(request => request.url === path, 'Grades: ' + path).flush(responsePage([]));
        }
      }
      function click(label: string) {
        const button = [...root().querySelectorAll('button')].find(item => item.textContent?.trim() === label);
        expect(button).withContext(label).toBeDefined();
        button?.click();
        harness.detectChanges();
      }
      function consultation() {
        scopedRequest(selectedPath + '/obligations').flush(responsePage(obligations));
        scopedRequest(selectedPath + '/results').flush(responsePage([result(journey.id, id(821))]));
        http.expectOne(selectedPath + '/fulfillment').flush(fulfillmentResponse(journey.id, 'journey'));
        harness.detectChanges();
      }
      const navigation = () => firstValueFrom(router.events.pipe(filter(event => event instanceof NavigationEnd)));

      gradesLists();
      await settle();
      click('Consultar percursos');
      journeyLists();
      await settle();
      const select = root().querySelector<HTMLSelectElement>('select[aria-label="Percurso"]')!;
      select.value = journey.id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      gradesJourney();
      await settle();
      const trigger = root().querySelector<HTMLButtonElement>(triggerSelector)!;
      trigger.closest('details')!.open = true;
      const opened = navigation();
      trigger.click();
      await opened;
      consultation();
      expect(root().textContent).toContain('Obrigação selecionada · Química');
      root().querySelector<HTMLDetailsElement>('.conclusion-history')!.open = true;
      click('Consultar histórico');
      const history = scopedRequest(selectedPath + '/conclusions');

      if (invalidation === 'before-return') {
        session('administrator', id(98));
        expect(history.cancelled).toBeTrue();
        await settle();
        const replay = http.match(request => request.url === selectedPath + '/obligations');
        expect(replay.length).withContext('A nova escola deve iniciar uma consulta própria').toBe(0);
        for (const request of replay) {
          request.flush(responsePage(obligations));
          scopedRequest(selectedPath + '/results').flush(responsePage([result(journey.id, id(821))]));
          http.expectOne(selectedPath + '/fulfillment').flush(fulfillmentResponse(journey.id, 'journey'));
        }
        await settle();
        expect(root().textContent).not.toContain('Obrigação selecionada');
      } else if (invalidation === 'history-refused') {
        error(history, 403);
        await settle();
        expect(root().textContent).toContain('Obrigação indisponível');
        expect(root().querySelector('.conclusion-history')).toBeNull();
      } else {
        history.flush(responsePage([]));
      }

      const returned = navigation();
      location.back();
      await returned;
      harness.detectChanges();
      expect(router.url).toBe('/schedules');
      gradesLists();
      if (invalidation === 'during-list' || invalidation === 'during-detail') {
        const pendingList = http.expectOne(request => request.url === journeysPath);
        const pendingOptions = http.expectOne(request => request.url === '/api/v1/academic/curriculum-options');
        let interrupted = [pendingList, pendingOptions];
        if (invalidation === 'during-detail') {
          pendingList.flush(responsePage([journey]));
          pendingOptions.flush(responsePage([]));
          await settle();
          interrupted = [
            http.expectOne(selectedPath),
            http.expectOne(request => request.url === selectedPath + '/obligations'),
            http.expectOne(request => request.url === '/api/v1/academic/attempts'),
            http.expectOne(request => request.url === selectedPath + '/adjustments'),
          ];
        }
        session('administrator', id(98));
        expect(interrupted.every(request => request.cancelled)).toBeTrue();
      } else {
        http.expectNone(request => request.url === journeysPath);
      }
      await settle();
      expect(root().querySelector(triggerSelector)).toBeNull();
      expect(document.activeElement).toBe(root().querySelector('[data-schedules-title]'));

      // A mesma obrigação pode ser consultada por uma seleção nova e autorizada.
      click('Consultar percursos');
      journeyLists();
      await settle();
      const currentSelect = root().querySelector<HTMLSelectElement>('select[aria-label="Percurso"]')!;
      currentSelect.value = journey.id;
      currentSelect.dispatchEvent(new Event('change', { bubbles: true }));
      gradesJourney();
      await settle();
      expect(root().querySelector(triggerSelector)).not.toBeNull();
      expect(document.activeElement).not.toBe(root().querySelector(triggerSelector));
    });
  }

  it('R1.3 AC-002: clears an inaccessible pair and ignores previous reads as route or context changes', async () => {
    session('student');
    const harness = await RouterTestingHarness.create();
    const router = TestBed.inject(Router);
    const entry = (journey: number, obligation: number) =>
      '/consulta-academica?journeyId=' + id(journey) + '&obligationId=' + id(obligation);
    await router.navigateByUrl(entry(810, 820));
    harness.detectChanges();
    const previous = scopedRequest(selectedPath + '/obligations');
    await router.navigateByUrl(entry(811, 820));
    harness.detectChanges();
    expect(previous.cancelled).toBeTrue();
    const path = journeysPath + '/' + id(811);
    const beforeContext = scopedRequest(path + '/obligations');
    session('student', id(92));
    expect(beforeContext.cancelled).toBeTrue();
    await Promise.resolve();
    scopedRequest(path + '/obligations').flush(responsePage([{ id: id(822), subjectName: 'Mesmo nome em outro percurso', ordinal: 1 }]));
    harness.detectChanges();
    expect(harness.routeNativeElement!.textContent).toContain('Obrigação indisponível');
    expect(harness.routeNativeElement!.textContent).not.toContain('Mesmo nome');
    http.expectNone(path + '/results');

    await router.navigateByUrl('/consulta-academica?journeyId=' + id(810));
    harness.detectChanges();
    expect(harness.routeNativeElement!.textContent).toContain('Obrigação indisponível');
    http.expectNone(selectedPath + '/obligations');

    await router.navigateByUrl('/consulta-academica');
    harness.detectChanges();
    expect(harness.routeNativeElement!.textContent).toContain('Consultar percursos');
    expect(harness.routeNativeElement!.textContent).not.toContain('Obrigação indisponível');
    http.expectNone(journeysPath);
  });

  async function confirmDecisionReads(
    f: ComponentFixture<AcademicViewComponent>,
    version = 5,
    status: 'pending' | 'unfulfilled' | 'fulfilled' = 'unfulfilled',
  ) {
    http.expectOne(selectedPath + '/fulfillment').flush(fulfillmentResponse(id(810), 'journey', version, status));
    scopedRequest(selectedPath + '/obligations').flush(responsePage(labels));
    await stable(f);
  }

  function submitDecision(f: ComponentFixture<AcademicViewComponent>) {
    const form = (f.nativeElement as HTMLElement).querySelector('#academic-conclusion-form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    f.detectChanges();
  }

  function decisionReceipt(f: ComponentFixture<AcademicViewComponent>, key: string) {
    action(f, 'Consultar recibo');
    const receipt = http.expectOne(query => query.url === '/api/v1/operation-receipts');
    expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
    expect(receipt.request.params.get('method')).toBe('POST');
    expect(receipt.request.params.get('path')).toBe(selectedPath + '/conclusions');
    return receipt;
  }

  it('PRD AC-R12-016: associa por ID, preserva o final zero, permite obrigação pendente sem resultado e restringe validade', async () => {
    for (const [role, scope] of [
      ['administrator', 'journey'], ['student', 'own_journey'], ['teacher', 'authorized_obligations'],
    ] as const) {
      session(role);
      const f = await selected(scope, role === 'teacher' ? 'unfulfilled' : 'pending');
      const root = f.nativeElement as HTMLElement;
      expect(root.textContent).toContain('0.00 / 100.00');
      expect(root.textContent).toContain('Reprovado');
      const table = root.querySelector('.fulfillment')!;
      expect(table.textContent).toContain('História');
      if (role !== 'teacher') {
        expect(table.textContent).toContain('Cumprimento do percurso');
        expect(table.textContent).toContain('Química');
        expect(table.textContent).toContain('Pendente');
      } else {
        expect(table.textContent).not.toContain('Cumprimento do percurso');
        expect(table.textContent).not.toContain('Química');
      }
      expect(table.textContent?.includes('Validade global')).toBe(role === 'administrator');
      expect(table.textContent?.includes('Conferir validade com motivo')).toBe(role === 'administrator');
      http.expectNone(selectedPath + '/conclusions');
      f.destroy();
    }
  });

  it('refreshes the fulfillment projection and labels together on retry', async () => {
    const f = await selected();
    const model = f.componentInstance;
    model.loadFulfillment();
    const cancelledLabels = scopedRequest(selectedPath + '/obligations');
    error(http.expectOne(selectedPath + '/fulfillment'), 500);
    await stable(f);
    expect(cancelledLabels.cancelled).toBeTrue();
    expect(model.fulfillmentNotice().state).toBe('error');

    action(f, 'Consultar cumprimento novamente');
    const refreshed = fulfillmentResponse(id(810), 'journey', 6);
    http.expectOne(selectedPath + '/fulfillment').flush(refreshed);
    await stable(f);
    expect(model.fulfillmentNotice().state).toBe('loading');
    scopedRequest(selectedPath + '/obligations').flush(responsePage([
      labels[0], { ...labels[1], subjectName: 'Química atualizada' },
    ]));
    await stable(f);
    expect(model.fulfillmentNotice().state).toBe('ready');
    expect(f.nativeElement.querySelector('.fulfillment').textContent).toContain('Química atualizada');
  });

  it('PRD AC-R12-016 e D-073: refaz a conferência após 409 e resolve o envio pelo recibo original', async () => {
    const f = await selected();
    const model = f.componentInstance;
    const root = f.nativeElement as HTMLElement;
    const history = root.querySelector<HTMLDetailsElement>('.conclusion-history')!;
    history.open = true;
    expect(history.querySelector('button')?.getAttribute('matButton')).toBe('outlined');
    action(f, 'Consultar histórico');
    const outdatedHistory = scopedRequest(selectedPath + '/conclusions');
    expect(root.querySelector('app-academic-conclusion-history > button')?.getAttribute('matButton'))
      .toBe('filled');
    action(f, 'Conferir validade com motivo');
    await stable(f);
    expect(model.decisionForm.controls.state.value).toBe('');
    expect(model.decisionNotice().state).toBe('loading');
    http.expectOne(selectedPath + '/fulfillment').flush(fulfillmentResponse(id(810), 'journey'));
    scopedRequest(selectedPath + '/obligations').flush(responsePage([labels[0]], 'refresh-label'));
    await stable(f);
    expect(root.querySelector<HTMLFieldSetElement>('#academic-conclusion-form fieldset')?.disabled).toBeTrue();
    submitDecision(f);
    http.expectNone(selectedPath + '/conclusions');
    scopedRequest(selectedPath + '/obligations', 'refresh-label').flush(responsePage([labels[1]]));
    await stable(f);
    expect(root.querySelector('dialog[open]')?.textContent).toContain('Química');
    expect(document.activeElement).toBe(root.querySelector('#academic-conclusion-state'));
    expect(root.querySelector<HTMLDialogElement>('dialog[open]')).not.toBeNull();
    model.decisionForm.setValue({ state: 'valid', reason: '  Conferência de critérios  ' });
    const save = root.querySelector<HTMLButtonElement>('button[form="academic-conclusion-form"]')!;
    expect(save.getAttribute('matButton')).toBe('filled');
    expect(save.form?.id).toBe('academic-conclusion-form');
    save.click();
    f.detectChanges();
    const invalid = http.expectOne(selectedPath + '/conclusions');
    expect(invalid.request.headers.get('If-Match')).toBe('"5"');
    const firstKey = invalid.request.headers.get('Idempotency-Key');
    error(invalid, 422);
    await stable(f);
    expect(model.decisionForm.controls.reason.value).toContain('Conferência');
    model.decisionForm.controls.state.setValue('invalid');
    submitDecision(f);
    const stale = http.expectOne(selectedPath + '/conclusions');
    expect(stale.request.headers.get('Idempotency-Key')).not.toBe(firstKey);
    expect(stale.request.body).toEqual({ state: 'invalid', reason: 'Conferência de critérios' });
    error(stale, 409);
    await stable(f);
    action(f, 'Consultar apuração atual');
    const newLabel = { ...labels[1], id: id(822), subjectName: 'Física' };
    const refreshed = fulfillmentResponse(id(810), 'journey', 6);
    refreshed.data.periods[0].obligations[1].obligationId = newLabel.id;
    http.expectOne(selectedPath + '/fulfillment').flush(refreshed);
    scopedRequest(selectedPath + '/obligations').flush(responsePage(labels));
    await stable(f);
    expect(model.decisionNotice().state).toBe('conflict');
    expect(model.decisionForm.controls.reason.value).toContain('Conferência');
    submitDecision(f);
    http.expectNone(selectedPath + '/conclusions');

    action(f, 'Consultar apuração atual');
    http.expectOne(selectedPath + '/fulfillment').flush(refreshed);
    scopedRequest(selectedPath + '/obligations').flush(responsePage([labels[0], { ...newLabel, ordinal: 2 }]));
    await stable(f);
    expect(model.decisionNotice().state).toBe('conflict');
    expect(model.decisionForm.controls.reason.value).toContain('Conferência');
    submitDecision(f);
    http.expectNone(selectedPath + '/conclusions');

    action(f, 'Consultar apuração atual');
    http.expectOne(selectedPath + '/fulfillment').flush(refreshed);
    scopedRequest(selectedPath + '/obligations').flush(responsePage([labels[0], newLabel]));
    await stable(f);
    expect(root.querySelector('dialog[open]')?.textContent).toContain('Física');
    expect(root.textContent).toContain('Confira os dados antes de confirmar');
    http.expectNone(selectedPath + '/conclusions');
    submitDecision(f);
    const changed = http.expectOne(selectedPath + '/conclusions');
    const key = changed.request.headers.get('Idempotency-Key')!;
    expect(key).not.toBe(stale.request.headers.get('Idempotency-Key')!);
    expect(changed.request.headers.get('If-Match')).toBe('"6"');
    changed.flush({
      data: {
        id: id(851), journeyId: id(810), actorId: id(90), version: 2, state: 'invalid',
        reason: 'Conferência de critérios', recordedAt: 'data inválida',
      },
      meta: { version: 7 },
    }, { status: 201, statusText: 'Created', headers: { ETag: '"7"' } });
    await stable(f);
    expect(model.decisionNotice().state).toBe('unknown');
    root.querySelector('dialog[open]')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    await stable(f);
    expect(root.querySelector('dialog[open]')).toBeNull();
    action(f, 'Retomar conferência');
    await stable(f);

    const committed = {
      receiptId: id(850), operationId: 'confirmAcademicConclusion', state: 'committed',
      committedAt: '2026-11-28T12:00:00Z', expiresAt: '2026-11-29T12:00:00Z',
      resourceIds: [id(810), id(851)],
      result: {
        id: id(851), journeyId: id(810), actorId: id(90), version: 2, state: 'invalid' as const,
        reason: 'Conferência de critérios', recordedAt: '2026-11-28T12:00:00Z',
      },
    };
    decisionReceipt(f, key).flush({
      data: { ...committed, resourceIds: [id(810), id(852)] },
      meta: { version: 1 },
    });
    await stable(f);
    expect(model.decisionNotice().state).toBe('unknown');
    expect(model.decisionPending()?.command.key).toBe(key);
    decisionReceipt(f, key).flush({ data: committed, meta: { version: 1 } });
    await stable(f);
    const staleLabels = scopedRequest(selectedPath + '/obligations');
    error(http.expectOne(selectedPath + '/fulfillment'), 503);
    expect(staleLabels.cancelled).toBeTrue();
    await stable(f);
    expect(model.decisionNotice().message).toContain('A atualização dos dados vigentes segue pendente');
    expect(model.decisionSnapshot()?.version).toBe(6);
    expect(model.decisionPending()?.command.key).toBe(key);
    expect(document.activeElement?.textContent?.trim()).toBe('Atualizar dados vigentes');
    submitDecision(f);
    http.expectNone(selectedPath + '/conclusions');

    action(f, 'Atualizar dados vigentes');
    http.expectOne(selectedPath + '/fulfillment').flush(fulfillmentResponse(id(810), 'journey', 6));
    scopedRequest(selectedPath + '/obligations').flush(responsePage([labels[0], newLabel]));
    await stable(f);
    expect(model.decisionNotice().state).toBe('unknown');
    expect(model.decisionSnapshot()?.version).toBe(6);

    action(f, 'Atualizar dados vigentes');
    const latest = fulfillmentResponse(id(810), 'journey', 8, 'fulfilled');
    http.expectOne(selectedPath + '/fulfillment').flush({
      ...latest,
      data: { ...latest.data, conclusionState: 'valid' },
    });
    scopedRequest(selectedPath + '/obligations').flush(responsePage(labels));
    await stable(f);
    const decision = root.querySelector('dialog[open]')?.textContent;
    expect(decision).toContain('Decisão confirmada pelo recibo. Decisão registrada nessa operação: Inválida.');
    expect(decision).toContain('Validade da apuração exibida · Válida');
    expect(model.decisionSnapshot()?.version).toBe(8);
    expect(model.decisionPending()).toBeNull();
    expect(outdatedHistory.cancelled).toBeTrue();
    scopedRequest(selectedPath + '/conclusions').flush(responsePage([committed.result]));
    await stable(f);
    expect(model.conclusionHistory()[0]).toEqual(committed.result);
    http.expectNone('/api/v1/operation-receipts');
    root.querySelector<HTMLButtonElement>('dialog[open] .close-button')!.click();
    await stable(f);
    expect(root.querySelector('dialog[open]')).toBeNull();
    http.expectNone(selectedPath + '/conclusions');
  });

  it('R1.3 AC-003: recibo pendente ou indisponível não libera reenvio mesmo com versão igual', async () => {
    const f = await selected();
    const model = f.componentInstance;
    action(f, 'Conferir validade com motivo');
    await confirmDecisionReads(f);
    model.decisionForm.setValue({ state: 'invalid', reason: 'Revisão administrativa' });
    submitDecision(f);
    const sent = http.expectOne(selectedPath + '/conclusions');
    const key = sent.request.headers.get('Idempotency-Key')!;
    const pendingMessage = { error: { code: 'OPERATION_PENDING', message: 'Em andamento.', requestId: id(500) } };
    sent.flush(pendingMessage, { status: 409, statusText: 'Conflict' });
    await stable(f);
    expect(model.decisionNotice().state).toBe('unknown');
    expect(document.activeElement?.textContent?.trim()).toBe('Consultar recibo');
    decisionReceipt(f, key).flush(pendingMessage, { status: 409, statusText: 'Conflict' });
    await stable(f);
    expect(model.decisionNotice().state).toBe('unknown');
    const unavailable = decisionReceipt(f, key);
    unavailable.flush(
      { error: { code: 'RECEIPT_UNAVAILABLE', message: 'Recibo indisponível.', requestId: id(500) } },
      { status: 404, statusText: 'Not Found' },
    );
    await stable(f);
    http.expectOne(selectedPath + '/fulfillment').flush(fulfillmentResponse(id(810), 'journey', 5));
    await stable(f);
    expect(model.decisionNotice().message).toContain('A versão da apuração permanece igual');
    expect(model.decisionNotice().state).toBe('unknown');
    expect(model.decisionPending()?.command.key).toBe(key);
    expect(model.decisionForm.getRawValue()).toEqual({ state: 'invalid', reason: 'Revisão administrativa' });
    expect(f.nativeElement.textContent).not.toContain('Não aplicado');
    submitDecision(f);
    http.expectNone(selectedPath + '/conclusions');
  });

  it('R1.3 AC-003: perde a autoridade depois do recibo e remove editor, decisão e projeção local', async () => {
    const f = await selected('journey', 'fulfilled');
    const model = f.componentInstance;
    const root = f.nativeElement as HTMLElement;
    action(f, 'Conferir validade com motivo');
    await confirmDecisionReads(f, 5, 'fulfilled');
    model.decisionForm.setValue({ state: 'valid', reason: 'Confirmação anterior' });
    submitDecision(f);
    const sent = http.expectOne(selectedPath + '/conclusions');
    const key = sent.request.headers.get('Idempotency-Key')!;
    sent.error(new ProgressEvent('network'));
    await stable(f);
    decisionReceipt(f, key).flush({
      data: {
        receiptId: id(851), operationId: 'confirmAcademicConclusion', state: 'committed',
        committedAt: '2026-11-28T12:00:00Z', expiresAt: '2026-11-29T12:00:00Z',
        resourceIds: [id(810), id(852)],
        result: {
          id: id(852), journeyId: id(810), actorId: id(90), version: 1, state: 'valid',
          reason: 'Confirmação anterior', recordedAt: '2026-11-28T12:00:00Z',
        },
      },
      meta: { version: 1 },
    });
    await stable(f);
    const pendingLabels = scopedRequest(selectedPath + '/obligations');
    error(http.expectOne(selectedPath + '/fulfillment'), 403);
    await stable(f);
    expect(pendingLabels.cancelled).toBeTrue();
    expect(auth.context()?.role).toBe('master');
    expect(model.selectedJourney()).toBe('');
    expect(model.fulfillment()).toBeNull();
    expect(model.conclusionHistory()).toEqual([]);
    expect(model.decisionPending()).toBeNull();
    expect(model.decisionForm.controls.reason.value).toBe('');
    expect(root.querySelector('dialog[open]')).toBeNull();
    expect(root.textContent).toContain('Consulta indisponível no contexto atual.');
    expect(root.textContent).not.toContain('Confirmação anterior');
  });

  it('EDGE CASES: apuração incompleta mantém as duas decisões sem publicação', async () => {
    const f = await selected('journey', 'pending');
    action(f, 'Conferir validade com motivo');
    await confirmDecisionReads(f, 5, 'pending');
    for (const state of ['valid', 'invalid'] as const) {
      f.componentInstance.decisionForm.setValue({ state, reason: 'Conferência administrativa' });
      submitDecision(f);
      expect(f.nativeElement.textContent).toContain('Conclua a apuração');
      http.expectNone(selectedPath + '/conclusions');
    }
  });

  // PRD — authorized origins, result and attendance per journey; the legacy query stays independent.
  it('reads the chosen journey and paginates academic-only results against authorized subject labels', async () => {
    session('student');
    const f = await create();
    submit(f);
    request().flush(page([row()]));
    await stable(f);

    action(f, 'Consultar percursos');
    scopedRequest(journeysPath).flush(responsePage([choice(810)], 'more-journeys +/='));
    await stable(f);
    action(f, 'Mais percursos');
    scopedRequest(journeysPath, 'more-journeys +/=').flush(responsePage([choice(811)]));
    await stable(f);

    const journeyId = id(811);
    const path = journeysPath + '/' + journeyId;
    chooseJourney(f, 811);
    const initialResults = scopedRequest(path + '/results');
    expect(initialResults.request.params.has('attemptId')).toBeFalse();
    initialResults.flush(
      responsePage([
        result(journeyId, id(820)),
        {
          ...result(journeyId, id(821)),
          sourceKind: 'partial_entry',
          attendancePercent: null,
          attendanceStatus: 'not_assessable',
          presentCount: 0,
          realizedCount: 0,
          recoveryScore: '85.00',
          currentFinal: '75.00',
          status: 'pending',
        },
      ], 'next-results +/='),
    );
    scopedRequest(path + '/obligations').flush(responsePage([
      { id: id(820), subjectName: 'Matemática', ordinal: 1 },
      { id: id(821), subjectName: 'História', ordinal: 2 },
      { id: id(822), subjectName: 'Química', ordinal: 2 },
    ]));
    await stable(f);

    const root = f.nativeElement as HTMLElement;
    const projection = fulfillmentResponse(journeyId, 'own_journey');
    projection.data.periods = [
      {
        ordinal: 1, status: 'fulfilled', obligationCount: 1, fulfilledCount: 1,
        obligations: [{ obligationId: id(820), status: 'fulfilled' }],
      },
      {
        ordinal: 2, status: 'unfulfilled', obligationCount: 2, fulfilledCount: 0,
        obligations: [
          { obligationId: id(821), status: 'unfulfilled' },
          { obligationId: id(822), status: 'pending' },
        ],
      },
    ];
    http.expectOne(path + '/fulfillment').flush(projection);
    await stable(f);
    const table = () => root.querySelector('#journey-result-title')!.parentElement!.querySelector('table')!;
    expect(table().textContent).toContain('Matemática');
    expect(table().textContent).toContain('0.00 / 100.00');
    expect(table().textContent).toContain('Nota de ingresso parcial');
    expect(table().textContent).toContain('85.00');
    expect(table().textContent).toContain('75.00 / 100.00');
    expect(table().textContent).toContain('Não apurável');
    expect(f.componentInstance.rows()[0].rowId).toBe(row().rowId);

    action(f, 'Mais resultados');
    const nextResults = scopedRequest(path + '/results', 'next-results +/=');
    expect(nextResults.request.params.has('attemptId')).toBeFalse();
    nextResults.flush(responsePage([{
      ...result(journeyId, id(822)),
      attemptId: undefined,
      sourceKind: 'full_recognition',
      regularFinal: undefined,
      currentFinal: '81.00',
      gradePercent: '81.00',
      attendancePercent: null,
      attendanceStatus: 'pending',
      status: 'pending',
    }]));
    await stable(f);
    expect(table().textContent).toContain('Reconhecimento integral');
    expect(table().textContent).toContain('81.00 / 100.00');
    expect(table().textContent).toContain('Pendente');
    expect(table().textContent).not.toContain('Não apurável');
    expect(table().textContent).not.toContain('Matemática');
    http.expectNone((query) => query.url.includes('/recognitions'));
    http.expectNone((query) => query.url === path + '/obligations');
  });

  // EDGE CASES — ignore previous scopes and never draw an unrelated result.
  it('cancels old result and label reads on selection and role/school changes', async () => {
    const f = await create();
    action(f, 'Consultar percursos');
    scopedRequest(journeysPath).flush(responsePage([choice(810), choice(811)]));
    await stable(f);

    chooseJourney(f, 810);
    const previous = journeysPath + '/' + id(810);
    const oldResult = scopedRequest(previous + '/results');
    const oldLabels = scopedRequest(previous + '/obligations');
    const oldFulfillment = http.expectOne(previous + '/fulfillment');
    chooseJourney(f, 811);
    expect(oldResult.cancelled).toBeTrue();
    expect(oldLabels.cancelled).toBeTrue();
    expect(oldFulfillment.cancelled).toBeTrue();

    const current = journeysPath + '/' + id(811);
    const currentFulfillment = http.expectOne(current + '/fulfillment');
    scopedRequest(current + '/results').flush(responsePage([result(id(810), id(820))]));
    http.expectOne((query) => query.url === current + '/obligations');
    await stable(f);
    expect(f.componentInstance.results()).toEqual([]);
    expect(f.componentInstance.resultsNotice().state).toBe('unknown');

    action(f, 'Consultar resultados novamente');
    const resultRead = scopedRequest(current + '/results');
    const labelRead = scopedRequest(current + '/obligations');
    session('teacher', id(899));
    await stable(f);
    expect(resultRead.cancelled).toBeTrue();
    expect(labelRead.cancelled).toBeTrue();
    expect(currentFulfillment.cancelled).toBeTrue();
    expect(f.componentInstance.selectedJourney()).toBe('');
    expect(f.componentInstance.journeys()).toEqual([]);
    expect(f.componentInstance.results()).toEqual([]);
    expect(f.componentInstance.resultsNext()).toBeNull();
  });

  it('removes the selected scope when its current results are denied', async () => {
    const f = await create();
    action(f, 'Consultar percursos');
    scopedRequest(journeysPath).flush(responsePage([choice(810)]));
    await stable(f);
    chooseJourney(f, 810);
    const path = journeysPath + '/' + id(810);
    const results = scopedRequest(path + '/results');
    const labels = scopedRequest(path + '/obligations');
    const fulfillment = http.expectOne(path + '/fulfillment');
    error(results, 403);
    await stable(f);

    expect(labels.cancelled).toBeTrue();
    expect(fulfillment.cancelled).toBeTrue();
    expect(f.componentInstance.journeysNotice().state).toBe('denied');
    expect(f.componentInstance.selectedJourney()).toBe('');
    expect(f.componentInstance.results()).toEqual([]);
    expect(f.nativeElement.querySelector('select[name="academicResultJourney"]')).toBeNull();
  });
});
