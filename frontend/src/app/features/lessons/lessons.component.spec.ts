import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of, Subject as Stream, throwError } from 'rxjs';
import { HttpHeaders, HttpResponse, HttpErrorResponse, provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { Router } from '@angular/router';
import { LessonsComponent } from './lessons.component';
import { Lesson, LessonsApi, Envelope } from './lessons-api.service';
import { AcademicApi, Subject } from '../academic-structure';
import { PeopleApi, Profile, Membership } from '../users';
import { AuthService } from '../../core/services/auth.service';
import { ThemeService } from '../../core/services/theme.service';
const lesson: Lesson = {
  id: 'l',
  name: 'Aula',
  durationMinutes: 50,
  semester: 2,
  subjectId: 's',
  teacherId: 't',
  teacher: { id: 't', displayName: 'Professora Ana' },
  students: [
    { id: 'a', displayName: 'Aluno A' },
    { id: 'b', displayName: 'Aluno B' },
  ],
  studentIds: ['a', 'b'],
  meetings: [
    { id: 'm1', weekday: 'monday', startTime: '08:00' },
    { id: 'm2', weekday: 'monday', startTime: '10:00' },
    { id: 'm3', weekday: 'tuesday', startTime: '08:00' },
  ],
  state: 'active',
  version: 1,
};
const subject: Subject = {
  id: 's',
  name: 'Disciplina',
  description: '',
  state: 'active',
  version: 1,
};
const profiles: Profile[] = [
  ['t', 'teacher'],
  ['t2', 'teacher'],
  ['a', 'student'],
  ['b', 'student'],
].map(
  ([id, role]) =>
    ({
      id,
      personId: 'p' + id,
      person: { id: 'p' + id, displayName: 'Pessoa ' + id },
      role,
      state: 'active',
      version: 1,
    }) as Profile,
);
const members = profiles.map(
  (p) => ({ id: 'm' + p.id, personId: p.personId, role: p.role, state: 'active' }) as Membership,
);
const envelope = (data: Lesson): Envelope<Lesson> => ({ data, meta: { version: data.version } });
const patchResponse = (row: Lesson) => new HttpResponse({
  body: envelope(row),
  headers: new HttpHeaders({ ETag: '"' + row.version + '"' }),
});
const failure = (status: number) => throwError(() => new HttpErrorResponse({ status }));
describe('FEAT-005 lessons interface', () => {
  let fixture: ComponentFixture<LessonsComponent>,
    component: LessonsComponent,
    api: jasmine.SpyObj<LessonsApi>,
    academic: jasmine.SpyObj<AcademicApi>,
    people: jasmine.SpyObj<PeopleApi>,
    changes: Stream<void>,
    context: ReturnType<typeof signal<{ organizationId: string; role: string }>>;
  beforeEach(async () => {
    changes = new Stream<void>();
    context = signal({ organizationId: 'A', role: 'master' });
    api = jasmine.createSpyObj<LessonsApi>('lessons', [
      'all',
      'get',
      'create',
      'patch',
      'student',
      'meeting',
      'removeMeeting',
      'deactivate',
      'evaluations',
    ]);
    api.all.and.returnValue(of([lesson]));
    api.get.and.returnValue(of(envelope(lesson)));
    api.create.and.returnValue(of(envelope(lesson)));
    api.patch.and.returnValue(of(patchResponse(lesson)));
    api.student.and.returnValue(of(undefined));
    api.removeMeeting.and.returnValue(of(undefined));
    api.meeting.and.returnValue(of({ data: lesson.meetings[0] }));
    api.deactivate.and.returnValue(of(undefined));
    api.evaluations.and.returnValue(of([]));
    academic = jasmine.createSpyObj<AcademicApi>('academic', ['all', 'offerings']);
    academic.offerings.and.returnValue(of([]));
    academic.all.and.returnValue(of([subject]));
    people = jasmine.createSpyObj<PeopleApi>('people', ['profiles', 'memberships', 'people']);
    people.profiles.and.callFake((role) => of(profiles.filter((x) => x.role === role)));
    people.memberships.and.returnValue(of(members));
    people.people.and.returnValue(of([]));
    await TestBed.configureTestingModule({
      imports: [LessonsComponent],
      providers: [
        provideHttpClient(withXhr()),
        { provide: API_BASE_URL, useValue: 'http://lesson-api.test' },
        { provide: LessonsApi, useValue: api },
        { provide: AcademicApi, useValue: academic },
        { provide: PeopleApi, useValue: people },
        {
          provide: AuthService,
          useValue: {
            context,
            contextChanged: changes,
            logout: () => {
              changes.next();
              return of(true);
            },
          },
        },
        {
          provide: Router,
          useValue: { navigate: jasmine.createSpy().and.resolveTo(true), currentNavigation: signal(null) },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(LessonsComponent);
    component = fixture.componentInstance;
    await component.load();
  });
  async function create() {
    await component.begin('create');
    component.form.setValue({
      name: 'Aula',
      subjectId: 's',
      teacherId: 't',
      durationMinutes: 50,
      semester: '2',
    });
    component.selected = ['a', 'b'];
    component.meetings = lesson.meetings.map((m) => ({
      weekday: m.weekday,
      startTime: m.startTime,
    }));
  }
  it('AC-FR-007-02 restricts workers, students, and teacher directories without widening authority', async () => {
    context.set({ organizationId: 'A', role: 'student' });
    people.profiles.calls.reset();
    await component.load();
    await component.begin('create');
    expect(component.open()).toBeFalse();
    expect(people.profiles).not.toHaveBeenCalled();
    context.set({ organizationId: 'A', role: 'worker' });
    api.all.calls.reset();
    await component.load();
    expect(api.all).not.toHaveBeenCalled();
    context.set({ organizationId: 'A', role: 'teacher' });
    people.people.calls.reset();
    people.memberships.calls.reset();
    await component.load();
    expect(people.people).not.toHaveBeenCalled();
    expect(people.memberships).not.toHaveBeenCalled();
    expect(component.studentOptions()).toEqual(['a', 'b']);
    await component.begin('deactivate', lesson);
    expect(component.open()).toBeFalse();
    await component.begin('create');
    expect(component.form.controls.teacherId.value).toBe('t');
  });
  it('AC-FR-007-01 / approved required-fields: creation has no duration or semester defaults', async () => {
    await component.begin('create');
    expect(component.form.controls.durationMinutes.value).toBeNull();
    expect(component.form.controls.semester.value).toBe('');
    component.form.controls.name.setValue('Aula');
    await component.submit();
    expect(api.create).not.toHaveBeenCalled();
  });
  it('AC-FR-009-01 never reports success while evaluation refresh fails or disagrees', async () => {
    await component.begin('edit', lesson);
    component.form.controls.teacherId.setValue('t2');
    const transferred = { ...lesson, teacherId: 't2', version: 2 };
    api.patch.and.returnValue(of(patchResponse(transferred)));
    api.get.and.returnValue(of(envelope(transferred)));
    api.evaluations.and.returnValue(of([{ id: 'e', teacher: 't', lesson: 'l' }]));
    await component.submit();
    expect(component.state()).toBe('unknown');
    expect(component.pending()).not.toBeNull();
    api.evaluations.and.returnValue(of([{ id: 'e', teacher: 't2', lesson: 'l' }]));
    await component.check();
    expect(component.state()).toBe('success');
  });
  it('D030 conflict recovery preserves concurrent professor and duration changes outside the original patch', async () => {
    await component.begin('edit', lesson);
    component.form.controls.name.setValue('Novo nome');
    api.patch.and.returnValue(failure(409));
    await component.submit();
    const concurrent = { ...lesson, teacherId: 't2', durationMinutes: 60, version: 2 };
    api.get.and.returnValue(of(envelope(concurrent)));
    await component.check();
    await component.review();
    expect(component.form.controls.teacherId.value).toBe('t2');
    expect(component.form.controls.durationMinutes.value).toBe(60);
    expect(component.form.controls.name.value).toBe('Novo nome');
    const updated = { ...concurrent, name: 'Novo nome', version: 3 };
    api.patch.and.returnValue(of(patchResponse(updated)));
    api.get.and.returnValue(of(envelope(updated)));
    await component.submit();
    expect(api.patch.calls.mostRecent().args).toEqual([
      'l',
      { name: 'Novo nome' },
      2,
      jasmine.any(String),
    ]);
    expect(api.evaluations).not.toHaveBeenCalled();
    expect(component.state()).toBe('success');
  });
  it('NFR-002/FEAT002 discards old context data, pending draft and delayed successful mutation', async () => {
    await create();
    const delayed = new Stream<Envelope<Lesson>>();
    api.create.and.returnValue(delayed);
    const writing = component.submit();
    changes.next();
    context.set({ organizationId: 'B', role: 'student' });
    delayed.next(envelope(lesson));
    delayed.complete();
    await writing;
    expect(component.lessons()).toEqual([]);
    expect(component.profiles()).toEqual([]);
    expect(component.evaluations()).toEqual([]);
    expect(component.pending()).toBeNull();
    expect(component.open()).toBeFalse();
    expect(component.form.controls.name.value).toBe('');
    expect(component.message()).toBe('');
  });
  it('D046 ignores a closed modal read and never publishes it into the next create draft', async () => {
    const delayed = new Stream<Envelope<Lesson>>();
    api.get.and.returnValue(delayed);
    const reading = component.begin('edit', lesson);
    component.close();
    await component.begin('create');
    delayed.next(envelope(lesson));
    delayed.complete();
    await reading;
    expect(component.record).toBeNull();
    expect(component.form.controls.name.value).toBe('');
    expect(component.mode).toBe('create');
  });
});

// PRD/EDGE CASES/REGRESSION: real component/forms/router/session/interceptors/transport;
// only the external HTTP API is simulated. Keyboard browser defaults are not synthesized.
describe('FEAT-005 canonical HTTP integration, names and listing actions', () => {
  const origin = 'http://lesson-api.test';
  const id = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
  const teacher = { id: id(2), displayName: 'Ana <img src=x> ' + 'Martins '.repeat(20) };
  const studentA = { id: id(3), displayName: 'João Silva' };
  const studentB = { id: id(4), displayName: null };
  const row: Lesson = {
    ...lesson,
    id: id(1),
    subjectId: id(5),
    teacherId: teacher.id,
    teacher,
    studentIds: [studentA.id, studentB.id],
    students: [studentA, studentB],
    meetings: lesson.meetings.map((m, i) => ({ ...m, id: id(10 + i) })),
  };
  const subjectRow = { ...subject, id: row.subjectId };
  const profile = (
    ref: { id: string; displayName: string | null },
    role: 'teacher' | 'student',
  ): Profile => ({
    id: ref.id,
    personId: id(Number(ref.id.slice(0, 8)) + 100),
    person: {
      id: id(Number(ref.id.slice(0, 8)) + 100),
      displayName: ref.id === teacher.id ? 'Nome do perfil antigo' : ref.displayName,
    },
    role,
    state: 'active',
    version: 1,
    ...(role === 'teacher'
      ? {
          graduation: 'Matemática',
          academicTitle: 'Mestrado',
          salary: { amount: 5000, currency: 'BRL' as const },
        }
      : { paymentYear: 1200 }),
  });
  const otherTeacher = { id: id(6), displayName: 'Outra professora' };
  const teacherProfiles = [profile(teacher, 'teacher'), profile(otherTeacher, 'teacher')];
  const studentProfiles = [profile(studentA, 'student'), profile(studentB, 'student')];
  const memberRows = [...teacherProfiles, ...studentProfiles].map(
    (p): Membership => ({
      id: id(Number(p.id.slice(0, 8)) + 200),
      personId: p.personId,
      person: p.person,
      email: p.id + '@example.test',
      role: p.role,
      state: 'active',
      effectiveAt: '2026-10-23T00:00:00.000Z',
      endedAt: null,
      version: 1,
    }),
  );
  let http: HttpTestingController, auth: AuthService;
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LessonsComponent],
      providers: [
        provideRouter(routes),
        provideHttpClient(withXhr(), withInterceptors([apiErrorInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: origin },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    session('master');
  });
  afterEach(() => http.verify());
  function session(role: 'master' | 'administrator' | 'teacher' | 'student' | 'worker') {
    auth.setSession({
      accessToken: 'synthetic-token',
      expiresIn: 900,
      context: { organizationId: id(99), role },
    });
  }
  function error(code: string) {
    return { error: { code, message: 'Recusa sintética', requestId: id(98) } };
  }
  async function stable(f: ComponentFixture<LessonsComponent>) {
    await f.whenStable();
    f.detectChanges();
  }
  function lists(rows = [row]) {
    const paths: [string, unknown[]][] = [
      ['lessons', rows],
      ['subjects', [subjectRow]],
    ];
    if (auth.context()?.role !== 'student') paths.push(['profiles/teacher', teacherProfiles]);
    if (['master', 'administrator'].includes(auth.context()?.role ?? ''))
      paths.push(['profiles/student', studentProfiles], ['memberships', memberRows]);
    for (const [path, data] of paths) {
      const req = http.expectOne((r) => r.url === origin + '/api/v1/' + path);
      expect(req.request.method).toBe('GET');
      expect(req.request.headers.get('Authorization')).toBe('Bearer synthetic-token');
      expect(req.request.params.get('page[size]')).toBe('100');
      req.flush({ data, page: { next: null } });
    }
    http.expectNone((r) => r.url === origin + '/api/v1/people');
  }
  async function load(rows = [row]) {
    const f = TestBed.createComponent(LessonsComponent);
    f.detectChanges();
    lists(rows);
    await stable(f);
    return f;
  }
  function button(root: HTMLElement, label: string) {
    return [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === label,
    )!;
  }
  async function begin(
    f: ComponentFixture<LessonsComponent>,
    mode: 'edit' | 'relations' | 'deactivate',
    current = row,
  ) {
    const work = f.componentInstance.begin(mode, current);
    f.detectChanges();
    const req = http.expectOne(origin + '/api/v1/lessons/' + current.id);
    expect(req.request.method).toBe('GET');
    req.flush(envelope(current));
    await work;
    await stable(f);
  }
  async function confirm(
    f: ComponentFixture<LessonsComponent>,
    current: Lesson,
    work: Promise<void>,
  ) {
    await stable(f);
    http.expectOne(origin + '/api/v1/lessons/' + current.id).flush(envelope(current));
    await stable(f);
    lists([current]);
    await work;
    await stable(f);
  }
  const realization = id(30);
  const attempt = {
    id: id(31),
    lessonId: row.id,
    offeringId: realization,
    studentId: studentA.id,
    journeyId: id(34),
    obligationId: id(35),
    originCurriculumId: id(32),
    destinationCurriculumId: id(32),
    participationFrom: '2026-02-01',
    localEvaluationIds: [],
    coveredEvaluationIds: [],
    state: 'active',
    version: 3,
  };
  const attemptsUrl = origin + '/api/v1/academic/attempts';
  async function selectRealization(f: ComponentFixture<LessonsComponent>, paginated = false) {
    const model = f.componentInstance.model;
    const panel = f.nativeElement.querySelector('app-lesson-participants') as HTMLElement;
    button(panel, 'Consultar realizações da aula').click();
    const page = (data: unknown[]) => ({ data, page: { next: null } });
    http
      .expectOne((r) => r.url === origin + '/api/v1/academic/offerings')
      .flush(
        page([
          {
            id: realization,
            curriculumId: id(32),
            calendar: { year: 2026, calendarPeriod: 1 },
            cohort: 'A',
            ordinal: 1,
            startsOn: '2026-02-01',
            endsOn: '2026-07-31',
            policyId: id(36),
            shiftId: id(37),
            subjects: [{ subjectId: row.subjectId, subjectName: subjectRow.name, gradeCeiling: '10' }],
            state: 'open',
            version: 4,
          },
        ]),
      );
    http
      .expectOne((r) => r.url === origin + '/api/v1/curricula')
      .flush(page([{ id: id(32), name: 'Currículo A' }]));
    await stable(f);
    http
      .expectOne((r) => r.url === origin + '/api/v1/academic/offerings/' + realization + '/lessons')
      .flush(page([{
        offeringId: realization,
        lessonId: row.id,
        lessonName: row.name,
        lessonVersion: row.version,
        subjectId: row.subjectId,
        subjectName: subjectRow.name,
        gradeCeiling: '10',
      }]));
    await stable(f);
    const select = panel.querySelector('select')!;
    select.value = realization;
    select.dispatchEvent(new Event('change'));
    const query = http.expectOne((r) => r.url === attemptsUrl);
    expect(query.request.params.get('lessonId')).toBe(row.id);
    expect(query.request.params.get('offeringId')).toBe(realization);
    expect(query.request.params.has('studentId')).toBeFalse();
    expect(query.request.params.get('state')).toBe(model.manager() ? 'active' : null);
    if (paginated) {
      query.flush({ data: [], page: { next: 'next-attempts' } });
      const next = http.expectOne((r) => r.url === attemptsUrl);
      expect(next.request.params.get('page[after]')).toBe('next-attempts');
      expect(next.request.params.get('offeringId')).toBe(realization);
      next.flush(page([attempt]));
    } else query.flush(page([attempt]));
    await stable(f);
    expect(select.value).toBe(realization);
  }

  function startRoutine(f: ComponentFixture<LessonsComponent>) {
    const trigger = f.nativeElement.querySelector('.action-trigger') as HTMLButtonElement | null;
    trigger?.click();
    f.detectChanges();
    button(f.nativeElement, 'Ver rotina').click();
    f.detectChanges();
    return http.expectOne(origin + '/api/v1/lessons/' + row.id);
  }

  const routineOffers = [realization, id(40)].map((id, index) => ({
    id,
    curriculumId: 'curriculum',
    cohort: 'A',
    ordinal: index ? 4 : 2,
    calendar: { year: 2026, calendarPeriod: 1 },
    state: index ? 'concluded' : 'open',
  }));

  async function loadRoutineOfferings(f: ComponentFixture<LessonsComponent>, offers: readonly (typeof routineOffers[number] & { version?: number })[]) {
    http.expectOne((r) => r.url.endsWith('/academic/offerings'))
      .flush({ data: offers, page: { next: null } });
    http.expectOne((r) => r.url.endsWith('/curricula'))
      .flush({ data: [{ id: 'curriculum', name: 'Currículo A' }], page: { next: null } });
    await stable(f);
    for (const offer of offers) {
      http.expectOne((r) => r.url.endsWith('/academic/offerings/' + offer.id + '/lessons'))
        .flush({ data: [{ lessonId: row.id }], page: { next: null } });
    }
  }

  for (const offer of routineOffers) {
    it('FEAT-020 AC-002 routes to the exact realization at ordinal ' + offer.ordinal, async () => {
      const f = await load();
      startRoutine(f).flush(envelope(row));
      await stable(f);
      await loadRoutineOfferings(f, routineOffers);
      await stable(f);
      const label = offer.state === 'concluded' ? 'Concluída' : 'Aberta';
      const openRoutine = button(
        f.nativeElement,
        'Currículo A · ' + offer.cohort + ' · ' + offer.ordinal + 'º período · 2026/1 · ' + label,
      );
      expect(openRoutine.getAttribute('matButton')).toBe('outlined');
      openRoutine.click();
      await stable(f);
      const router = TestBed.inject(Router);
      expect(router.url).toBe('/academic-records?lessonId=' + row.id + '&offeringId=' + offer.id);
      expect(f.componentInstance.open()).toBeFalse();
    });
  }

  it('FEAT-020 AC-002 routes a consultable legacy lesson with just its lesson ID', async () => {
    session('student');
    const f = await load();
    startRoutine(f).flush(envelope(row));
    await stable(f);
    await loadRoutineOfferings(f, []);
    await stable(f);
    http.expectOne(origin + '/api/v1/lessons/' + row.id + '/academic-distribution')
      .flush({ data: { lessonId: row.id, offerings: [] }, meta: { version: row.version } });
    await stable(f);
    const openRoutine = button(f.nativeElement, 'Abrir rotina da aula');
    expect(openRoutine.getAttribute('matButton')).toBe('filled');
    openRoutine.click();
    await stable(f);
    expect(TestBed.inject(Router).url).toBe('/academic-records?lessonId=' + row.id);
  });

  it('withholds legacy navigation when the lesson is visible but its academic scope is unavailable', async () => {
    session('student');
    const f = await load();
    startRoutine(f).flush(envelope(row));
    await stable(f);
    await loadRoutineOfferings(f, []);
    await stable(f);
    http.expectOne(origin + '/api/v1/lessons/' + row.id + '/academic-distribution')
      .flush(error('NOT_FOUND'), { status: 404, statusText: 'Not Found' });
    await stable(f);
    expect(f.nativeElement.textContent).toContain('Nenhuma realização disponível');
    expect(f.nativeElement.textContent).not.toContain('Abrir rotina da aula');
    f.componentInstance.model.goToRoutine();
    expect(TestBed.inject(Router).url).not.toContain('lessonId');
  });

  it('FEAT-020 AC-002 clears refused and late routine details', async () => {
    const f = await load();
    startRoutine(f).flush(error('NOT_FOUND'), { status: 404, statusText: 'Not Found' });
    await stable(f);
    expect(f.componentInstance.open()).toBeFalse();
    expect(f.componentInstance.record).toBeNull();
    expect(f.componentInstance.model.lessons().some(({ id }) => id === row.id)).toBeFalse();
    expect(f.componentInstance.availableActions(row)).toEqual([]);
    const retry = f.componentInstance.load();
    lists();
    await retry;
    await stable(f);
    const late = startRoutine(f);
    session('worker');
    expect(late.cancelled).toBeTrue();
    await stable(f);
    expect(f.componentInstance.open()).toBeFalse();
    expect(f.componentInstance.record).toBeNull();
    expect(f.componentInstance.availableActions(row)).toEqual([]);
    http.expectNone((r) => r.url.endsWith('/academic/offerings'));
    expect(TestBed.inject(Router).url).not.toContain('academic-records');
  });

  it('AC-R12-007-06 shows only current participants of the selected offering to its teacher', async () => {
    session('teacher');
    const f = await load();
    const other = { ...studentB, displayName: 'Aluna de outra realização' };
    await begin(f, 'relations', { ...row, students: [studentA, other] });
    await selectRealization(f, true);
    const dialog = f.nativeElement.querySelector('dialog') as HTMLElement;
    expect(dialog.textContent).toContain(studentA.displayName);
    expect(dialog.textContent).not.toContain(other.displayName);
    expect(dialog.textContent).not.toContain('Encerrar participação');
    expect(dialog.textContent).not.toContain('Associar aluno');
    expect(dialog.textContent).toContain('Remover encontro');
    expect(dialog.textContent).not.toContain('Consultar horários compatíveis');
    await f.componentInstance.model.prepareWithdrawal(studentA.id);
    http.expectNone((r) => r.url === attemptsUrl);
  });

  it('AC-R12-007 publishes a chosen linked slot with the existing meeting IDs and versions', async () => {
    const f = await load();
    const current = {
      ...row,
      durationMinutes: 60,
      meetings: [{ id: row.meetings[0].id, weekday: 'monday', startTime: '08:00' }],
    };
    await begin(f, 'relations', current);
    await selectRealization(f);
    button(f.nativeElement, 'Consultar horários compatíveis').click();
    const options = http.expectOne((req) => req.url === origin + '/api/v1/academic/meeting-options');
    expect(options.request.params.get('lessonId')).toBe(row.id);
    expect(options.request.params.getAll('offeringIds')).toEqual([realization]);
    const slot = { weekday: 'monday', startMinute: 540, endMinute: 600 };
    options.flush({ data: [slot], page: { next: null } });
    await stable(f);
    button(f.nativeElement, 'Adicionar este encontro').click();
    const path = origin + '/api/v1/lessons/' + row.id + '/academic-schedule';
    const existing = { weekday: 'monday', startMinute: 480, endMinute: 540, meetingId: current.meetings[0].id };
    const schedule = {
      id: row.id,
      lessonId: row.id,
      version: current.version,
      teacherId: row.teacherId,
      durationMinutes: current.durationMinutes,
      meetings: [existing],
    };
    http.expectOne({ url: path, method: 'GET' }).flush({ data: schedule, meta: { version: schedule.version } });
    await Promise.resolve();
    const put = http.expectOne({ url: path, method: 'PUT' });
    expect(put.request.headers.get('If-Match')).toBe('"' + schedule.version + '"');
    expect(put.request.headers.get('Idempotency-Key')).toBeTruthy();
    expect(put.request.body).toEqual({
      teacherId: schedule.teacherId,
      durationMinutes: 60,
      meetings: [existing, slot],
      offeringVersions: [{ resourceId: realization, version: 4 }],
    });
    const version = schedule.version + 1;
    const meetingId = id(57);
    put.flush(
      { data: { ...schedule, version, meetings: [existing, { ...slot, meetingId }] }, meta: { version } },
      { headers: {
        ETag: '"' + version + '"',
        'Operation-Receipt': '/api/v1/operation-receipts/' + id(58),
      } },
    );
    await stable(f);
    const updated = { ...current, version, meetings: [...current.meetings, { id: meetingId, weekday: 'monday', startTime: '09:00' }] };
    const model = f.componentInstance.model;
    http.expectOne(origin + '/api/v1/lessons/' + row.id)
      .flush(error('SERVICE_UNAVAILABLE'), { status: 503, statusText: 'Service Unavailable' });
    await stable(f);
    expect(model.pending()?.academic?.confirmed?.version).toBe(version);
    expect(model.message()).toContain('Atualização dos dados vigentes pendente');

    button(f.nativeElement, 'Atualizar dados vigentes').click();
    http.expectOne(origin + '/api/v1/lessons/' + row.id).flush(envelope(updated));
    await stable(f);
    lists([updated]);
    await stable(f);
    expect(model.pending()).toBeNull();
    expect(model.lessons()[0].meetings).toEqual(updated.meetings);
    http.expectNone((req) => req.method !== 'GET' || req.url.includes('/operation-receipts'));
  });

  it('FEAT-020 AC-002 replaces mapped meetings with all versions and retains the schedule on conflict', async () => {
    const f = await load();
    await begin(f, 'relations');
    const model = f.componentInstance.model;
    const work = model.loadOfferings();
    await loadRoutineOfferings(
      f,
      routineOffers.map((offer, index) => ({ ...offer, state: 'open', version: 4 + index })),
    );
    await work;
    await stable(f);
    const path = origin + '/api/v1/lessons/' + row.id + '/academic-schedule';
    const meetings = row.meetings.map((meeting, index) => ({
      meetingId: meeting.id,
      weekday: meeting.weekday,
      startMinute: index === 1 ? 600 : 480,
      endMinute: index === 1 ? 650 : 530,
    }));
    const removal = model.removeMeeting(row.meetings[0].id);
    http.expectOne({ url: path, method: 'GET' }).flush({
      data: {
        id: row.id, lessonId: row.id, version: row.version,
        teacherId: row.teacherId, durationMinutes: row.durationMinutes, meetings,
      },
      meta: { version: row.version },
    });
    await stable(f);
    const write = http.expectOne({ url: path, method: 'PUT' });
    expect(write.request.headers.get('If-Match')).toBe('"1"');
    expect(write.request.body.meetings).toEqual(meetings.slice(1));
    expect(write.request.body.offeringVersions).toEqual([
      { resourceId: routineOffers[0].id, version: 4 },
      { resourceId: routineOffers[1].id, version: 5 },
    ]);
    write.flush(error('VERSION_CONFLICT'), { status: 409, statusText: 'Conflict' });
    await removal;
    await stable(f);
    expect(model.record?.meetings).toEqual(row.meetings);
    expect(model.message()).toContain('Os dados mudaram');
    http.expectNone((r) => r.method === 'DELETE');
  });

  it('FEAT-020 AC-002 protects meetings and participant actions on a shared closed realization', async () => {
    const f = await load();
    await begin(f, 'relations');
    const model = f.componentInstance.model;
    const work = model.loadOfferings();
    await loadRoutineOfferings(f, routineOffers.map((offer, index) =>
      index ? { ...offer, state: 'concluded' } : offer));
    await work;
    const selecting = model.selectOffering(realization);
    http.expectOne((r) => r.url === attemptsUrl).flush({
      data: [attempt, { ...attempt, id: id(59), studentId: studentB.id, offeringId: id(40) }],
      page: { next: null },
    });
    await selecting;
    await stable(f);
    expect(model.rosterIds()).toEqual([studentA.id]);
    expect(model.canWithdraw()).toBeFalse();
    expect(f.nativeElement.querySelector('#lesson-editor').textContent).not.toContain('Remover encontro');
    expect(f.nativeElement.querySelector('#lesson-editor').textContent).not.toContain('Remover aluno');
    await model.removeMeeting(row.meetings[0].id);
    http.expectNone((r) => r.url.endsWith('/academic-schedule') || r.method === 'DELETE');
  });

  it('AC-R12-007-06 recovers a withdrawal with a missing receipt header without resending it', async () => {
    const f = await load();
    await begin(f, 'relations');
    await selectRealization(f);
    const model = f.componentInstance.model;
    expect(f.nativeElement.querySelector('#lesson-editor').textContent).not.toContain('Associar aluno');
    const panel = f.nativeElement.querySelector('app-lesson-participants') as HTMLElement;
    const requestWithdrawal = () =>
      button(panel, 'Encerrar participação de ' + studentA.displayName).click();
    await f.componentInstance.student(studentA.id, false);
    http.expectNone((r) => r.method === 'DELETE');
    requestWithdrawal();
    const selection = http.expectOne((r) => r.url === attemptsUrl);
    expect(selection.request.params.get('lessonId')).toBe(row.id);
    expect(selection.request.params.get('offeringId')).toBe(realization);
    expect(selection.request.params.get('studentId')).toBe(studentA.id);
    expect(selection.request.params.get('state')).toBe('active');
    selection.flush({ data: [attempt], page: { next: null } });
    await stable(f);
    expect(panel.querySelector('[aria-label="Confirmação de encerramento"]')?.textContent)
      .toContain(studentA.displayName);
    button(panel, 'Cancelar encerramento').click();
    await stable(f);
    expect(panel.querySelector('[aria-label="Confirmação de encerramento"]')).toBeNull();
    http.expectNone((r) => r.method === 'DELETE');
    requestWithdrawal();
    http.expectOne((r) => r.url === attemptsUrl).flush({ data: [attempt], page: { next: null } });
    await stable(f);
    const target = attemptsUrl + '/' + attempt.id + '/participation';
    button(panel, 'Confirmar encerramento').click();
    const deletion = http.expectOne(target);
    const key = deletion.request.headers.get('Idempotency-Key');
    expect(key).toBeTruthy();
    expect(deletion.request.method).toBe('DELETE');
    expect(deletion.request.headers.get('If-Match')).toBe('"3"');
    const ended = { ...attempt, state: 'ended', endedOn: '2026-11-26', version: 4 };
    deletion.flush(
      { data: ended, meta: { version: 4 } },
      { headers: { ETag: '"4"' } },
    );
    await stable(f);
    expect(model.state()).toBe('unknown');
    expect(model.rosterIds()).toEqual([studentA.id]);

    model.close();
    const checking = model.check();
    const receipt = http.expectOne((r) => r.url === origin + '/api/v1/operation-receipts');
    expect(receipt.request.params.get('path')).toBe(
      '/api/v1/academic/attempts/' + attempt.id + '/participation',
    );
    expect(receipt.request.params.get('method')).toBe('DELETE');
    expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
    receipt.flush({
      data: {
        receiptId: id(33),
        operationId: 'endAcademicParticipation',
        state: 'committed',
        committedAt: '2026-11-26T12:00:00Z',
        expiresAt: '2026-11-27T12:00:00Z',
        resourceIds: [attempt.id],
        result: ended,
      },
      meta: { version: 1 },
    });
    // The student remains enrolled in the other realization of this physical lesson.
    await confirm(f, { ...row, version: 2 }, checking);
    expect(model.pending()).toBeNull();
    expect(model.lessons()[0].studentIds).toContain(studentA.id);
    expect(f.nativeElement.querySelector('#lesson-editor')).toBeNull();
    expect(f.nativeElement.querySelector('app-state-banner [data-tone="success"]').textContent)
      .toContain('Operação confirmada.');
    http.expectNone(target);

    await begin(f, 'relations', { ...row, version: 2 });
    const otherOffering = { ...routineOffers[1], state: 'open', version: 1 };
    const offeringList = model.loadOfferings();
    await loadRoutineOfferings(f, [{ ...routineOffers[0], version: 4 }, otherOffering]);
    await offeringList;
    const selecting = model.selectOffering(otherOffering.id);
    const roster = http.expectOne(r => r.url === attemptsUrl);
    expect(roster.request.params.get('offeringId')).toBe(otherOffering.id);
    expect(roster.request.params.get('state')).toBe('active');
    const otherAttempt = { ...attempt, id: id(38), offeringId: otherOffering.id };
    roster.flush({ data: [otherAttempt], page: { next: null } });
    await selecting;
    expect(model.roster().map(({ id, state }) => ({ id, state })))
      .toEqual([{ id: otherAttempt.id, state: 'active' }]);
    expect(model.rosterIds()).toEqual([studentA.id]);
    http.expectNone(r => r.method !== 'GET');
  });

  it('ignores a withdrawal response after the lessons list denies access', async () => {
    const f = await load();
    await begin(f, 'relations');
    await selectRealization(f);
    const model = f.componentInstance.model;
    const prepare = model.prepareWithdrawal(studentA.id);
    http.expectOne(r => r.url === attemptsUrl).flush({ data: [attempt], page: { next: null } });
    await prepare;

    const writing = model.confirmWithdrawal();
    const target = attemptsUrl + '/' + attempt.id + '/participation';
    const withdrawal = http.expectOne({ url: target, method: 'DELETE' });
    const refresh = model.load();
    const reads = http.match(r => r.method === 'GET');
    const lessonList = reads.find(({ request }) => request.url === origin + '/api/v1/lessons')!;
    lessonList.flush(error('FORBIDDEN'), { status: 403, statusText: 'Forbidden' });
    await refresh;
    expect(reads.filter(request => request !== lessonList).every(request => request.cancelled))
      .toBeTrue();

    withdrawal.flush({
      data: { ...attempt, state: 'ended', endedOn: '2026-11-26', version: 4 },
      meta: { version: 4 },
    }, {
      headers: { ETag: '"4"', 'Operation-Receipt': '/api/v1/operation-receipts/' + id(33) },
    });
    await writing;
    await stable(f);
    expect(model.pending()).toBeNull();
    expect(model.open()).toBeFalse();
    expect(model.listState()).toBe('denied');
    expect(model.state()).toBe('ready');
    expect(model.lessons()).toEqual([]);
    http.expectNone(r => r.method === 'GET');
  });

  it('clears a pending withdrawal when the receipt and the exact attempt are unavailable', async () => {
    const f = await load();
    await begin(f, 'relations');
    await selectRealization(f);
    const model = f.componentInstance.model;
    const prepare = model.prepareWithdrawal(studentA.id);
    http.expectOne(r => r.url === attemptsUrl).flush({ data: [attempt], page: { next: null } });
    await prepare;
    const writing = model.confirmWithdrawal();
    http.expectOne(attemptsUrl + '/' + attempt.id + '/participation').error(new ProgressEvent('error'));
    await writing;
    model.close();
    const checking = model.check();
    http.expectOne(r => r.url.endsWith('/operation-receipts'))
      .flush(error('RECEIPT_UNAVAILABLE'), { status: 404, statusText: 'Not Found' });
    await stable(f);
    http.expectOne(origin + '/api/v1/lessons/' + row.id).flush(envelope(row));
    http.expectOne(attemptsUrl + '/' + attempt.id)
      .flush(error('NOT_FOUND'), { status: 404, statusText: 'Not Found' });
    await checking;
    expect(model.pending()).toBeNull();
    expect(model.lessons().some(item => item.id === row.id)).toBeTrue();
    expect(model.open()).toBeFalse();
  });

  it('keeps a withdrawal unresolved when the attempt read returns another realization', async () => {
    const f = await load();
    await begin(f, 'relations');
    await selectRealization(f);
    const model = f.componentInstance.model;
    const prepare = model.prepareWithdrawal(studentA.id);
    http.expectOne(r => r.url === attemptsUrl).flush({ data: [attempt], page: { next: null } });
    await prepare;
    const writing = model.confirmWithdrawal();
    const withdrawalUrl = attemptsUrl + '/' + attempt.id + '/participation';
    http.expectOne(withdrawalUrl).error(new ProgressEvent('error'));
    await writing;
    model.close();

    const checking = model.check();
    http.expectOne(r => r.url.endsWith('/operation-receipts'))
      .flush(error('RECEIPT_UNAVAILABLE'), { status: 404, statusText: 'Not Found' });
    await stable(f);
    http.expectOne(origin + '/api/v1/lessons/' + row.id).flush(envelope(row));
    http.expectOne(attemptsUrl + '/' + attempt.id).flush({
      data: { ...attempt, offeringId: id(99) },
      meta: { version: attempt.version },
    });
    await checking;

    expect(model.state()).toBe('unknown');
    expect(model.pending()).not.toBeNull();
    expect(model.message()).toBe('A releitura da aula está pendente.');
    expect(model.open()).toBeFalse();
    http.expectNone(withdrawalUrl);
  });

  it('FEAT-020 AC-002 preserves the published meetings when a duration edit conflicts', async () => {
    const f = await load();
    await begin(f, 'edit');
    const c = f.componentInstance;
    c.form.controls.durationMinutes.setValue(130);
    const submission = c.submit();
    const request = http.expectOne({ url: origin + '/api/v1/lessons/' + row.id, method: 'PATCH' });
    expect(request.request.body).toEqual({ durationMinutes: 130 });
    expect(request.request.headers.get('If-Match')).toBe('"1"');
    request.flush(error('SEMANTIC_VALIDATION'), { status: 422, statusText: 'Unprocessable Entity' });
    await submission;
    expect(c.record?.meetings).toEqual(row.meetings);
    expect(c.record?.durationMinutes).toBe(row.durationMinutes);
    expect(c.form.controls.durationMinutes.value).toBe(130);
    expect(c.message()).toContain('Recusa sintética');
  });

  it('shows a definitive withdrawal refusal on the page when the editor closes during submission', async () => {
    const f = await load();
    await begin(f, 'relations');
    await selectRealization(f);
    const model = f.componentInstance.model;
    const preparing = model.prepareWithdrawal(studentA.id);
    http.expectOne((r) => r.url === attemptsUrl).flush({
      data: [attempt],
      page: { next: null },
    });
    await preparing;
    const writing = model.confirmWithdrawal();
    const deletion = http.expectOne(attemptsUrl + '/' + attempt.id + '/participation');
    model.close();
    deletion.flush(error('VERSION_CONFLICT'), { status: 409, statusText: 'Conflict' });
    await writing;
    await stable(f);
    expect(f.nativeElement.querySelector('#lesson-editor')).toBeNull();
    expect(f.nativeElement.querySelector('app-state-banner [role="alert"]').textContent)
      .toContain('Os dados mudaram.');
    expect(model.pending()).toBeNull();
  });
  it('AC-R12-002-02 keeps an uncertain linked lesson edit pending until the original receipt confirms it', async () => {
    const f = await load();
    await begin(f, 'edit');
    const c = f.componentInstance;
    c.form.controls.name.setValue('Nome alterado');
    const writing = c.submit();
    const detail = origin + '/api/v1/lessons/' + row.id;
    const patch = http.expectOne({ url: detail, method: 'PATCH' });
    const key = patch.request.headers.get('Idempotency-Key');
    patch.flush(error('OPERATION_PENDING'), { status: 409, statusText: 'Conflict' });
    await writing;
    expect(c.state()).toBe('unknown');
    const check = c.check();
    const find = () => http.expectOne((r) => r.url === origin + '/api/v1/operation-receipts');
    const missing = find();
    expect(missing.request.headers.get('Idempotency-Key')).toBe(key);
    expect(missing.request.params.get('method')).toBe('PATCH');
    missing.flush(error('RECEIPT_UNAVAILABLE'), { status: 404, statusText: 'Not Found' });
    await stable(f);
    http
      .expectOne((r) => r.url === origin + '/api/v1/academic/offerings')
      .flush({ data: [{ id: realization }], page: { next: null } });
    await stable(f);
    http
      .expectOne((r) => r.url === origin + '/api/v1/academic/offerings/' + realization + '/lessons')
      .flush({ data: [{ lessonId: row.id }], page: { next: null } });
    await stable(f);
    http.expectOne(detail).flush(envelope(row));
    await check;
    expect(c.state()).toBe('unknown');
    await c.review();
    http.expectNone((r) => r.url === detail && r.method === 'PATCH');
    const confirmation = c.check();
    const receipt = find();
    expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
    const current = { ...row, name: 'Nome alterado', version: 2 };
    receipt.flush({
      data: {
        receiptId: id(39),
        operationId: 'updateLesson',
        state: 'committed',
        committedAt: '2026-11-26T12:00:00Z',
        expiresAt: '2026-11-27T12:00:00Z',
        resourceIds: [row.id],
        result: current,
      },
      meta: { version: 1 },
    });
    await confirm(f, current, confirmation);
    expect(c.state()).toBe('success');
  });
  it('recovers a linked PATCH with invalid metadata and keeps its confirmation through a failed refresh', async () => {
    const f = await load();
    await begin(f, 'edit');
    const c = f.componentInstance;
    const detail = origin + '/api/v1/lessons/' + row.id;
    const submitted = { ...row, durationMinutes: 55, version: 2 };
    c.form.controls.durationMinutes.setValue(submitted.durationMinutes);
    const write = c.submit();
    const patch = http.expectOne({ url: detail, method: 'PATCH' });
    c.form.controls.durationMinutes.setValue(60);
    const receiptId = id(39);
    patch.flush(envelope(submitted), {
      headers: { ETag: '"1"', 'Operation-Receipt': '/api/v1/operation-receipts/' + receiptId },
    });
    await write;
    expect(c.state()).toBe('unknown');
    expect(c.form.controls.durationMinutes.value).toBe(60);
    http.expectNone({ url: detail, method: 'GET' });

    const recovery = c.check();
    http.expectOne(origin + '/api/v1/operation-receipts/' + receiptId).flush({
      data: {
        receiptId, operationId: 'updateLesson', state: 'committed',
        committedAt: '2026-12-10T12:00:00Z', expiresAt: '2026-12-11T12:00:00Z',
        resourceIds: [row.id], result: submitted,
      },
      meta: { version: 1 },
    });
    await stable(f);
    http.expectOne(detail).flush(error('UNAVAILABLE'), { status: 503, statusText: 'Unavailable' });
    await recovery;
    expect(c.message()).toContain('Operação confirmada. Atualização');
    expect(c.record?.version).toBe(row.version);

    const current = { ...submitted, durationMinutes: 65, version: 3 };
    const refresh = c.check();
    await confirm(f, current, refresh);
    expect(c.record).toEqual(current);
    expect(c.form.controls.durationMinutes.value).toBe(60);
    expect(c.model.hasDraftChanges()).toBeTrue();
    expect(c.message()).toContain('Operação confirmada');
    http.expectNone((r) => r.method === 'PATCH' || r.url.includes('/operation-receipts'));
  });

  it('keeps a different lesson editor independent of a late PATCH refusal', async () => {
    const f = await load();
    await begin(f, 'edit');
    const c = f.componentInstance;
    const replacement = { ...row, id: id(60), name: 'Outra aula' };
    c.form.controls.name.setValue('Nome enviado');
    const write = c.submit();
    const patch = http.expectOne({ url: origin + '/api/v1/lessons/' + row.id, method: 'PATCH' });
    c.close();
    const opening = c.begin('edit', replacement);
    http.expectOne(origin + '/api/v1/lessons/' + replacement.id).flush(envelope(replacement));
    await opening;
    c.form.controls.name.setValue('Nome enviado');
    patch.flush(error('SEMANTIC_VALIDATION'), { status: 422, statusText: 'Unprocessable Entity' });
    await write;
    expect(c.record).toEqual(replacement);
    expect(c.form.controls.name.value).toBe('Nome enviado');
    expect(c.message()).toBe('');
    expect(c.model.hasDraftChanges()).toBeTrue();
    c.close();
    expect(c.message()).toContain('Operação recusada');
  });

  it('does not let a failed detail read make another lesson editor recover the first PATCH', async () => {
    const f = await load();
    await begin(f, 'edit');
    const c = f.componentInstance;
    c.form.controls.name.setValue('Nome enviado');
    const writing = c.submit();
    http.expectOne({ url: origin + '/api/v1/lessons/' + row.id, method: 'PATCH' })
      .error(new ProgressEvent('error'));
    await writing;
    c.close();

    const replacement = { ...row, id: id(60), name: 'Outra aula' };
    const opening = c.begin('edit', replacement);
    http.expectOne(origin + '/api/v1/lessons/' + replacement.id)
      .flush(error('UNAVAILABLE'), { status: 503, statusText: 'Unavailable' });
    await opening;
    await stable(f);
    expect(c.state()).toBe('conflict');
    expect(c.model.operationAvailableHere()).toBeFalse();
    await c.check();
    http.expectNone((r) => r.url.includes('/operation-receipts'));
    expect(c.pending()?.record?.id).toBe(row.id);
  });

  it('FR015/007: renders authorized relation names as text without people directory, handles null, homonyms and detail freshness', async () => {
    const f = await load();
    const text = f.nativeElement.textContent;
    expect(text).toContain(teacher.displayName);
    expect(f.nativeElement.querySelector('img')).toBeNull();
    expect(f.componentInstance.name(studentB.id)).toBe('Nome indisponível');
    const renamed = {
      ...row,
      teacher: { ...teacher, displayName: 'Ana atualizada' },
      students: [studentA, { ...studentB, displayName: studentA.displayName }],
    };
    await begin(f, 'relations', renamed);
    await consultUnlinkedLesson(f);
    expect(f.componentInstance.name(teacher.id)).toBe('Ana atualizada');
    const dialog: HTMLElement = f.nativeElement.querySelector('dialog');
    expect(dialog.textContent).toContain(studentA.id);
    expect(dialog.textContent).toContain(studentB.id);
    expect(dialog.querySelectorAll('.relations li')[0].textContent).toContain('João Silva');
    f.componentInstance.close();
    await stable(f);
    await f.componentInstance.begin('create');
    await stable(f);
    expect(f.nativeElement.querySelector('select[name=teacher]').textContent).toContain(
      otherTeacher.displayName,
    );
    expect(f.nativeElement.querySelector('select[name=teacher]').textContent).not.toContain(
      'undefined',
    );
  });
  it('FR015 pagination: uses names beyond the first lesson/profile page and keeps empty/error distinct', async () => {
    const f = TestBed.createComponent(LessonsComponent);
    f.detectChanges();
    http
      .expectOne((r) => r.url.endsWith('/lessons'))
      .flush({ data: [], page: { next: 'opaque+/=' } });
    const next = http.expectOne(
      (r) => r.url.endsWith('/lessons') && r.params.get('page[after]') === 'opaque+/=',
    );
    next.flush({ data: [row], page: { next: null } });
    http
      .expectOne((r) => r.url.endsWith('/subjects'))
      .flush({ data: [subjectRow], page: { next: null } });
    http
      .expectOne((r) => r.url.endsWith('/profiles/teacher'))
      .flush({ data: [], page: { next: 'profile-next' } });
    http
      .expectOne((r) => r.params.get('page[after]') === 'profile-next')
      .flush({ data: teacherProfiles, page: { next: null } });
    http
      .expectOne((r) => r.url.endsWith('/profiles/student'))
      .flush({ data: studentProfiles, page: { next: null } });
    http
      .expectOne((r) => r.url.endsWith('/memberships'))
      .flush({ data: memberRows, page: { next: null } });
    await stable(f);
    expect(f.nativeElement.textContent).toContain(teacher.displayName);
    expect(f.componentInstance.lessons()[0].teacher.id).toBe(row.teacherId);
    const loading = f.componentInstance.load();
    http
      .expectOne((r) => r.url.endsWith('/lessons'))
      .flush(error('INTERNAL_ERROR'), { status: 500, statusText: 'Internal Server Error' });
    for (const req of http.match(() => true))
      if (!req.cancelled) req.flush({ data: [], page: { next: null } });
    await loading;
    await stable(f);
    expect(f.componentInstance.error()).not.toBe('');
    expect(f.componentInstance.lessons()).toEqual([]);
    const retry = f.componentInstance.load();
    lists([]);
    await retry;
    await stable(f);
    expect(f.componentInstance.error()).toBe('');
    expect(f.nativeElement.textContent).toContain('Nenhuma aula encontrada');
  });
  it('listing-actions/D046: groups two/three actions, preserves role authority and restores menu/modal focus', async () => {
    const f = await load([row, { ...row, id: id(7), state: 'inactive' }]);
    expect(button(f.nativeElement, 'Criar aula').classList).toContain('primary');
    const filter = f.nativeElement.querySelector(
      'input[placeholder="Buscar aula"]',
    ) as HTMLInputElement;
    filter.value = 'Sem resultado';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await stable(f);
    expect(f.componentInstance.visibleLessons()).toEqual([]);
    button(f.nativeElement, 'Limpar filtros').click();
    await stable(f);
    expect(f.componentInstance.visibleLessons().length).toBe(2);
    const triggers = [
      ...(f.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.action-trigger'),
    ];
    expect(triggers.length).toBe(2);
    expect(f.nativeElement.querySelectorAll('[role=menuitem]').length).toBe(7);
    const trigger = triggers[0];
    expect(trigger.getAttribute('aria-label')).toContain(row.id);
    trigger.focus();
    trigger.click();
    await stable(f);
    const menu = f.nativeElement.querySelector('[popover]') as HTMLElement;
    expect(menu.matches(':popover-open')).toBeTrue();
    const options = [...menu.querySelectorAll<HTMLButtonElement>('button')];
    options[0].focus();
    options[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(options[1]);
    menu.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(trigger);
    expect(menu.matches(':popover-open')).toBeFalse();
    trigger.click();
    options[0].click();
    f.detectChanges();
    http.expectOne(origin + '/api/v1/lessons/' + row.id).flush(envelope(row));
    await stable(f);
    f.nativeElement
      .querySelector('dialog')
      .dispatchEvent(new Event('cancel', { cancelable: true }));
    await stable(f);
    expect(document.activeElement).toBe(trigger);
    for (const role of ['teacher', 'student', 'worker'] as const) {
      session(role);
      f.componentInstance.lessons.set([row]);
      f.detectChanges();
      expect(f.componentInstance.availableActions(row).length).toBe(
        { teacher: 3, student: 1, worker: 0 }[role],
      );
      if (role !== 'teacher') expect(f.nativeElement.querySelector('.action-trigger')).toBeNull();
    }
  });
  it('D046: named deactivation focuses Cancelar, sends version and retains feedback and history', async () => {
    const f = await load();
    await begin(f, 'deactivate');
    const dialog: HTMLElement = f.nativeElement.querySelector('dialog');
    expect(document.activeElement?.textContent).toContain('Cancelar');
    expect(dialog.textContent).toContain(row.name);
    const work = f.componentInstance.deactivate();
    const req = http.expectOne(origin + '/api/v1/lessons/' + row.id);
    expect(req.request.method).toBe('DELETE');
    expect(req.request.headers.get('If-Match')).toBe('"1"');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await confirm(f, { ...row, state: 'inactive', version: 2 }, work);
    expect(f.componentInstance.state()).toBe('success');
    expect(f.componentInstance.record?.meetings).toEqual(row.meetings);
    expect(f.componentInstance.open()).toBeTrue();
  });
  it('FR007/D035/FR015: modal create sends IDs and explicit pairs only, holds success open and blocks duplicates', async () => {
    const f = await load();
    const create = button(f.nativeElement, 'Criar aula');
    expect(create.getAttribute('matButton')).toBe('filled');
    const theme = TestBed.inject(ThemeService);
    const previousTheme = localStorage.getItem('schoolproject.theme');
    try {
      for (const [mode, background, foreground] of [
        ['light', 'rgb(41, 70, 165)', 'rgb(255, 255, 255)'],
        ['dark', 'rgb(182, 198, 255)', 'rgb(21, 36, 81)'],
      ] as const) {
        theme.setPreference(mode);
        const style = getComputedStyle(create);
        style.getPropertyValue('background-color');
        style.getPropertyValue('color');
        await Promise.all(create.getAnimations().map((animation) => animation.finished));
        expect(getComputedStyle(create).backgroundColor).toBe(background);
        expect(getComputedStyle(create).color).toBe(foreground);
      }
    } finally {
      theme.setPreference(previousTheme === 'dark' || previousTheme === 'light' ? previousTheme : null);
    }
    create.click();
    await stable(f);
    const submit = f.nativeElement.querySelector('dialog[open] button[type=submit]') as HTMLButtonElement;
    expect(submit.getAttribute('matButton')).toBe('filled');
    f.componentInstance.form.setValue({
      name: row.name,
      teacherId: row.teacherId,
      subjectId: row.subjectId,
      durationMinutes: row.durationMinutes,
      semester: String(row.semester),
    });
    f.componentInstance.model.toggle(id(88), true);
    f.componentInstance.model.toggle(studentA.id, true);
    f.componentInstance.model.toggle(studentA.id, true);
    expect(f.componentInstance.selected).toEqual([studentA.id]);
    f.componentInstance.model.toggle(studentB.id, true);
    for (const meeting of row.meetings) {
      f.componentInstance.meetingForm.setValue({
        weekday: meeting.weekday,
        startTime: meeting.startTime,
      });
      f.componentInstance.addDraftMeeting();
    }
    f.componentInstance.meetingForm.setValue({
      weekday: row.meetings[0].weekday,
      startTime: row.meetings[0].startTime,
    });
    f.componentInstance.addDraftMeeting();
    expect(f.componentInstance.meetings.length).toBe(3);
    f.componentInstance.removeDraftMeeting(2);
    expect(f.componentInstance.meetings).toEqual(
      row.meetings.slice(0, 2).map(({ weekday, startTime }) => ({ weekday, startTime })),
    );
    f.componentInstance.meetingForm.setValue({
      weekday: row.meetings[2].weekday,
      startTime: row.meetings[2].startTime,
    });
    f.componentInstance.addDraftMeeting();
    await stable(f);
    const nameInput = f.nativeElement.querySelector('input[name=name]') as HTMLInputElement;
    nameInput.value = '   ';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await stable(f);
    expect(f.componentInstance.form.invalid).toBeTrue();
    f.nativeElement
      .querySelector('form[novalidate]')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    http.expectNone((r) => r.method === 'POST');
    expect(f.componentInstance.form.controls.name.touched).toBeTrue();
    nameInput.value = row.name;
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await stable(f);
    const work = f.componentInstance.submit();
    const req = http.expectOne(origin + '/api/v1/lessons');
    expect(req.request.method).toBe('POST');
    expect(req.request.headers.get('Idempotency-Key')?.length).toBe(36);
    expect(req.request.body).toEqual({
      name: row.name,
      durationMinutes: 50,
      semester: 2,
      teacherId: row.teacherId,
      subjectId: row.subjectId,
      studentIds: row.studentIds,
      meetings: row.meetings.map(({ weekday, startTime }) => ({ weekday, startTime })),
    });
    req.flush(envelope(row), { status: 201, statusText: 'Created' });
    await confirm(f, row, work);
    expect(f.componentInstance.state()).toBe('success');
    expect(f.componentInstance.open()).toBeTrue();
    await f.componentInstance.submit();
    http.expectNone((r) => r.method === 'POST');
  });
  async function consultUnlinkedLesson(
    f: ComponentFixture<LessonsComponent>,
    status?: number,
  ) {
    const work = f.componentInstance.model.loadOfferings();
    const path = origin + '/api/v1/';
    const request = http.expectOne((r) => r.url === path + 'academic/offerings');
    const page = { data: [], page: { next: null } };
    const curricula = http.expectOne((r) => r.url === path + 'curricula');
    curricula.flush(page);
    if (status) request.flush(error('UNAVAILABLE'), { status, statusText: 'Unavailable' });
    else request.flush(page);
    await work;
    await stable(f);
  }

  it('AC-R12-007-06 withholds legacy participation until the lesson is confirmed unlinked', async () => {
    const f = await load();
    await begin(f, 'relations');
    const dialog = f.nativeElement.querySelector('#lesson-editor') as HTMLElement;
    expect(dialog.textContent).not.toContain('Associar aluno');
    await f.componentInstance.student(studentB.id, false);
    http.expectNone((r) => r.method === 'DELETE');
    await consultUnlinkedLesson(f, 503);
    expect(dialog.textContent).not.toContain('Associar aluno');
    await f.componentInstance.student(studentB.id, false);
    http.expectNone((r) => r.method === 'DELETE');
    await consultUnlinkedLesson(f);
    expect(dialog.textContent).toContain('Associar aluno');
  });

  it('REGRESSION FR007/D035: versioned writes refresh the open participant panel with the exact resulting roster', async () => {
    const f = await load();
    await begin(f, 'relations');
    await consultUnlinkedLesson(f);
    await f.componentInstance.student(id(88), true);
    http.expectNone((r) => r.method === 'PUT');
    let current = row;
    const actions: [() => Promise<void>, string, string, Lesson][] = [
      [
        () => f.componentInstance.student(studentB.id, false),
        'DELETE',
        '/students/' + studentB.id,
        { ...row, version: 2, studentIds: [studentA.id], students: [studentA] },
      ],
      [
        () => f.componentInstance.student(studentB.id, true),
        'PUT',
        '/students/' + studentB.id,
        { ...row, version: 3 },
      ],
      [
        () => f.componentInstance.removeMeeting(row.meetings[0].id),
        'DELETE',
        '/meetings/' + row.meetings[0].id,
        { ...row, version: 4, meetings: row.meetings.slice(1) },
      ],
    ];
    for (const [action, method, suffix, next] of actions) {
      const work = action();
      const req = http.expectOne(origin + '/api/v1/lessons/' + row.id + suffix);
      expect(req.request.method).toBe(method);
      expect(req.request.headers.get('If-Match')).toBe('"' + current.version + '"');
      req.flush(null, { status: 204, statusText: 'No Content' });
      await confirm(f, next, work);
      const visibleStudents = Array.from(
        f.nativeElement.querySelectorAll('app-lesson-participants .relations li small') as
          NodeListOf<HTMLElement>,
      ).map((student) => student.textContent?.trim());
      expect(visibleStudents).toEqual(next.studentIds);
      f.componentInstance.close();
      await stable(f);
      await begin(f, 'relations', next);
      await consultUnlinkedLesson(f);
      current = next;
    }
    f.componentInstance.meetingForm.setValue({ weekday: 'friday', startTime: '12:00' });
    f.componentInstance.addDraftMeeting();
    const req = http.expectOne(origin + '/api/v1/lessons/' + row.id + '/meetings');
    expect(req.request.method).toBe('POST');
    expect(req.request.headers.get('If-Match')).toBe('"4"');
    expect(req.request.headers.get('Idempotency-Key')?.length).toBe(36);
    expect(req.request.body).toEqual({ weekday: 'friday', startTime: '12:00' });
    const meeting = { id: id(19), weekday: 'friday', startTime: '12:00' };
    req.flush({ data: meeting }, { status: 201, statusText: 'Created' });
    await stable(f);
    const next = { ...current, version: 5, meetings: [...current.meetings, meeting] };
    http.expectOne(origin + '/api/v1/lessons/' + row.id).flush(envelope(next));
    await stable(f);
    lists([next]);
    await stable(f);
    expect(f.componentInstance.state()).toBe('success');
  });
  it('D030: coordinated teacher transfer refreshes all 12 evaluations before success, never submits names', async () => {
    const f = await load();
    await begin(f, 'edit');
    f.componentInstance.form.controls.teacherId.setValue(otherTeacher.id);
    const work = f.componentInstance.submit();
    const req = http.expectOne(origin + '/api/v1/lessons/' + row.id);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(req.request.body).toEqual({ teacherId: otherTeacher.id });
    const next = { ...row, teacherId: otherTeacher.id, teacher: otherTeacher, version: 2 };
    req.flush(envelope(next), { headers: { ETag: '"2"' } });
    await stable(f);
    http.expectOne((r) => r.url.endsWith('/academic/offerings'))
      .flush({ data: [], page: { next: null } });
    await stable(f);
    http.expectOne(origin + '/api/v1/lessons/' + row.id).flush(envelope(next));
    await stable(f);
    const evaluations = http.expectOne((r) => r.url === origin + '/evaluations');
    expect(evaluations.request.params.get('quantity')).toBe('100');
    evaluations.flush(
      Array.from({ length: 12 }, (_, i) => ({
        id: id(300 + i),
        teacher: otherTeacher.id,
        lesson: row.id,
        type: 'Prova',
        value: 10,
        version: 2,
        state: 'active',
      })),
    );
    await stable(f);
    lists([next]);
    await work;
    await stable(f);
    expect(f.componentInstance.evaluations().length).toBe(12);
    expect(f.componentInstance.state()).toBe('success');
  });
  it('D046: 404/409 require consultation, 422 preserves draft, 500 unknown retries creation only with original key', async () => {
    const f = await load();
    for (const [status, code] of [
      [404, 'NOT_FOUND'],
      [409, 'VERSION_CONFLICT'],
      [422, 'DOMAIN_REJECTION'],
    ] as const) {
      await begin(f, 'edit');
      f.componentInstance.form.controls.name.setValue('Revisada');
      const write = f.componentInstance.submit();
      const req = http.expectOne(origin + '/api/v1/lessons/' + row.id);
      req.flush(error(code), { status, statusText: 'Rejection' });
      await write;
      expect(f.componentInstance.state()).toBe(status === 422 ? 'ready' : 'conflict');
      expect(f.componentInstance.form.controls.name.value).toBe('Revisada');
      expect(f.componentInstance.open()).toBeTrue();
      if (status !== 422) {
        await f.componentInstance.submit();
        http.expectNone((r) => r.method === 'PATCH');
        const query = f.componentInstance.check();
        http
          .expectOne(origin + '/api/v1/lessons/' + row.id)
          .flush(envelope({ ...row, version: 4 }));
        await stable(f);
        lists();
        await query;
        expect(f.componentInstance.state()).toBe('verified');
        await f.componentInstance.review();
        expect(f.componentInstance.record?.version).toBe(4);
      }
      f.componentInstance.close();
      await stable(f);
    }
    await f.componentInstance.begin('create');
    f.componentInstance.form.setValue({
      name: row.name,
      teacherId: row.teacherId,
      subjectId: row.subjectId,
      durationMinutes: 50,
      semester: '2',
    });
    await stable(f);
    const write = f.componentInstance.submit();
    const first = http.expectOne(origin + '/api/v1/lessons');
    const key = first.request.headers.get('Idempotency-Key');
    first.flush(error('INTERNAL_ERROR'), { status: 500, statusText: 'Internal Server Error' });
    await write;
    expect(f.componentInstance.state()).toBe('unknown');
    f.componentInstance.close();
    await stable(f);
    f.componentInstance.resume();
    await stable(f);
    const query = f.componentInstance.check();
    http.expectOne((r) => r.url.endsWith('/lessons')).flush({ data: [row], page: { next: null } });
    await stable(f);
    lists();
    await query;
    const retry = f.componentInstance.review();
    const req = http.expectOne(origin + '/api/v1/lessons');
    expect(req.request.headers.get('Idempotency-Key')).toBe(key);
    expect(req.request.body).toEqual(first.request.body);
    const created = { ...row, studentIds: [], students: [], meetings: [] };
    req.flush(envelope(created), { status: 201, statusText: 'Created' });
    await confirm(f, created, retry);
    expect(f.componentInstance.state()).toBe('success');
  });
  it('AC-R12-002-02: a confirmed POST identity survives a failed detail read without another POST', async () => {
    const f = await load();
    const c = f.componentInstance;
    await c.begin('create');
    c.form.setValue({
      name: row.name,
      teacherId: row.teacherId,
      subjectId: row.subjectId,
      durationMinutes: row.durationMinutes,
      semester: String(row.semester),
    });
    const writing = c.submit();
    const collection = origin + '/api/v1/lessons';
    const created = { ...row, studentIds: [], students: [], meetings: [] };
    const detail = collection + '/' + created.id;
    http.expectOne({ url: collection, method: 'POST' }).flush(envelope(created), {
      status: 201,
      statusText: 'Created',
    });
    await stable(f);
    http.expectOne({ url: detail, method: 'GET' }).flush(error('INTERNAL_ERROR'), {
      status: 500,
      statusText: 'Internal Server Error',
    });
    await writing;
    expect(c.state()).toBe('unknown');
    expect(c.pending()?.resultId).toBe(created.id);
    c.close();
    await stable(f);
    expect(c.record).toBeNull();
    expect(c.form.controls.name.value).toBe('');
    c.resume();
    const recovering = c.check();
    http.expectOne({ url: detail, method: 'GET' }).flush(envelope(created));
    await stable(f);
    lists([created]);
    await recovering;
    expect(c.state()).toBe('success');
    expect(c.record?.id).toBe(created.id);
    await c.review();
    http.expectNone((req) => req.method !== 'GET');
  });

  it('AC-R12-002-01: forbidden edit clears the draft and closes an active discard confirmation', async () => {
    const f = await load();
    await begin(f, 'edit');
    const c = f.componentInstance;
    c.form.controls.name.setValue('Rascunho local');
    const writing = c.submit();
    await stable(f);
    const editor = f.nativeElement.querySelector('#lesson-editor') as HTMLDialogElement;
    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(editor.querySelector('dialog[open]')).not.toBeNull();
    http.expectOne(origin + '/api/v1/lessons/' + row.id).flush(error('FORBIDDEN'), {
      status: 403,
      statusText: 'Forbidden',
    });
    await writing;
    await stable(f);
    expect(editor.open).toBeFalse();
    expect(editor.querySelector('dialog[open]')).toBeNull();
    expect(c.open()).toBeFalse();
    expect(c.pending()).toBeNull();
    expect(c.form.controls.name.value).toBe('');
    expect(c.error()).toContain('não está autorizada');
  });

  it('AC-R12-002-01: a context change clears the draft while discard confirmation is open', async () => {
    const f = await load();
    await begin(f, 'relations');
    f.componentInstance.meetingForm.setValue({ weekday: 'monday', startTime: '07:15' });
    f.detectChanges();
    const editor = f.nativeElement.querySelector('#lesson-editor') as HTMLDialogElement;
    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(editor.querySelector('dialog[open]')).not.toBeNull();
    session('student');
    await stable(f);
    expect(f.nativeElement.querySelector('dialog[open]')).toBeNull();
    expect(f.componentInstance.record).toBeNull();
    expect(f.componentInstance.meetingForm.getRawValue()).toEqual({ weekday: '', startTime: '' });
    expect(f.componentInstance.pending()).toBeNull();
    http.expectNone((request) => request.method !== 'GET');
  });

  it('FR015/D046: expiration cancels pending HTTP and removes old names, menus, drafts and modal', async () => {
    const f = await load();
    const trigger = f.nativeElement.querySelector('.action-trigger') as HTMLButtonElement;
    trigger.click();
    await stable(f);
    const work = f.componentInstance.begin('edit', row);
    const req = http.expectOne(origin + '/api/v1/lessons/' + row.id);
    auth.expire();
    await work;
    await stable(f);
    expect(req.cancelled).toBeTrue();
    expect(f.componentInstance.lessons()).toEqual([]);
    expect(f.componentInstance.profiles()).toEqual([]);
    expect(f.componentInstance.pending()).toBeNull();
    expect(f.componentInstance.open()).toBeFalse();
    expect(f.nativeElement.querySelector('[popover]:popover-open')).toBeNull();
    expect(f.nativeElement.textContent).not.toContain(teacher.displayName);
  });
});
