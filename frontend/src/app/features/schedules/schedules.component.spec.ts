import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Location } from '@angular/common';
import { HttpErrorResponse, provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { of, Subject as Stream, throwError } from 'rxjs';
import { Router } from '@angular/router';
import { SchedulesComponent } from './schedules.component';
import {
  Schedule,
  SchedulesApi,
  Envelope,
  EligiblePage,
  EligibleLesson,
} from './schedules-api.service';
import { AcademicApi, Curriculum, Subject, RecordData, Kind } from '../academic-structure';
import { LessonsApi, Lesson } from '../lessons';
import { PeopleApi, Profile, Membership } from '../users';
import { AuthService } from '../../core/services/auth.service';
import type { AcademicAttempt } from '../../core/services/academic-participation-api.service';
import type { FullRecognition } from './academic-recognition-api.service';
const grade: Schedule = {
  id: 'grade',
  studentId: 'student',
  student: { id: 'student', displayName: null },
  curriculumId: 'curriculum',
  lessonIds: [],
  state: 'active',
  version: 1,
};
const lesson: Lesson = {
  id: 'lesson',
  name: 'Aula',
  subjectId: 'subject',
  teacherId: 'teacher',
  teacher: { id: 'teacher', displayName: null },
  students: ['student'].map((id) => ({ id, displayName: null })),
  semester: 2,
  durationMinutes: 50,
  meetings: [{ id: 'meeting', weekday: 'monday', startTime: '08:00' }],
  studentIds: ['student'],
  state: 'active',
  version: 1,
};
const curriculum: Curriculum = {
  id: 'curriculum',
  name: 'Currículo',
  subjectIds: ['subject'],
  yearsToComplete: 1,
  state: 'active',
  version: 1,
};
const subject: Subject = {
  id: 'subject',
  name: 'Disciplina',
  description: '',
  state: 'active',
  version: 1,
};
const env = (data: Schedule): Envelope<Schedule> => ({ data, meta: { version: data.version } });
const page = (data = [lesson], next: string | null = null): EligiblePage => ({
  data,
  page: { next },
  period: { semester: 2, year: 2026 },
});
const failure = (status: number) => throwError(() => new HttpErrorResponse({ status }));
describe('FEAT-006 schedules interface', () => {
  let fixture: ComponentFixture<SchedulesComponent>,
    c: SchedulesComponent,
    api: jasmine.SpyObj<SchedulesApi>,
    lessons: jasmine.SpyObj<LessonsApi>,
    academic: jasmine.SpyObj<AcademicApi>,
    people: jasmine.SpyObj<PeopleApi>,
    changes: Stream<void>,
    context: ReturnType<typeof signal<{ organizationId: string; role: string }>>;
  beforeEach(async () => {
    changes = new Stream<void>();
    context = signal({ organizationId: 'A', role: 'student' });
    api = jasmine.createSpyObj<SchedulesApi>('schedules', [
      'all',
      'get',
      'create',
      'patch',
      'deactivate',
      'lesson',
      'eligible',
    ]);
    api.all.and.returnValue(of([grade]));
    api.get.and.returnValue(of(env(grade)));
    api.create.and.returnValue(of(env(grade)));
    api.patch.and.returnValue(of(env(grade)));
    api.lesson.and.returnValue(of(undefined));
    api.deactivate.and.returnValue(of(undefined));
    api.eligible.and.returnValue(of(page()));
    lessons = jasmine.createSpyObj<LessonsApi>('lessons', ['all', 'get']);
    lessons.all.and.returnValue(of([lesson]));
    lessons.get.and.returnValue(of({ data: lesson, meta: { version: 1 } }));
    academic = jasmine.createSpyObj<AcademicApi>('academic', ['all']);
    academic.all.and.callFake(<T extends RecordData>(kind: Kind) =>
      of((kind === 'curricula' ? [curriculum] : [subject]) as T[]),
    );
    people = jasmine.createSpyObj<PeopleApi>('people', ['profiles', 'people', 'memberships']);
    people.profiles.and.returnValue(
      of([
        {
          id: 'student',
          personId: 'person',
          role: 'student',
          state: 'active',
          version: 1,
        } as Profile,
      ]),
    );
    people.people.and.returnValue(of([]));
    people.memberships.and.returnValue(
      of([{ personId: 'person', role: 'student', state: 'active' } as Membership]),
    );
    await TestBed.configureTestingModule({
      imports: [SchedulesComponent],
      providers: [
        provideHttpClient(withXhr()),
        { provide: API_BASE_URL, useValue: 'http://schedule-api.test' },
        { provide: SchedulesApi, useValue: api },
        { provide: LessonsApi, useValue: lessons },
        { provide: AcademicApi, useValue: academic },
        { provide: PeopleApi, useValue: people },
        {
          provide: AuthService,
          useValue: { context, contextChanged: changes, logout: () => of(true) },
        },
        { provide: Router, useValue: { navigate: jasmine.createSpy().and.resolveTo(true) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(SchedulesComponent);
    c = fixture.componentInstance;
    await c.load();
  });
  async function open() {
    await c.begin('enroll', grade);
  }
  async function enrolled() {
    api.get.and.returnValue(of(env({ ...grade, lessonIds: ['lesson'], version: 2 })));
    api.eligible.and.returnValue(of(page([])));
    await c.enroll(lesson);
  }
  async function create() {
    context.set({ organizationId: 'A', role: 'master' });
    await c.load();
    await c.begin('create');
    c.form.setValue({ studentId: 'student', curriculumId: 'curriculum', lessonIds: [] });
  }
  it('AC-FR-008-03 never fetches student or people directories for student/teacher; worker is refused', async () => {
    expect(people.profiles).not.toHaveBeenCalled();
    await c.begin('create');
    expect(c.open()).toBeFalse();
    context.set({ organizationId: 'A', role: 'teacher' });
    await c.load();
    await open();
    expect(c.open()).toBeFalse();
    expect(api.eligible).not.toHaveBeenCalled();
    context.set({ organizationId: 'A', role: 'worker' });
    api.all.calls.reset();
    await c.load();
    expect(api.all).not.toHaveBeenCalled();
  });
  it('AC-FR-008-01/D037 confirms both grade and participation, preserves modal and removes option', async () => {
    await open();
    await enrolled();
    expect(api.lesson).toHaveBeenCalledOnceWith('grade', 'lesson', true, 1);
    expect(lessons.get).toHaveBeenCalledWith('lesson');
    expect(c.state()).toBe('success');
    expect(c.open()).toBeTrue();
    expect(c.options()).toEqual([]);
  });
  it('D038 blocks duplicate sends while writing and permits explicit close without reopening on response', async () => {
    await open();
    const delayed = new Stream<void>();
    api.lesson.and.returnValue(delayed);
    const writing = c.enroll(lesson);
    await c.enroll(lesson);
    expect(api.lesson).toHaveBeenCalledTimes(1);
    c.close();
    api.get.and.returnValue(of(env({ ...grade, lessonIds: ['lesson'], version: 2 })));
    delayed.next();
    delayed.complete();
    await writing;
    expect(c.open()).toBeFalse();
    expect(c.state()).toBe('success');
  });
  it('D038 follows cursor pages and preserves success feedback', async () => {
    api.eligible.and.returnValues(
      of(page([lesson], 'next')),
      of(page([{ ...lesson, id: 'other' }])),
    );
    await open();
    c.state.set('success');
    c.message.set('Matrícula efetivada');
    await c.page(1);
    expect(api.eligible.calls.mostRecent().args).toEqual(['grade', 'next']);
    expect(c.pageIndex()).toBe(1);
    expect(c.message()).toBe('Matrícula efetivada');
  });
  it('D038 adjusts an emptied last page without closing or erasing confirmation', async () => {
    api.eligible.and.returnValues(
      of(page([lesson], 'next')),
      of(page([{ ...lesson, id: 'other' }])),
      of(page([])),
      of(page([lesson])),
    );
    await open();
    await c.page(1);
    c.message.set('Operação confirmada');
    await c.catalog(1);
    expect(c.pageIndex()).toBe(0);
    expect(c.open()).toBeTrue();
    expect(c.message()).toBe('Operação confirmada');
  });
  it('AC-FR-008-04/D037 uses server period and true empty options without fictitious success', async () => {
    api.eligible.and.returnValue(of({ ...page([]), period: { year: 2030, semester: 1 } }));
    await open();
    expect(c.period()).toEqual({ year: 2030, semester: 1 });
    expect(c.options()).toEqual([]);
    expect(c.state()).toBe('ready');
    expect(api.lesson).not.toHaveBeenCalled();
  });
  it('D038 confirmed rejection preserves modal and permits correction', async () => {
    await open();
    api.lesson.and.returnValue(failure(422));
    await c.enroll(lesson);
    expect(c.open()).toBeTrue();
    expect(c.state()).toBe('ready');
    expect(c.message()).toContain('recusada');
    expect(c.pending()).toBeNull();
  });
  it('D038 presents a failed catalog refresh as error after confirmed enrollment, keeping modal and write result', async () => {
    await open();
    api.get.and.returnValue(of(env({ ...grade, lessonIds: ['lesson'], version: 2 })));
    api.eligible.and.returnValue(failure(500));
    await c.enroll(lesson);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const feedback = fixture.nativeElement.querySelector('dialog .notice') as HTMLElement;
    expect(c.state()).toBe('success');
    expect(c.open()).toBeTrue();
    expect(c.pending()).toBeNull();
    expect(feedback.textContent).toContain('Não foi possível consultar as aulas');
    expect(feedback.getAttribute('data-tone')).toBe('error');
    expect(feedback.getAttribute('data-tone')).not.toBe('success');
  });
  it('clears a legacy enrollment editor and its recovery when refreshing grades is forbidden', async () => {
    await open();
    api.lesson.and.returnValue(failure(0));
    await c.enroll(lesson);
    expect(c.pending()).not.toBeNull();
    api.all.and.returnValue(failure(403));
    await c.load();
    expect(c.open()).toBeFalse();
    expect(c.pending()).toBeNull();
    expect(c.record).toBeNull();
    expect(c.schedules()).toEqual([]);
  });

  it('honors a grades-list refusal that arrives after the confirmed enrollment updates the grade', async () => {
    await open();
    const gradesRefresh = new Stream<Schedule[]>();
    api.all.and.returnValue(gradesRefresh);
    const refresh = c.load();
    const current = { ...grade, lessonIds: [lesson.id], version: 2 };
    api.get.and.returnValue(of(env(current)));
    api.eligible.and.returnValue(of(page([])));

    await c.enroll(lesson);
    expect(c.schedules()).toEqual([current]);
    expect(c.message()).toContain('Operação confirmada');

    gradesRefresh.error(new HttpErrorResponse({ status: 403 }));
    await refresh;
    expect(c.open()).toBeFalse();
    expect(c.schedules()).toEqual([]);
    expect(c.pending()).toBeNull();
  });

  it('preserves the confirmed lesson detail against a list begun before enrollment', async () => {
    await open();
    const gradesRefresh = new Stream<Schedule[]>();
    api.all.and.returnValue(gradesRefresh);
    lessons.all.and.returnValue(of([]));
    const refresh = c.load();
    const current = { ...grade, lessonIds: [lesson.id], version: 2 };
    api.get.and.returnValue(of(env(current)));
    api.eligible.and.returnValue(of(page([])));

    await c.enroll(lesson);
    gradesRefresh.next([grade]);
    gradesRefresh.complete();
    await refresh;

    expect(c.schedules()).toEqual([current]);
    expect(c.model.lesson(lesson.id)).toEqual(lesson);
  });

  it('ignores a late detail when the grades list removes the grade during opening', async () => {
    const detail = new Stream<Envelope<Schedule>>();
    api.get.and.returnValue(detail);
    const opening = c.begin('enroll', grade);

    api.all.and.returnValue(of([]));
    await c.load();

    detail.next(env(grade));
    detail.complete();
    await opening;
    expect(c.open()).toBeFalse();
    expect(c.record).toBeNull();
    expect(api.eligible).not.toHaveBeenCalled();
  });

  it('D037/D038 unknown persists across close/reopen and recovers through BOTH real resources without rewriting', async () => {
    await open();
    api.lesson.and.returnValue(failure(0));
    await c.enroll(lesson);
    c.close();
    expect(c.pending()).not.toBeNull();
    c.resume();
    expect(c.open()).toBeTrue();
    await c.enroll(lesson);
    expect(api.lesson).toHaveBeenCalledTimes(1);
    api.get.and.returnValue(of(env({ ...grade, lessonIds: ['lesson'], version: 2 })));
    await c.check();
    expect(lessons.get).toHaveBeenCalledWith('lesson');
    expect(c.state()).toBe('unknown');
    expect(c.message()).toContain('pedido segue sem confirmação');
    expect(c.pending()?.target).toBe('lesson');
    expect(c.model.canStopTracking()).toBeTrue();
    c.model.stopTracking();
    expect(c.pending()).toBeNull();
    expect(c.open()).toBeFalse();
    expect(api.lesson).toHaveBeenCalledTimes(1);
  });
  it('keeps the authorized lesson detail when only the original grade no longer includes it', async () => {
    const otherGrade = { ...grade, id: 'other-grade', lessonIds: [lesson.id] };
    api.all.and.returnValue(of([grade, otherGrade]));
    await c.load();
    await open();
    api.lesson.and.returnValue(failure(0));
    await c.enroll(lesson);
    const refreshedLesson = { ...lesson, name: 'Aula em outra grade' };
    lessons.get.and.returnValue(of({ data: refreshedLesson, meta: { version: 1 } }));
    api.eligible.and.returnValue(of(page([])));

    await c.check();

    expect(c.schedules()).toContain(otherGrade);
    expect(c.model.lesson(lesson.id)).toEqual(refreshedLesson);
    expect(c.state()).toBe('unknown');
    expect(api.lesson).toHaveBeenCalledTimes(1);
  });
  it('D037 never treats a schedule entry alone as successful enrollment', async () => {
    await open();
    api.lesson.and.returnValue(failure(0));
    await c.enroll(lesson);
    api.get.and.returnValue(of(env({ ...grade, lessonIds: ['lesson'], version: 2 })));
    lessons.get.and.returnValue(failure(500));
    await c.check();
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
    expect(c.message()).not.toContain('confirmada');
  });
  it('D037 conflict requires grade AND participation consultation before explicit retry with fresh version', async () => {
    await open();
    api.lesson.and.returnValues(failure(409), of(undefined));
    await c.enroll(lesson);
    await c.enroll(lesson);
    expect(api.lesson).toHaveBeenCalledTimes(1);
    api.get.and.returnValue(of(env({ ...grade, version: 8 })));
    lessons.get.and.returnValue(failure(404));
    await c.check();
    expect(c.state()).toBe('verified');
    api.get.and.returnValue(of(env({ ...grade, version: 9, lessonIds: ['lesson'] })));
    lessons.get.and.returnValue(of({ data: lesson, meta: { version: 1 } }));
    await c.review();
    expect(api.lesson.calls.mostRecent().args).toEqual(['grade', 'lesson', true, 8]);
    expect(c.state()).toBe('success');
  });
  it('NFR002 clears pending context and ignores delayed write response after context/expiry', async () => {
    await open();
    const delayed = new Stream<void>();
    api.lesson.and.returnValue(delayed);
    const writing = c.enroll(lesson);
    changes.next();
    context.set({ organizationId: 'B', role: 'student' });
    delayed.next();
    delayed.complete();
    await writing;
    expect(c.schedules()).toEqual([]);
    expect(c.options()).toEqual([]);
    expect(c.open()).toBeFalse();
    expect(c.pending()).toBeNull();
    expect(c.message()).toBe('');
  });
  it('D038 discards a catalog response after closing or changing modal base', async () => {
    const delayed = new Stream<EligiblePage>();
    api.eligible.and.returnValue(delayed);
    const reading = open();
    await Promise.resolve();
    c.close();
    delayed.next(page());
    delayed.complete();
    await reading;
    expect(c.open()).toBeFalse();
    expect(c.options()).toEqual([]);
  });
  it('D046/AC-FR-008-01 creates using IDs, keeps success open and does not impose uniqueness by student', async () => {
    await create();
    await c.submit();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(c.open()).toBeTrue();
    expect(c.state()).toBe('success');
    await c.submit();
    expect(api.create).toHaveBeenCalledTimes(1);
    c.close();
    await create();
    await c.submit();
    expect(api.create).toHaveBeenCalledTimes(2);
  });
  it('D046 unknown creation consults and recovers same key, never adopts a matching existing grade', async () => {
    await create();
    api.create.and.returnValues(failure(0), of(env({ ...grade, id: 'new' })));
    await c.submit();
    const key = api.create.calls.first().args[1];
    c.close();
    c.resume();
    await c.check();
    expect(c.state()).toBe('verified');
    expect(api.create).toHaveBeenCalledTimes(1);
    api.get.and.returnValue(of(env({ ...grade, id: 'new' })));
    await c.review();
    expect(api.create.calls.mostRecent().args[1]).toBe(key);
    expect(c.record?.id).toBe('new');
  });
  it('D036 rejected curriculum switch preserves all associations and draft without success', async () => {
    context.set({ organizationId: 'A', role: 'master' });
    await c.load();
    await c.begin('edit', { ...grade, lessonIds: ['lesson'] });
    c.curricula.set([curriculum, { ...curriculum, id: 'new' }]);
    c.form.controls.curriculumId.setValue('new');
    api.patch.and.returnValue(failure(422));
    await c.submit();
    expect(api.patch).toHaveBeenCalledOnceWith('grade', 'new', 1);
    expect(c.form.controls.curriculumId.value).toBe('new');
    expect(c.open()).toBeTrue();
    expect(c.state()).toBe('ready');
  });
  it('D038 native modal starts at Fechar and restores opener after Escape', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const opener = fixture.nativeElement.querySelector('article button') as HTMLButtonElement;
    opener.focus();
    opener.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.open).toBeTrue();
    expect(document.activeElement).toBe(dialog.querySelector('.close-button'));
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

// PRD/REGRESSION FR-015: real components, services, router and HTTP; only API simulated.
describe('FEAT-006 HTTP integration, names and listing actions', () => {
  const origin = 'http://schedule-api.test';
  const id = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
  const studentRef = { id: id(2), displayName: 'Ana <img src=x> ' + 'Martins '.repeat(20) };
  const teacherRef = { id: id(3), displayName: 'Professor Silva' };
  const row: Schedule = {
    ...grade,
    id: id(1),
    studentId: studentRef.id,
    student: studentRef,
    curriculumId: id(4),
    lessonIds: [id(5)],
  };
  const lessonRow: Lesson = {
    ...lesson,
    id: id(5),
    teacherId: teacherRef.id,
    teacher: teacherRef,
    subjectId: id(6),
    studentIds: [studentRef.id],
    students: [studentRef],
    meetings: [{ id: id(7), weekday: 'monday', startTime: '08:00' }],
  };
  const option: EligibleLesson = {
    id: id(8),
    name: 'Aula elegível',
    teacherId: teacherRef.id,
    teacher: teacherRef,
    subjectId: lessonRow.subjectId,
    semester: 2,
    durationMinutes: 50,
    meetings: lessonRow.meetings,
  };
  const profile: Profile = {
    id: studentRef.id,
    personId: id(9),
    person: { id: id(9), displayName: 'Nome antigo do perfil' },
    role: 'student',
    paymentYear: 1200,
    state: 'active',
    version: 1,
  };
  const member: Membership = {
    id: id(10),
    personId: profile.personId,
    person: profile.person,
    email: 'student@example.test',
    role: 'student',
    state: 'active',
    effectiveAt: '2026-10-24T00:00:00Z',
    endedAt: null,
    version: 1,
  };
  let http: HttpTestingController, auth: AuthService;
  const envelope = (data: Schedule) => ({ data, meta: { version: data.version } });
  const catalog = (data = [option], next: string | null = null) => ({
    data,
    page: { next },
    period: { year: 2026, semester: 2 },
  });
  const api = (path: string) => origin + '/api/v1/' + path;
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SchedulesComponent],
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
  async function stable(f: ComponentFixture<SchedulesComponent>) {
    await f.whenStable();
    f.detectChanges();
  }
  function lists(rows = [row]) {
    const paths: [string, unknown[]][] = [
      ['schedules', rows],
      ['curricula', [{ ...curriculum, id: row.curriculumId, subjectIds: [lessonRow.subjectId] }]],
      ['subjects', [{ ...subject, id: lessonRow.subjectId }]],
      ['lessons', [lessonRow]],
    ];
    if (['master', 'administrator'].includes(auth.context()?.role ?? ''))
      paths.push(['profiles/student', [profile]], ['memberships', [member]]);
    for (const [path, data] of paths) {
      const r = http.expectOne((req) => req.url === api(path));
      expect(r.request.method).toBe('GET');
      expect(r.request.headers.get('Authorization')).toBe('Bearer synthetic-token');
      expect(r.request.params.get('page[size]')).toBe('100');
      r.flush({ data, page: { next: null } });
    }
    http.expectNone(api('people'));
  }
  async function load(rows = [row]) {
    const f = TestBed.createComponent(SchedulesComponent);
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
    f: ComponentFixture<SchedulesComponent>,
    mode: 'enroll' | 'edit' | 'compose' | 'deactivate',
    current = row,
  ) {
    const work = f.componentInstance.begin(mode, current);
    f.detectChanges();
    http.expectOne(api('schedules/' + current.id)).flush(envelope(current));
    await stable(f);
    if (mode === 'enroll') {
      const req = http.expectOne(
        (r) => r.url === api('schedules/' + current.id + '/eligible-lessons'),
      );
      expect(req.request.params.keys()).toEqual(['page[size]']);
      expect(req.request.params.get('page[size]')).toBe('5');
      req.flush(catalog());
    }
    await work;
    await stable(f);
  }
  const journeyPage = (data: unknown[], next: string | null = null) => ({ data, page: { next } });
  const firstJourney = {
    id: id(30), studentId: studentRef.id, curriculumId: row.curriculumId,
    enteredOn: '2026-02-01', currentOrdinal: 1, baseDate: '2026-02-01', baseOrdinal: 1,
    status: 'ongoing' as const, version: 3, policyId: id(31),
  };
  const secondJourney = { ...firstJourney, id: id(34), enteredOn: '2026-03-01' };
  const obligation = { id: id(36), subjectId: lessonRow.subjectId, subjectName: 'Disciplina', ordinal: 1, gradeCeiling: '10' };
  const partialObligation = { ...obligation, id: id(37), subjectName: 'Física' };
  const choice = {
    offeringId: id(35), lessonId: lessonRow.id, lessonName: lessonRow.name,
    subjectId: lessonRow.subjectId, subjectName: 'Disciplina', gradeCeiling: '10',
    lessonVersion: 2, intervalSummary: [], offeringContext: { curriculumName: 'Origem', cohort: 'A', ordinal: 2 },
  };
  const otherChoice = { ...choice, offeringId: id(38), lessonName: 'Outra aula' };
  const created = {
    id: id(39), version: 1, state: 'active' as const,
    journeyId: secondJourney.id, studentId: secondJourney.studentId,
    offeringId: choice.offeringId, lessonId: choice.lessonId, obligationId: obligation.id,
    destinationCurriculumId: secondJourney.curriculumId, originCurriculumId: id(33),
    participationFrom: secondJourney.enteredOn, localEvaluationIds: [], coveredEvaluationIds: [],
  };
  const ended = { ...created, state: 'ended', version: 2, endedOn: '2026-05-03' };
  const journeyPath = (journey: typeof firstJourney) => api('academic/journeys/' + journey.id);
  function respondJourney(journey: typeof firstJourney, attempts: unknown[] = [], results: unknown[] = [], lessons = [lessonRow], obligations = [obligation, partialObligation]) {
    http.expectOne(journeyPath(journey)).flush({ data: journey, meta: { version: journey.version } });
    http.expectOne((r) => r.url === journeyPath(journey) + '/obligations').flush(journeyPage(obligations));
    const request = http.expectOne((r) => r.method === 'GET' && r.url === api('academic/attempts'));
    expect(request.request.params.get('journeyId')).toBe(journey.id);
    request.flush(journeyPage(attempts));
    http.expectOne((r) => r.url === journeyPath(journey) + '/results').flush(journeyPage(results));
    http.expectOne((r) => r.url === api('lessons')).flush(journeyPage(lessons));
  }
  function journeyCatalogRequest(journey: typeof firstJourney, cursor: string | null = null) {
    return http.expectOne((r) => r.url === journeyPath(journey) + '/eligible-lessons' &&
      r.params.get('page[after]') === cursor);
  }

  async function leaveForConsultation() {
    session('student');
    const f = await load();
    const router = TestBed.inject(Router);
    spyOn(router, 'navigate').and.resolveTo(true);
    f.componentInstance.model.journey.set(secondJourney);
    f.componentInstance.model.obligations.set([obligation, partialObligation]);
    f.detectChanges();
    const trigger = f.nativeElement.querySelector(
      '[data-grade-obligation="' + obligation.id + '"]',
    ) as HTMLButtonElement;
    trigger.closest('details')!.open = true;
    trigger.click();
    expect(router.navigate).toHaveBeenCalledWith(['/consulta-academica'], {
      queryParams: { journeyId: secondJourney.id, obligationId: obligation.id },
      state: { gradesConsultationId: jasmine.any(String) },
    });
    f.destroy();
  }

  it('REGRESSION R14-EGM-08 / AC-003: discards the return origin after a new session in the same school and role', async () => {
    await leaveForConsultation();
    session('student');
    const returning = TestBed.createComponent(SchedulesComponent);
    returning.detectChanges();
    lists();
    http.expectNone((r) => r.url === api('academic/journeys'));
    await stable(returning);
    expect(returning.componentInstance.model.journey()).toBeNull();
    expect(returning.componentInstance.restoredConsultation()).toBeFalse();
    expect(TestBed.inject(Location).getState()).not.toEqual(
      jasmine.objectContaining({ gradesConsultationOrigin: jasmine.anything() }),
    );

    const model = returning.componentInstance.model;
    const loading = model.loadJourneys();
    http.expectOne((r) => r.url === api('academic/journeys')).flush(journeyPage([secondJourney]));
    await loading;
    const selecting = model.selectJourney(secondJourney.id);
    respondJourney(secondJourney);
    await selecting;
    await stable(returning);
    expect(model.obligations().map(({ id }) => id)).toContain(obligation.id);
    expect(returning.componentInstance.restoredConsultation()).toBeFalse();
  });

  it('AC-002: switches from the grade list to the weekly view and back without reloading', async () => {
    const f = await load();
    const root = f.nativeElement as HTMLElement;
    const list = root.querySelector<HTMLInputElement>('input[type=radio]:first-of-type')!;
    const radios = root.querySelectorAll<HTMLInputElement>('input[type=radio]');
    const hours = radios[1];
    expect(list.checked).toBeTrue();
    hours.click();
    await stable(f);
    expect(root.querySelector('[aria-label="Aulas e encontros da grade"]')).toBeNull();
    const week = root.querySelector('[aria-label="Grade semanal com rolagem"]');
    expect(week?.textContent).toContain('08:00');
    expect(week?.textContent).toContain('Segunda-feira');
    expect(week?.querySelector('td')?.textContent?.trim()).toBe(lessonRow.name);
    list.click();
    await stable(f);
    expect(root.querySelector('[aria-label="Aulas e encontros da grade"]')?.textContent)
      .toContain(lessonRow.name);
    expect(f.componentInstance.schedules().map(({ id }) => id)).toEqual([row.id]);
  });

  for (const hasAccess of [true, false]) {
    it('AC-003: revalidates the exact obligation before restoring the selection and focus, access=' + hasAccess, async () => {
      await leaveForConsultation();
      const returning = TestBed.createComponent(SchedulesComponent);
      returning.detectChanges();
      lists();
      http.expectOne((r) => r.url === api('academic/journeys'))
        .flush(journeyPage([firstJourney, secondJourney]));
      await stable(returning);
      respondJourney(secondJourney, [], [], [lessonRow], hasAccess ? [obligation] : [partialObligation]);
      await stable(returning);
      await stable(returning);
      expect(returning.componentInstance.restoredConsultation()).toBe(hasAccess);
      expect(returning.componentInstance.model.journey()?.id ?? null)
        .toBe(hasAccess ? secondJourney.id : null);
      const selector = hasAccess
        ? '[data-grade-obligation="' + obligation.id + '"]'
        : '[data-schedules-title]';
      expect(document.activeElement).toBe(returning.nativeElement.querySelector(selector));
    });
  }

  async function studentJourney() {
    session('student');
    const f = await load();
    const model = f.componentInstance.model;
    const loading = model.loadJourneys();
    http.expectOne((r) => r.url === api('academic/journeys')).flush(journeyPage([firstJourney, secondJourney]));
    await loading;
    const selecting = model.selectJourney(secondJourney.id);
    respondJourney(secondJourney, [ended]);
    await selecting;
    model.academicYear.setValue(2026);
    model.academicPeriod.setValue('2');
    const opening = model.openJourneyCatalog();
    const initial = journeyCatalogRequest(secondJourney);
    expect(initial.request.params.get('page[size]')).toBe('5');
    expect(initial.request.params.get('year')).toBe('2026');
    expect(initial.request.params.get('calendarPeriod')).toBe('2');
    initial.flush(journeyPage([otherChoice], 'second+/='));
    await opening;
    const paging = model.pageJourneyCatalog(1);
    journeyCatalogRequest(secondJourney, 'second+/=').flush(journeyPage([choice]));
    await paging;
    return { f, model };
  }
  it('AC-003 keeps Grades open during direct enrollment and restarts a stale cursor after confirmation', async () => {
    const { f, model } = await studentJourney();
    await stable(f);
    expect(f.nativeElement.textContent).toContain('Encerrada em 2026-05-03');
    const enroll = model.enrollInJourney(model.academicCatalog()[0]);
    await model.enrollInJourney(model.academicCatalog()[0]);
    const request = http.expectOne({ method: 'POST', url: api('academic/attempts') });
    expect(request.request.body).toEqual({
      journeyId: secondJourney.id, journeyVersion: secondJourney.version,
      offeringId: choice.offeringId, lessonId: choice.lessonId, lessonVersion: 2,
    });
    await stable(f);
    const root = f.nativeElement as HTMLElement;
    const dialog = root.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(dialog.textContent).toContain('Matriculando');
    const enrollButton = dialog.querySelector<HTMLButtonElement>('button[aria-label^=Matricular]')!;
    expect(enrollButton.getAttribute('matButton')).toBe('filled');
    expect(enrollButton.disabled).toBeTrue();
    request.flush({ data: created, meta: { version: 1 } }, {
      status: 201, statusText: 'Created',
      headers: { ETag: '"1"', 'Operation-Receipt': '/operation-receipts/' + id(40) },
    });
    await stable(f);
    const currentLesson = { ...lessonRow, name: 'Aula matriculada em leitura atual' };
    respondJourney({ ...secondJourney, version: 4 }, [created], [], [currentLesson]);
    journeyCatalogRequest(secondJourney, 'second+/=').flush({
      error: { code: 'CURSOR_STALE', message: 'Cursor vencido' },
    }, { status: 409, statusText: 'Conflict' });
    await stable(f);
    journeyCatalogRequest(secondJourney).flush(journeyPage([otherChoice]));
    await enroll;
    expect(model.journeyCatalogPosition()?.index).toBe(0);
    expect(model.academicCatalog()).toEqual([otherChoice]);
    expect(model.activeJourneyLessons().map((row) => row.id)).toEqual([lessonRow.id]);
    expect(model.journeyLesson(lessonRow.id)?.name).toBe(currentLesson.name);
    expect(model.journeyCatalogOpen()).toBeTrue();
    model.closeJourneyCatalog();
    expect(model.journey()?.id).toBe(secondJourney.id);
  });
  for (const newerSelection of [false, true]) {
    it(`AC-003 preserves the latest authorized journey when selection overlaps confirmation (${newerSelection})`, async () => {
      const { f, model } = await studentJourney();
      const enrollment = model.enrollInJourney(model.academicCatalog()[0]);
      const write = http.expectOne({ method: 'POST', url: api('academic/attempts') });
      model.closeJourneyCatalog();
      const away = model.selectJourney(firstJourney.id);
      respondJourney(firstJourney);
      await away;
      const respondWrite = () => write.flush({ data: created, meta: { version: 1 } }, {
        status: 201, statusText: 'Created',
        headers: { ETag: '"1"', 'Operation-Receipt': '/operation-receipts/' + id(40) },
      });
      if (newerSelection) {
        respondWrite();
        await stable(f);
      }
      const early = http.match(r => r.method === 'GET' && !r.url.endsWith('/eligible-lessons'));
      const selection = model.selectJourney(secondJourney.id);
      const finishRead = (requests: typeof early, version: number, rows: unknown[]) => {
        for (const request of requests) {
          const url = request.request.url;
          if (url === journeyPath(secondJourney)) request.flush({
            data: { ...secondJourney, version }, meta: { version },
          });
          else if (url.endsWith('/obligations')) request.flush(journeyPage([obligation]));
          else if (url.endsWith('/attempts')) request.flush(journeyPage(rows));
          else if (url.endsWith('/lessons')) request.flush(journeyPage([lessonRow]));
          else request.flush(journeyPage([]));
        }
      };
      if (newerSelection) {
        respondJourney({ ...secondJourney, version: 5 }, [ended]);
        await selection;
        finishRead(early, 4, [created]);
      } else {
        const delayed = http.match(r => r.method === 'GET');
        respondWrite();
        await stable(f);
        respondJourney({ ...secondJourney, version: 4 }, [created]);
        journeyCatalogRequest(secondJourney, 'second+/=').flush(journeyPage([otherChoice]));
        await enrollment;
        finishRead(delayed, 3, []);
        await selection;
      }
      if (newerSelection) {
        journeyCatalogRequest(secondJourney, 'second+/=').flush(journeyPage([otherChoice]));
        await enrollment;
      }
      expect(model.journey()?.version).toBe(newerSelection ? 5 : 4);
      expect(model.attempts().map(row => row.state)).toEqual([newerSelection ? 'ended' : 'active']);
      expect(model.enrollment()).toBeNull();
    });
  }

  for (const status of [403, 404]) {
    it(`reconciles a newer selection with an older enrollment refresh returning ${status}`, async () => {
      const { f, model } = await studentJourney();
      const enrollment = model.enrollInJourney(model.academicCatalog()[0]);
      const write = http.expectOne({ method: 'POST', url: api('academic/attempts') });
      model.closeJourneyCatalog();
      const away = model.selectJourney(firstJourney.id);
      respondJourney(firstJourney);
      await away;

      write.flush({ data: created, meta: { version: 1 } }, {
        status: 201, statusText: 'Created',
        headers: { ETag: '"1"', 'Operation-Receipt': '/operation-receipts/' + id(40) },
      });
      await stable(f);
      const delayed = http.match(r => r.method === 'GET');
      const returning = model.selectJourney(secondJourney.id);
      respondJourney({ ...secondJourney, version: 5 }, [ended]);
      await returning;

      for (const req of delayed) {
        if (req.cancelled) continue;
        if (req.request.url === journeyPath(secondJourney)) {
          req.flush({ error: { code: status === 404 ? 'NOT_FOUND' : 'FORBIDDEN', message: 'Percurso indisponível' } },
            { status, statusText: status === 404 ? 'Not Found' : 'Forbidden' });
        } else req.flush(journeyPage(req.request.url.endsWith('/eligible-lessons') ? [otherChoice] : []));
      }
      await enrollment;
      if (status === 404) {
        expect(model.journey()?.id).toBe(secondJourney.id);
        expect(model.journey()?.version).toBe(5);
        expect(model.attempts().map(row => row.state)).toEqual(['ended']);
        expect(model.enrollment()?.outcome).toBe('confirmed');
        expect(model.enrollmentMessage()).toContain('Atualização da grade pendente');
      } else {
        expect(model.journey()).toBeNull();
        expect(model.attempts()).toEqual([]);
        expect(model.enrollment()).toBeNull();
        expect(model.enrollmentMessage()).toContain('não está disponível');
      }
      http.expectNone(r => r.method === 'POST');
    });
  }

  it('AC-003 restores only authorized original enrollment references after a context change', async () => {
    const { f, model } = await studentJourney();
    const enrollment = model.enrollInJourney(model.academicCatalog()[0]);
    const write = http.expectOne({ method: 'POST', url: api('academic/attempts') });
    const key = write.request.headers.get('Idempotency-Key');
    write.error(new ProgressEvent('error'));
    await enrollment;
    session('worker');
    expect(model.enrollment()).toBeNull();
    session('student');
    const unauthorized = model.loadJourneys();
    http.expectOne(r => r.url === api('academic/journeys')).flush(journeyPage([
      { ...secondJourney, studentId: id(85) },
    ]));
    await unauthorized;
    expect(model.enrollment()).toBeNull();
    const authorized = model.loadJourneys();
    http.expectOne(r => r.url === api('academic/journeys')).flush(journeyPage([secondJourney]));
    await authorized;
    expect(model.enrollment()?.journey.id).toBe(secondJourney.id);
    const recovery = model.checkEnrollment();
    const receipt = http.expectOne(r => r.url === api('operation-receipts'));
    expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
    receipt.flush({ error: { code: 'OPERATION_PENDING', message: 'Pendente' } }, {
      status: 409, statusText: 'Conflict',
    });
    await recovery;
    await stable(f);
    http.expectNone(r => r.method === 'POST');
  });

  it('AC-003 refreshes a refused enrollment, keeping the modal and falling back from an empty last page', async () => {
    const { f, model } = await studentJourney();
    const enroll = model.enrollInJourney(model.academicCatalog()[0]);
    http.expectOne({ method: 'POST', url: api('academic/attempts') }).flush({
      error: { code: 'ATTEMPT_NOT_ELIGIBLE', message: 'Choque superveniente' },
    }, { status: 409, statusText: 'Conflict' });
    await stable(f);
    respondJourney(secondJourney, [ended]);
    journeyCatalogRequest(secondJourney, 'second+/=').flush(journeyPage([]));
    await stable(f);
    journeyCatalogRequest(secondJourney).flush(journeyPage([otherChoice]));
    await enroll;
    expect(model.journeyCatalogOpen()).toBeTrue();
    expect(model.enrollment()).toBeNull();
    expect(model.academicCatalog()).toEqual([otherChoice]);
    expect(model.activeJourneyLessons()).toEqual([]);
    expect(model.enrollmentMessage()).toContain('recusada');
  });
  it('AC-003 recovers the original second-page receipt with another journey selected, without resending', async () => {
    const { f, model } = await studentJourney();
    const enroll = model.enrollInJourney(model.academicCatalog()[0]);
    const write = http.expectOne({ method: 'POST', url: api('academic/attempts') });
    const key = write.request.headers.get('Idempotency-Key');
    write.error(new ProgressEvent('error'));
    await enroll;
    model.closeJourneyCatalog();
    const selecting = model.selectJourney(firstJourney.id);
    respondJourney(firstJourney);
    await selecting;
    const lookup = () => {
      const work = model.checkEnrollment();
      const receipt = http.expectOne((r) => r.url === api('operation-receipts'));
      expect(receipt.request.method).toBe('GET');
      expect(receipt.request.body).toBeNull();
      expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
      expect(receipt.request.params.get('method')).toBe('POST');
      expect(receipt.request.params.get('path')).toBe('/api/v1/academic/attempts');
      return { work, receipt };
    };
    for (const [status, code] of [[409, 'OPERATION_PENDING'], [404, 'RECEIPT_UNAVAILABLE']] as const) {
      const { work, receipt } = lookup();
      receipt.flush({ error: { code, message: code } }, { status, statusText: code });
      if (status === 404) {
        await stable(f);
        http.expectOne(journeyPath(secondJourney)).flush({
          data: secondJourney, meta: { version: secondJourney.version },
        });
      }
      await work;
      expect(model.enrollment()?.outcome).toBe('unknown');
      expect(model.journey()?.id).toBe(firstJourney.id);
    }
    const { work, receipt } = lookup();
    receipt.flush({ data: {
      receiptId: id(40), operationId: 'createAcademicAttempt', state: 'committed',
      committedAt: '2026-03-02T12:00:00Z', expiresAt: '2026-03-03T12:00:00Z',
      resourceIds: [created.id, secondJourney.id, choice.offeringId, choice.lessonId], result: created,
    }, meta: { version: 1 } });
    await stable(f);
    respondJourney({ ...secondJourney, version: 4 }, [ended]);
    journeyCatalogRequest(secondJourney, 'second+/=').flush(journeyPage([choice]));
    await work;
    expect(model.journey()?.id).toBe(firstJourney.id);
    expect(model.attempts()).toEqual([]);
    expect(model.enrollment()).toBeNull();
    expect(model.enrollmentMessage()).toContain('Matrícula confirmada');
    http.expectNone((r) => r.method === 'POST');
  });
  it('retains only the legacy target for the original grade owner across contexts', async () => {
    session('student');
    const f = await load();
    await begin(f, 'enroll');
    const model = f.componentInstance.model;
    const enrollment = model.enroll(option);
    http.expectOne(api('schedules/' + row.id + '/lessons/' + option.id)).error(new ProgressEvent('error'));
    await enrollment;
    session('worker');
    expect(model.pending()).toBeNull();
    session('student');
    let reading = model.load();
    lists([{ ...row, studentId: id(85) }]);
    await reading;
    expect(model.pending()).toBeNull();
    reading = model.load();
    lists([row]);
    await reading;
    expect(model.pending()?.target).toBe(option.id);
    expect(model.pending()?.record?.id).toBe(row.id);
    expect(model.state()).toBe('unknown');
    http.expectNone(req => req.method === 'PUT' || req.url.endsWith('/operation-receipts'));
  });

  it('AC-003 keeps a definitive refusal blocked until its exact offer is revalidated', async () => {
    const { f, model } = await studentJourney();
    const work = model.enrollInJourney(model.academicCatalog()[0]);
    const write = http.expectOne({ method: 'POST', url: api('academic/attempts') });
    const originalKey = write.request.headers.get('Idempotency-Key');
    write.flush({ error: { code: 'VALIDATION_ERROR', message: 'Versão da aula recusada' } },
      { status: 422, statusText: 'Unprocessable Entity' });
    await stable(f);
    journeyPathFailure(500);
    journeyCatalogRequest(secondJourney, 'second+/=').flush(journeyPage([choice]));
    await work;
    expect(model.enrollment()?.outcome).toBe('refused');
    expect(model.enrollmentMessage()).toContain('Atualização da grade pendente');
    await model.enrollInJourney(model.academicCatalog()[0]);
    http.expectNone((r) => r.method === 'POST');
    const refreshing = model.checkEnrollment();
    respondJourney({ ...secondJourney, version: 4 }, [ended]);
    const eligible = { ...choice, lessonVersion: 3 };
    journeyCatalogRequest(secondJourney, 'second+/=').flush(journeyPage([eligible]));
    await refreshing;
    http.expectNone((r) => r.method === 'POST' || r.url.includes('/operation-receipts'));
    const retry = model.enrollInJourney(model.academicCatalog()[0]);
    const nextWrite = http.expectOne({ method: 'POST', url: api('academic/attempts') });
    expect(nextWrite.request.headers.get('Idempotency-Key')).not.toBe(originalKey);
    expect(nextWrite.request.body.lessonVersion).toBe(3);
    expect(nextWrite.request.body.journeyVersion).toBe(4);
    nextWrite.error(new ProgressEvent('error'));
    await retry;

    function journeyPathFailure(status: number) {
      const requests = http.match((r) => r.url === journeyPath(secondJourney) ||
        r.url === journeyPath(secondJourney) + '/obligations' ||
        r.url === journeyPath(secondJourney) + '/results' ||
        (r.method === 'GET' && r.url === api('academic/attempts')) ||
        r.url === api('lessons'));
      const detail = requests.find((request) => request.request.url === journeyPath(secondJourney))!;
      detail.flush({ error: { code: 'INTERNAL_ERROR', message: 'Leitura indisponível' } },
        { status, statusText: 'Unavailable' });
      expect(requests.filter((request) => request !== detail).every((request) => request.cancelled))
        .toBeTrue();
    }
  });

  it('AC-003 distinguishes an ordinary page conflict from a stale cursor', async () => {
    const { model } = await studentJourney();
    const back = model.pageJourneyCatalog(-1);
    journeyCatalogRequest(secondJourney).flush(journeyPage([otherChoice], 'unchanged'));
    await back;
    const next = model.pageJourneyCatalog(1);
    journeyCatalogRequest(secondJourney, 'unchanged').flush({
      error: { code: 'VERSION_CONFLICT', message: 'Conflito distinto' },
    }, { status: 409, statusText: 'Conflict' });
    await next;
    expect(model.journeyCatalogError()).toContain('Não foi possível consultar as aulas');
    expect(model.journeyCatalogPosition()?.index).toBe(0);
    expect(model.academicCatalog()).toEqual([otherChoice]);
    http.expectNone((r) => r.url.endsWith('/eligible-lessons'));
  });
  it('AC-003 discards a late write response after an authorized journey list removes its origin', async () => {
    const { model } = await studentJourney();
    const work = model.enrollInJourney(model.academicCatalog()[0]);
    const write = http.expectOne({ method: 'POST', url: api('academic/attempts') });
    model.closeJourneyCatalog();
    const choosing = model.selectJourney(firstJourney.id);
    respondJourney(firstJourney);
    await choosing;
    const reloading = model.loadJourneys();
    http.expectOne((r) => r.url === api('academic/journeys')).flush(journeyPage([firstJourney]));
    await reloading;
    write.flush({ data: created, meta: { version: 1 } }, {
      status: 201, statusText: 'Created',
      headers: { ETag: '"1"', 'Operation-Receipt': '/operation-receipts/' + id(40) },
    });
    await work;
    expect(model.journey()?.id).toBe(firstJourney.id);
    expect(model.enrollment()).toBeNull();
    expect(model.enrollmentOrigin()).toBeNull();
    expect(model.enrollmentMessage()).toContain('não está disponível');
    http.expectNone((r) => r.url.startsWith(journeyPath(secondJourney)));
  });
  it('AC-003 clears recovery when a safe receipt 404 is followed by refusal of the original journey', async () => {
    const { f, model } = await studentJourney();
    const enrolling = model.enrollInJourney(model.academicCatalog()[0]);
    http.expectOne({ method: 'POST', url: api('academic/attempts') }).error(new ProgressEvent('error'));
    await enrolling;
    model.closeJourneyCatalog();
    const choosing = model.selectJourney(firstJourney.id);
    respondJourney(firstJourney);
    await choosing;
    const work = model.checkEnrollment();
    http.expectOne((r) => r.url === api('operation-receipts')).flush({
      error: { code: 'RECEIPT_UNAVAILABLE', message: 'Recibo indisponível' },
    }, { status: 404, statusText: 'Not Found' });
    await stable(f);
    http.expectOne(journeyPath(secondJourney)).flush({
      error: { code: 'NOT_FOUND', message: 'Percurso indisponível' },
    }, { status: 404, statusText: 'Not Found' });
    await work;
    expect(model.enrollment()).toBeNull();
    expect(model.journeys().map((row) => row.id)).toEqual([firstJourney.id]);
    expect(model.journey()?.id).toBe(firstJourney.id);
    http.expectNone((r) => r.method === 'POST');
  });
  it('AC-003 ignores a delayed catalog page after the student selects a different journey', async () => {
    const { model } = await studentJourney();
    const paging = model.pageJourneyCatalog(-1);
    const oldPage = journeyCatalogRequest(secondJourney);
    const selecting = model.selectJourney(firstJourney.id);
    const partial = {
      ...created, id: id(41), journeyId: firstJourney.id, obligationId: partialObligation.id,
      coveredEvaluationIds: [id(42)],
    };
    respondJourney(firstJourney, [partial], [
      { journeyId: firstJourney.id, obligationId: obligation.id, sourceKind: 'full_recognition' },
      { journeyId: firstJourney.id, obligationId: partialObligation.id, attemptId: partial.id,
        sourceKind: 'partial_entry' },
    ]);
    await selecting;
    const opening = model.openJourneyCatalog();
    journeyCatalogRequest(firstJourney).flush(journeyPage([]));
    await opening;
    oldPage.flush(journeyPage([otherChoice]));
    await paging;
    expect(model.academicCatalog()).toEqual([]);
    expect(model.journeyCatalogPosition()?.scope.journeyId).toBe(firstJourney.id);
    expect(model.fullRecognition(obligation.id)?.sourceKind).toBe('full_recognition');
    expect(model.fullRecognition(partialObligation.id)).toBeUndefined();
    expect(model.attempts()).toEqual([partial]);
    expect(model.journeyResults().find((row) => row.sourceKind === 'partial_entry')?.attemptId)
      .toBe(partial.id);
  });
  it('AC-R12-006-05 renders and submits separate coverage for evaluations of the same type', async () => {
    const f = await load();
    const model = f.componentInstance.model;
    const journey = {
      id: id(60),
      studentId: studentRef.id,
      curriculumId: row.curriculumId,
      enteredOn: '2026-02-01',
      currentOrdinal: 1,
      baseDate: '2026-02-01',
      baseOrdinal: 1,
      status: 'ongoing' as const,
      version: 3,
      policyId: id(61),
    };
    const candidate = {
      offeringId: id(62),
      lessonId: lessonRow.id,
      lessonName: lessonRow.name,
      subjectId: lessonRow.subjectId,
      subjectName: 'Disciplina',
      gradeCeiling: '10',
      lessonVersion: 2,
      intervalSummary: [],
    };
    const offering = {
      id: candidate.offeringId,
      cohort: 'Turma A',
      state: 'open',
      version: 4,
      startsOn: '2026-02-01',
      endsOn: '2026-07-31',
    };
    const obligationId = id(63);
    const local = { id: id(64), lessonId: candidate.lessonId, type: 'Prova', maxScore: 10, state: 'active' };
    const covered = { ...local, id: id(65), maxScore: 20 };
    model.journey.set(journey);
    model.obligations.set([
      {
        id: obligationId,
        subjectId: candidate.subjectId,
        subjectName: candidate.subjectName,
        ordinal: 1,
        gradeCeiling: '10',
      },
    ]);

    const opening = model.openJourneyEditor('matricula', candidate);
    http.expectOne(api('academic/offerings/' + offering.id)).flush({ data: offering, meta: { version: 4 } });
    http.expectOne((request) => request.url === api('evaluations')).flush({
      data: [local, covered],
      page: { next: null },
    });
    await opening;
    await stable(f);
    const localSelect = f.nativeElement.querySelector(
      'select[formcontrolname="localEvaluationIds"]',
    ) as HTMLSelectElement;
    const coveredSelect = f.nativeElement.querySelector(
      'select[formcontrolname="coveredEvaluationIds"]',
    ) as HTMLSelectElement;
    for (const select of [localSelect, coveredSelect]) {
      const options = [...select.options].map((option) => option.textContent?.trim());
      expect(options).toEqual([
        'Prova · máximo 10 · ' + local.id,
        'Prova · máximo 20 · ' + covered.id,
      ]);
    }
    localSelect.options[1].selected = false;
    localSelect.dispatchEvent(new Event('change'));
    coveredSelect.options[1].selected = true;
    coveredSelect.dispatchEvent(new Event('change'));
    model.participationForm.controls.participationFrom.setValue('2026-03-01');

    const submitting = model.submitAcademicEditor();
    const request = http.expectOne({ url: api('academic/attempts'), method: 'POST' });
    expect(request.request.body).toEqual({
      journeyId: journey.id,
      journeyVersion: journey.version,
      offeringId: offering.id,
      offeringVersion: offering.version,
      lessonId: candidate.lessonId,
      lessonVersion: candidate.lessonVersion,
      obligationId,
      participationFrom: '2026-03-01',
      localEvaluationIds: [local.id],
      coveredEvaluationIds: [covered.id],
    });
    request.flush(
      { error: { code: 'VALIDATION_ERROR', message: 'Recusa confirmada' } },
      { status: 422, statusText: 'Unprocessable Entity' },
    );
    await submitting;
  });

  it('AC-R12-002-02 preserves the original request after an inconsistent canonical write response', async () => {
    const f = await load();
    const model = f.componentInstance.model;
    await model.openJourneyEditor('ingresso');
    const draft = { studentId: row.studentId, curriculumId: row.curriculumId, enteredOn: '2026-02-01' };
    model.journeyForm.setValue(draft);
    const saved = {
      ...draft,
      id: id(52),
      status: 'ongoing',
      version: 1,
      baseDate: draft.enteredOn,
      baseOrdinal: 1,
      currentOrdinal: 1,
      policyId: id(53),
    };
    const writing = model.submitAcademicEditor();
    const post = http.expectOne({ url: api('academic/journeys'), method: 'POST' });
    const key = post.request.headers.get('Idempotency-Key');
    post.flush(
      { data: saved, meta: { version: 1 } },
      { status: 201, statusText: 'Created', headers: { ETag: '"2"' } },
    );
    await writing;
    expect(model.academicMessage()).toContain('Resultado desconhecido');
    expect(model.academicPending()?.command.key).toBe(key ?? undefined);
    expect(model.journeyForm.getRawValue()).toEqual(draft);
    const checking = model.checkAcademicReceipt();
    const receipt = http.expectOne((r) => r.url === api('operation-receipts'));
    expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
    expect(receipt.request.params.get('path')).toBe('/api/v1/academic/journeys');
    receipt.flush({
      data: {
        receiptId: id(54),
        operationId: 'createAcademicJourney',
        state: 'committed',
        committedAt: '2026-11-26T12:00:00Z',
        expiresAt: '2026-11-27T12:00:00Z',
        resourceIds: [saved.id],
        result: saved,
      },
      meta: { version: 1 },
    });
    const page = { data: [], page: { next: null } };
    await stable(f);
    http
      .expectOne((request) => request.url === api('academic/journeys') && request.method === 'GET')
      .flush({ ...page, data: [saved] });
    http.expectOne((request) => request.url === api('academic/curriculum-options')).flush(page);
    await stable(f);
    http.expectOne(api('academic/journeys/' + saved.id)).flush({ data: saved, meta: { version: 1 } });
    http.expectOne((r) => r.url === api('academic/journeys/' + saved.id + '/adjustments')).flush(page);
    http.expectOne((r) => r.url === api('academic/journeys/' + saved.id + '/obligations')).flush(page);
    http.expectOne((r) => r.url === api('academic/attempts')).flush(page);
    await checking;
    expect(model.academicPending()).toBeNull();
    expect(model.journey()?.id).toBe(saved.id);
    await stable(f);
    const editor = f.nativeElement.querySelector('#academic-journey-editor') as HTMLDialogElement;
    expect(editor.open).toBeTrue();
    expect(editor.textContent).toContain('Operação confirmada.');
    expect(editor.querySelector('button[type="submit"]')).toBeNull();
    await model.submitAcademicEditor();
    http.expectNone((r) => r.method === 'POST');
    editor.querySelector<HTMLButtonElement>('.close-button')?.click();
    await stable(f);
    expect(model.academicEditor()).toBeNull();
    expect(f.nativeElement.querySelector('#academic-journey-editor-discard[open]')).toBeNull();
  });

  it('AC-R12-002-03 recovers the editor after a confirmed rejection arrives after closing', async () => {
    const f = await load();
    const model = f.componentInstance.model;
    await model.openJourneyEditor('ingresso');
    const draft = {
      studentId: row.studentId,
      curriculumId: row.curriculumId,
      enteredOn: '2026-02-01',
    };
    model.journeyForm.setValue(draft);
    const submitting = model.submitAcademicEditor();
    const request = http.expectOne({ url: api('academic/journeys'), method: 'POST' });
    model.closeAcademicEditor();
    expect(model.academicEditor()).toBeNull();
    expect(model.recoveredDraft()).toBeNull();
    request.flush(
      { error: { code: 'JOURNEY_REJECTED', message: 'Recusa confirmada' } },
      { status: 422, statusText: 'Unprocessable Entity' },
    );
    await submitting;
    await stable(f);
    button(f.nativeElement, 'Retomar rascunho').click();
    expect(model.academicEditor()).toBe('ingresso');
    expect(model.journeyForm.getRawValue()).toEqual(draft);
    expect(model.academicDraftChanged()).toBeTrue();
    expect(model.academicPending()).toBeNull();
    http.expectNone((r) => r.method === 'POST');
  });
  it('AC-R12-002-03 restores the original journey before reopening a rejected placement draft', async () => {
    const f = await load();
    const model = f.componentInstance.model;
    const original = {
      id: id(50),
      studentId: studentRef.id,
      curriculumId: row.curriculumId,
      enteredOn: '2026-02-01',
      baseDate: '2026-02-01',
      baseOrdinal: 1,
      currentOrdinal: 1,
      version: 3,
      policyId: id(51),
      status: 'ongoing' as const,
    };
    const other = { ...original, id: id(52), version: 4 };
    model.journeys.set([original, other]);
    model.journey.set(original);
    await model.openJourneyEditor('enquadramento');
    const draft = { baseDate: '2026-03-01', baseOrdinal: 2, reason: 'Ajuste documentado' };
    model.placementForm.setValue(draft);
    const submitting = model.submitAcademicEditor();
    const first = http.expectOne({
      url: api('academic/journeys/' + original.id + '/adjustments'),
      method: 'POST',
    });
    model.closeAcademicEditor();
    first.flush(
      { error: { code: 'PLACEMENT_REJECTED', message: 'Recusa confirmada' } },
      { status: 422, statusText: 'Unprocessable Entity' },
    );
    await submitting;
    model.journey.set(other);
    const resuming = model.resumeAcademicDraft();
    const page = { data: [], page: { next: null } };
    http
      .expectOne(api('academic/journeys/' + original.id))
      .flush({ data: original, meta: { version: 3 } });
    http
      .expectOne((r) => r.url === api('academic/journeys/' + original.id + '/obligations'))
      .flush(page);
    http
      .expectOne((r) => r.url === api('academic/journeys/' + original.id + '/adjustments'))
      .flush(page);
    http
      .expectOne(
        (r) => r.url === api('academic/attempts') && r.params.get('journeyId') === original.id,
      )
      .flush(page);
    await resuming;
    expect(model.journey()?.id).toBe(original.id);
    expect(model.academicEditor()).toBe('enquadramento');
    expect(model.placementForm.getRawValue()).toEqual(draft);
    http.expectNone((r) => r.method === 'POST');
  });
  it('AC-FR-015-03/04/05: names are primary text with secondary identity, no directory, current detail overrides stale profile', async () => {
    const f = await load();
    const root = f.nativeElement as HTMLElement;
    expect(root.querySelector('article h3')!.textContent).toContain(studentRef.displayName);
    expect(root.querySelector('article')!.textContent).toContain(row.studentId);
    expect(root.querySelector('article td:nth-child(3)')!.textContent).toContain(
      teacherRef.displayName,
    );
    expect(root.querySelector('article img')).toBeNull();
    await begin(f, 'edit', { ...row, student: { id: studentRef.id, displayName: null } });
    expect((root.querySelector('dialog input[readonly]') as HTMLInputElement).value).toBe(
      'Nome indisponível',
    );
    expect(root.querySelector('dialog')!.textContent).not.toContain('Nome antigo do perfil');
    f.destroy();
  });
  it('AC-FR-015-05: follows schedule and profile pages, preserving homonyms and null labels', async () => {
    const f = TestBed.createComponent(SchedulesComponent);
    f.detectChanges();
    http
      .expectOne((r) => r.url === api('schedules'))
      .flush({ data: [row], page: { next: 'schedule+cursor' } });
    http
      .expectOne((r) => r.params.get('page[after]') === 'schedule+cursor')
      .flush({
        data: [
          {
            ...row,
            id: id(11),
            studentId: id(12),
            student: { id: id(12), displayName: studentRef.displayName },
          },
        ],
        page: { next: null },
      });
    http
      .expectOne((r) => r.url === api('profiles/student'))
      .flush({ data: [profile], page: { next: 'profile-cursor' } });
    http
      .expectOne((r) => r.params.get('page[after]') === 'profile-cursor')
      .flush({
        data: [
          { ...profile, id: id(12), personId: id(13), person: { id: id(13), displayName: null } },
        ],
        page: { next: null },
      });
    for (const [path, data] of [
      ['curricula', []],
      ['subjects', []],
      ['lessons', []],
      ['memberships', [member]],
    ] as [string, unknown[]][])
      http.expectOne((r) => r.url === api(path)).flush({ data, page: { next: null } });
    await stable(f);
    expect(f.nativeElement.querySelectorAll('article')).toHaveSize(2);
    expect(f.componentInstance.profiles()).toHaveSize(2);
    expect(f.nativeElement.textContent).toContain(id(12));
    http.expectNone(api('people'));
    f.destroy();
  });
  it('listing-actions/D046: manager menu, keyboard Escape and modal return focus, neutral single action and no empty menu', async () => {
    const f = await load();
    const root = f.nativeElement as HTMLElement;
    expect(button(root, 'Criar grade').classList.contains('primary')).toBeTrue();
    const trigger = root.querySelector<HTMLButtonElement>('.action-trigger')!;
    expect(trigger.getAttribute('aria-label')).toContain(studentRef.displayName);
    trigger.focus();
    trigger.click();
    await stable(f);
    const menu = root.querySelector<HTMLElement>('[popover]')!;
    expect(menu.matches(':popover-open')).toBeTrue();
    expect(menu.querySelectorAll('button')).toHaveSize(3);
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(button(menu, 'Inativar grade'));
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await stable(f);
    expect(menu.matches(':popover-open')).toBeFalse();
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    await stable(f);
    button(menu, 'Editar grade').click();
    await stable(f);
    http.expectOne(api('schedules/' + row.id)).flush(envelope(row));
    await stable(f);
    expect(root.querySelector('dialog')?.hasAttribute('open')).toBeTrue();
    expect(document.activeElement).toBe(root.querySelector('select[name=curriculumId]'));
    button(root.querySelector('dialog')!, 'Fechar').click();
    await stable(f);
    expect(document.activeElement).toBe(trigger);
    session('student');
    await stable(f);
    const work = f.componentInstance.load();
    lists();
    await work;
    await stable(f);
    expect(root.querySelector('[popover]')).toBeNull();
    expect(button(root, 'Ver aulas disponíveis').classList.contains('primary')).toBeFalse();
    session('teacher');
    await stable(f);
    const teacherLoad = f.componentInstance.load();
    lists();
    await teacherLoad;
    await stable(f);
    expect(root.querySelector('article button')).toBeNull();
    session('master');
    await stable(f);
    const inactive = f.componentInstance.load();
    lists([{ ...row, state: 'inactive' }]);
    await inactive;
    await stable(f);
    expect(root.querySelector('article button')).toBeNull();
    f.destroy();
  });
  it('AC-FR-008/D038/FR-015: eligible pages use names and enroll with IDs, confirm both resources and keep modal feedback', async () => {
    session('student');
    const f = await load();
    await begin(f, 'enroll');
    const root = f.nativeElement as HTMLElement;
    expect(root.querySelector('dialog td:nth-child(2)')!.textContent).toContain(
      teacherRef.displayName,
    );
    const nextPage = f.componentInstance.catalog(0);
    http
      .expectOne((r) => r.url.endsWith('/eligible-lessons'))
      .flush(catalog([option], 'opaque+/='));
    await nextPage;
    await stable(f);
    const paging = f.componentInstance.page(1);
    const req = http.expectOne((r) => r.url.endsWith('/eligible-lessons'));
    expect(req.request.params.get('page[after]')).toBe('opaque+/=');
    req.flush(catalog([{ ...option, teacher: { id: teacherRef.id, displayName: null } }]));
    await paging;
    await stable(f);
    expect(root.querySelector('dialog td:nth-child(2)')!.textContent).toContain(
      'Nome indisponível',
    );
    const enrollButton = root.querySelector<HTMLButtonElement>('dialog button[aria-label^=Matricular-me]')!;
    expect(enrollButton.getAttribute('matButton')).toBe('filled');
    enrollButton.click();
    const put = http.expectOne(api('schedules/' + row.id + '/lessons/' + option.id));
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual({});
    expect(put.request.headers.get('If-Match')).toBe('"1"');
    await f.componentInstance.enroll(option);
    put.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    const current = { ...row, version: 2, lessonIds: [...row.lessonIds, option.id] };
    http.expectOne(api('schedules/' + row.id)).flush(envelope(current));
    await stable(f);
    http
      .expectOne(api('lessons/' + option.id))
      .flush({ data: { ...lessonRow, id: option.id }, meta: { version: 1 } });
    await stable(f);
    expect(f.componentInstance.schedules()).toEqual([current]);
    http.expectNone(api('schedules'));
    http.expectOne((r) => r.url.endsWith('/eligible-lessons')).flush(catalog([]));
    await stable(f);
    http.expectOne((r) => r.url.endsWith('/eligible-lessons')).flush(catalog([]));
    await stable(f);
    expect(f.componentInstance.pageIndex()).toBe(0);
    expect(root.querySelector('dialog')?.hasAttribute('open')).toBeTrue();
    expect(root.querySelector('dialog .notice')!.textContent).toContain('Matrícula efetivada');
    f.destroy();
  });
  for (const acknowledged of [false, true]) {
    it(`AC-003 preserves the legacy write outcome after a safe lesson detail 404 (${acknowledged})`, async () => {
      session('student');
      const f = await load();
      const component = f.componentInstance;
      await begin(f, 'enroll');
      const writing = component.enroll(option);
      const path = api('schedules/' + row.id);
      const write = http.expectOne({ method: 'PUT', url: path + '/lessons/' + option.id });
      expect(write.request.headers.get('If-Match')).toBe('"' + row.version + '"');
      let checking = writing;
      if (acknowledged) {
        write.flush(null, { status: 204, statusText: 'No Content' });
        await stable(f);
      } else {
        write.error(new ProgressEvent('error'));
        await writing;
        checking = component.check();
      }
      const current = { ...row, version: row.version + 1, lessonIds: [...row.lessonIds, option.id] };
      http.expectOne(path).flush(envelope(current));
      await stable(f);
      http.expectOne(api('lessons/' + option.id)).flush(
        { error: { code: 'NOT_FOUND', message: 'Detalhe indisponível' } },
        { status: 404, statusText: 'Not Found' },
      );
      await stable(f);
      http.expectOne((r) => r.url === path + '/eligible-lessons').flush(catalog([]));
      await checking;
      expect(component.schedules()).toEqual([current]);
      expect(component.state()).toBe('unknown');
      expect(component.message()).toContain(acknowledged ? 'Matrícula confirmada' : 'envio seguem sem confirmação');
      expect(component.message().toLowerCase()).toContain('a participação atual');
      expect(component.options()).toEqual([]);
      expect(component.open()).toBeTrue();
      await component.review();
      http.expectNone((r) => r.method !== 'GET' || r.url.includes('/operation-receipts'));
    });
  }

  it('AC-003 withholds a legacy retry until the exact option appears on a later eligible page', async () => {
    session('student');
    const f = await load();
    const component = f.componentInstance;
    await begin(f, 'enroll');
    const path = api('schedules/' + row.id);
    const writing = component.enroll(option);
    http.expectOne({ method: 'PUT', url: path + '/lessons/' + option.id }).error(new ProgressEvent('error'));
    await writing;
    const checking = component.check();
    const current = { ...row, version: row.version + 1 };
    http.expectOne(path).flush(envelope(current));
    await stable(f);
    http.expectOne(api('lessons/' + option.id)).flush(
      { error: { code: 'NOT_FOUND', message: 'Detalhe indisponível' } },
      { status: 404, statusText: 'Not Found' },
    );
    await stable(f);
    http.expectOne((r) => r.url === path + '/eligible-lessons').flush(
      catalog([{ ...option, id: id(97) }], 'available-next'),
    );
    await checking;
    expect(component.state()).toBe('unknown');
    await component.review();
    http.expectNone((r) => r.method !== 'GET');
    const next = component.page(1);
    http.expectOne((r) => r.url === path + '/eligible-lessons' &&
      r.params.get('page[after]') === 'available-next').flush(catalog());
    await next;
    expect(component.state()).toBe('verified');
    const review = component.review();
    const retry = http.expectOne({ method: 'PUT', url: path + '/lessons/' + option.id });
    expect(retry.request.headers.get('If-Match')).toBe('"' + current.version + '"');
    retry.flush({ error: { code: 'INELIGIBLE', message: 'A opção mudou' } },
      { status: 422, statusText: 'Unprocessable Entity' });
    await review;
    http.expectNone((r) => r.url.includes('/operation-receipts'));
  });

  it('AC-FR-015-04/D038: catalog error differs from empty and context expiry discards delayed labels', async () => {
    session('student');
    const f = await load();
    await begin(f, 'enroll');
    const work = f.componentInstance.catalog(0);
    http
      .expectOne((r) => r.url.endsWith('/eligible-lessons'))
      .flush(
        { error: { code: 'INTERNAL_ERROR', message: 'Falha', requestId: id(98) } },
        { status: 500, statusText: 'Error' },
      );
    await work;
    await stable(f);
    expect(f.nativeElement.querySelector('dialog .notice[data-tone=error]')).not.toBeNull();
    expect(f.nativeElement.querySelector('dialog .empty')).toBeNull();
    const delayed = f.componentInstance.catalog(0);
    const req = http.expectOne((r) => r.url.endsWith('/eligible-lessons'));
    auth.expire();
    expect(req.cancelled).toBeTrue();
    await delayed;
    await stable(f);
    expect(f.componentInstance.options()).toEqual([]);
    expect(f.componentInstance.schedules()).toEqual([]);
    expect(f.nativeElement.querySelector('dialog')).toBeNull();
    f.destroy();
  });

  it('does not request an older catalog page after the enrollment dialog closes', async () => {
    session('student');
    const f = await load();
    await begin(f, 'enroll');
    const model = f.componentInstance.model;
    const path = api('schedules/' + row.id + '/eligible-lessons');
    const firstPage = model.catalog(0);
    http.expectOne(r => r.url === path).flush(catalog([option], 'page-two'));
    await firstPage;
    const next = model.page(1);
    const delayed = http.expectOne(r => r.url === path && r.params.get('page[after]') === 'page-two');
    model.close();
    delayed.flush(catalog([]));
    await next;
    http.expectNone(r => r.url === path);
    expect(model.open()).toBeFalse();
    expect(model.options()).toEqual([]);
  });

  it('drops legacy recovery when a current grade list revokes access during a request', async () => {
    session('student');
    const f = await load();
    await begin(f, 'enroll');
    const model = f.componentInstance.model;
    const path = api('schedules/' + row.id);
    const writing = model.enroll(option);
    const delayed = http.expectOne({ method: 'PUT', url: path + '/lessons/' + option.id });
    model.close();
    const refreshing = model.load();
    lists([]);
    await refreshing;
    expect(model.pending()).toBeNull();
    delayed.flush(null, { status: 204, statusText: 'No Content' });
    await writing;
    http.expectNone(path);
    model.resume();
    expect(model.pending()).toBeNull();
    expect(model.open()).toBeFalse();
  });
  it('D038 REGRESSION: detail refusal or failure never announces an empty eligible catalog', async () => {
    session('student');
    for (const status of [403, 404, 500]) {
      const f = await load();
      const work = f.componentInstance.begin('enroll', row);
      http.expectOne(api('schedules/' + row.id)).flush(
        {
          error: {
            code: status === 500 ? 'INTERNAL_ERROR' : status === 404 ? 'NOT_FOUND' : 'FORBIDDEN',
            message: 'Consulta indisponível',
            requestId: id(98),
          },
        },
        { status, statusText: 'Error' },
      );
      await work;
      await stable(f);
      if (status !== 500) {
        expect(f.componentInstance.error()).toContain('não está autorizada');
        expect(f.componentInstance.schedules()).toEqual([]);
        expect(f.nativeElement.querySelector('dialog')).toBeNull();
      } else {
        expect(f.nativeElement.querySelector('dialog .notice[data-tone=error]')).not.toBeNull();
        expect(f.nativeElement.querySelector('dialog .empty')).toBeNull();
      }
      http.expectNone((r) => r.url.endsWith('/eligible-lessons'));
      expect(f.componentInstance.open()).toBe(status === 500);
      f.destroy();
    }
  });

  it('AC-R12-001-04: immediate enrollment closes with Escape without a discard prompt or write', async () => {
    session('student');
    const f = await load();
    await begin(f, 'enroll');
    const editor = f.nativeElement.querySelector('#schedule-editor') as HTMLDialogElement;
    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    await stable(f);
    expect(f.componentInstance.open()).toBeFalse();
    expect(editor.querySelector('dialog[open]')).toBeNull();
    http.expectNone((request) => request.method !== 'GET');
  });

  it('D046/FR-015: creates and edits with ID-only DTOs, preserves feedback and confirms manager operations', async () => {
    const f = await load();
    await f.componentInstance.begin('create');
    await stable(f);
    f.componentInstance.form.setValue({
      studentId: studentRef.id,
      curriculumId: row.curriculumId,
      lessonIds: [],
    });
    await stable(f);
    const work = f.componentInstance.submit();
    const req = http.expectOne(api('schedules'));
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      studentId: studentRef.id,
      curriculumId: row.curriculumId,
      lessonIds: [],
    });
    expect(req.request.headers.get('Idempotency-Key')).toMatch(/^[a-f0-9-]{36}$/);
    const created = { ...row, lessonIds: [] };
    req.flush(envelope(created), { status: 201, statusText: 'Created' });
    await stable(f);
    http.expectOne(api('schedules/' + row.id)).flush(envelope(created));
    await stable(f);
    lists([created]);
    await work;
    await stable(f);
    expect(f.componentInstance.open()).toBeTrue();
    expect(f.componentInstance.state()).toBe('success');
    f.componentInstance.close();
    await stable(f);
    await begin(f, 'edit');
    const alternate = { ...curriculum, id: id(14), subjectIds: [lessonRow.subjectId] };
    f.componentInstance.curricula.update((rows) => [...rows, alternate]);
    f.componentInstance.form.controls.curriculumId.setValue(alternate.id);
    await stable(f);
    const editing = f.componentInstance.submit();
    const patch = http.expectOne(api('schedules/' + row.id));
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ curriculumId: alternate.id });
    expect(patch.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(patch.request.headers.get('If-Match')).toBe('"1"');
    const edited = { ...row, curriculumId: alternate.id, version: 2 };
    patch.flush(envelope(edited));
    await stable(f);
    http.expectOne(api('schedules/' + row.id)).flush(envelope(edited));
    await stable(f);
    lists([edited]);
    await editing;
    await stable(f);
    expect(f.componentInstance.open()).toBeTrue();
    f.componentInstance.close();
    await stable(f);
    await begin(f, 'deactivate');
    expect(document.activeElement).toBe(f.nativeElement.querySelector('[data-cancel-action]'));
    const removing = f.componentInstance.deactivate();
    const del = http.expectOne(api('schedules/' + row.id));
    expect(del.request.method).toBe('DELETE');
    expect(del.request.headers.get('If-Match')).toBe('"1"');
    del.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    const inactive = { ...row, state: 'inactive' as const, version: 2 };
    http.expectOne(api('schedules/' + row.id)).flush(envelope(inactive));
    await stable(f);
    lists([inactive]);
    await removing;
    await stable(f);
    expect(f.componentInstance.open()).toBeTrue();
    expect(f.componentInstance.state()).toBe('success');
    f.destroy();
  });
  it('PRD: typed form validates required IDs and resets initial lessons on curriculum change through the rendered controls', async () => {
    const f = await load();
    button(f.nativeElement, 'Criar grade').click();
    await stable(f);
    button(f.nativeElement.querySelector('form'), 'Criar').click();
    await stable(f);
    expect(f.componentInstance.form.invalid).toBeTrue();
    expect(f.nativeElement.querySelector('#schedule-student-error').textContent).toContain(
      'Selecione o aluno',
    );
    expect(f.nativeElement.querySelector('#schedule-curriculum-error').textContent).toContain(
      'Selecione o currículo',
    );
    expect(
      f.nativeElement.querySelector('select[name=studentId]').getAttribute('aria-invalid'),
    ).toBe('true');
    expect(
      f.nativeElement.querySelector('select[name=curriculumId]').getAttribute('aria-describedby'),
    ).toBe('schedule-curriculum-error');
    expect(f.nativeElement.querySelector('dialog [role=alert]').textContent).toContain(
      'Selecione o aluno e o currículo',
    );
    http.expectNone((r) => r.method === 'POST');
    const select = (name: string, value: string) => {
      const control = f.nativeElement.querySelector(`select[name="${name}"]`) as HTMLSelectElement;
      control.value = value;
      control.dispatchEvent(new Event('change', { bubbles: true }));
    };
    select('studentId', studentRef.id);
    select('curriculumId', row.curriculumId);
    await stable(f);
    const checkbox = f.nativeElement.querySelector('input[type=checkbox]') as HTMLInputElement;
    checkbox.click();
    await stable(f);
    expect(f.componentInstance.form.getRawValue().lessonIds).toEqual([lessonRow.id]);
    select('curriculumId', '');
    await stable(f);
    expect(f.componentInstance.form.controls.lessonIds.value).toEqual([]);
    expect(f.componentInstance.form.invalid).toBeTrue();
    f.componentInstance.close();
    await stable(f);
    expect(f.componentInstance.form.getRawValue()).toEqual({
      studentId: '',
      curriculumId: '',
      lessonIds: [],
    });
    f.destroy();
  });
  it('PRD: manager composition confirms each PUT/DELETE with current versions and keeps feedback open', async () => {
    const f = await load();
    await begin(f, 'compose');
    let current = row;
    for (const add of [false, true]) {
      const work = f.componentInstance.relation(lessonRow.id, add);
      const req = http.expectOne(api('schedules/' + row.id + '/lessons/' + lessonRow.id));
      expect(req.request.method).toBe(add ? 'PUT' : 'DELETE');
      expect(req.request.headers.get('Authorization')).toBe('Bearer synthetic-token');
      expect(req.request.headers.get('If-Match')).toBe('"' + current.version + '"');
      req.flush(null, { status: 204, statusText: 'No Content' });
      await stable(f);
      current = { ...current, lessonIds: add ? [lessonRow.id] : [], version: current.version + 1 };
      http.expectOne(api('schedules/' + row.id)).flush(envelope(current));
      await stable(f);
      lists([current]);
      await work;
      await stable(f);
      expect(f.componentInstance.state()).toBe('success');
      expect(f.componentInstance.open()).toBeTrue();
      f.componentInstance.close();
      await stable(f);
      if (!add) await begin(f, 'compose', current);
    }
    f.destroy();
  });
  it('AC-R12-002-02: restores the curriculum draft after contextual conflict review', async () => {
    const f = await load();
    const c = f.componentInstance;
    const alternative = { ...curriculum, id: id(21), subjectIds: [lessonRow.subjectId] };
    c.model.curricula.update((items) => [...items, alternative]);
    await begin(f, 'edit');
    c.form.controls.curriculumId.setValue(alternative.id);
    const saving = c.submit();
    const resource = api('schedules/' + row.id);
    http
      .expectOne(resource)
      .flush(
        { error: { code: 'CONFLICT', message: 'Versão obsoleta', requestId: id(98) } },
        { status: 409, statusText: 'Conflict' },
      );
    await saving;
    await stable(f);
    const editor = f.nativeElement.querySelector('#schedule-editor') as HTMLDialogElement;
    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(editor.querySelector('dialog[open]')).not.toBeNull();
    button(editor, 'Descartar edição').click();
    await stable(f);
    expect(c.pending()).not.toBeNull();
    expect(c.open()).toBeFalse();
    expect(c.form.controls.curriculumId.value).toBe('');
    c.resume();
    expect(c.form.controls.curriculumId.value).toBe(alternative.id);

    const checking = c.check();
    c.close();
    c.resume();
    expect(c.open()).toBeFalse();
    expect(c.model.canResumePending()).toBeFalse();
    http.expectOne(resource).flush(envelope({ ...row, version: 3 }));
    await stable(f);
    lists([{ ...row, version: 3 }]);
    await checking;
    expect(c.model.canResumePending()).toBeTrue();
    c.resume();
    await c.review();
    await stable(f);
    expect(c.record?.version).toBe(3);
    expect(c.form.getRawValue()).toEqual({
      studentId: row.studentId,
      curriculumId: alternative.id,
      lessonIds: row.lessonIds,
    });
    expect(c.message()).toBe('');
    expect(c.locked()).toBeFalse();
    http.expectNone((request) => request.method !== 'GET');
  });

  it('EDGE CASES: unknown creation survives close and explicit recovery uses its original key without automatic retry', async () => {
    const f = await load();
    await f.componentInstance.begin('create');
    f.componentInstance.form.setValue({
      studentId: studentRef.id,
      curriculumId: row.curriculumId,
      lessonIds: [],
    });
    const work = f.componentInstance.submit();
    const req = http.expectOne(api('schedules'));
    const key = req.request.headers.get('Idempotency-Key');
    req.error(new ProgressEvent('error'));
    await work;
    await stable(f);
    expect(f.componentInstance.state()).toBe('unknown');
    f.componentInstance.close();
    await stable(f);
    button(f.nativeElement, 'Retomar operação pendente').click();
    await stable(f);
    const checking = f.componentInstance.check();
    http.expectOne((r) => r.url === api('schedules')).flush({ data: [row], page: { next: null } });
    await checking;
    expect(f.componentInstance.state()).toBe('verified');
    http.expectNone((r) => r.method === 'POST');
    const retry = f.componentInstance.review();
    const recovered = http.expectOne(api('schedules'));
    expect(recovered.request.headers.get('Idempotency-Key')).toBe(key);
    const created = { ...row, lessonIds: [] };
    recovered.flush(envelope(created), { status: 201, statusText: 'Created' });
    await stable(f);
    http.expectOne(api('schedules/' + row.id)).flush(envelope(created));
    await stable(f);
    lists([created]);
    await retry;
    await stable(f);
    expect(f.componentInstance.state()).toBe('success');
    expect(f.componentInstance.open()).toBeTrue();
    f.destroy();
  });
  const recognitionJourney = {
    id: id(71),
    studentId: studentRef.id,
    curriculumId: row.curriculumId,
    enteredOn: '2026-02-01',
    baseDate: '2026-02-01',
    baseOrdinal: 1,
    currentOrdinal: 1,
    status: 'ongoing' as const,
    policyId: id(72),
    version: 3,
  };
  const recognitionObligation = {
    id: id(73),
    subjectId: lessonRow.subjectId,
    subjectName: 'Matemática aplicada',
    ordinal: 1,
    gradeCeiling: '10.00',
  };
  const source = { institution: 'Escola de origem', reference: 'Histórico A' };
  const recognized: FullRecognition = {
    id: id(74),
    version: 2,
    journeyId: recognitionJourney.id,
    obligationId: recognitionObligation.id,
    source,
    originResult: 'Créditos da disciplina no histórico',
    manualFinal: '8.00',
    destinationCeiling: '10.00',
    finalAttendancePercent: '85.00',
    reason: 'Equivalência confirmada',
    actorId: id(75),
    policyId: recognitionJourney.policyId,
    recordedAt: '2026-11-26T12:00:00Z',
  };
  const entryEvaluation = {
    id: id(76),
    version: 7,
    lessonId: lessonRow.id,
    type: 'Prova anterior',
    maxScore: 5,
    exactMaxScore: '5.00',
    state: 'active',
    applicationStatus: 'applied',
    assessedOn: '2026-02-20',
  };
  const entryOffering = {
    id: id(77),
    cohort: 'Turma A',
    state: 'open',
    startsOn: '2026-02-01',
    endsOn: '2026-07-31',
    version: 8,
  };
  const entryAttempt: AcademicAttempt = {
    id: id(78),
    journeyId: recognitionJourney.id,
    studentId: studentRef.id,
    obligationId: recognitionObligation.id,
    offeringId: entryOffering.id,
    lessonId: lessonRow.id,
    state: 'active',
    version: 9,
    originCurriculumId: recognitionJourney.curriculumId,
    destinationCurriculumId: recognitionJourney.curriculumId,
    coveredEvaluationIds: [entryEvaluation.id],
    localEvaluationIds: [id(79)],
    participationFrom: '2026-03-01',
  };
  const recognitionUrl = api('academic/recognitions');
  const journeyUrl = api('academic/journeys/' + recognitionJourney.id);
  const entryUrl = api('academic/attempts/' + entryAttempt.id);

  function paged<T>(data: T[], next: string | null = null) {
    return { data, page: { next } };
  }

  function flushJourneys(version = recognitionJourney.version) {
    http.expectOne((r) => r.url === api('academic/journeys') && r.method === 'GET')
      .flush(paged([{ ...recognitionJourney, version }]));
    if (auth.context()?.role !== 'student')
      http.expectOne((r) => r.url === api('academic/curriculum-options')).flush(paged([]));
  }

  function flushRecognitionJourney(attempts: AcademicAttempt[] = [], version = recognitionJourney.version) {
    http.expectOne(journeyUrl).flush({ data: { ...recognitionJourney, version }, meta: { version } });
    http.expectOne((r) => r.url === journeyUrl + '/obligations').flush(paged([recognitionObligation]));
    http.expectOne((r) => r.url === api('academic/attempts')).flush(paged(attempts));
    if (auth.context()?.role !== 'student') {
      http.expectOne((r) => r.url === journeyUrl + '/adjustments').flush(paged([]));
    } else {
      http.expectOne((r) => r.url === journeyUrl + '/results').flush(paged([]));
      http.expectOne((r) => r.url === api('lessons')).flush(paged([lessonRow]));
    }
  }

  async function selectRecognitionJourney(
    f: ComponentFixture<SchedulesComponent>,
    attempts: AcademicAttempt[] = [],
  ) {
    const model = f.componentInstance.model;
    const loading = model.loadJourneys();
    flushJourneys();
    await loading;
    const selecting = model.selectJourney(recognitionJourney.id);
    flushRecognitionJourney(attempts);
    await selecting;
    await stable(f);
  }

  function flushEntryReferences(attempt = entryAttempt, evaluation = entryEvaluation) {
    http.expectOne(entryUrl).flush({ data: attempt, meta: { version: attempt.version } });
    http.expectOne(api('academic/offerings/' + entryOffering.id))
      .flush({ data: entryOffering, meta: { version: entryOffering.version } });
    const evaluations = http.expectOne((r) => r.url === api('evaluations'));
    expect(evaluations.request.params.get('lessonId')).toBe(entryAttempt.lessonId);
    evaluations.flush(paged([evaluation, {
      ...evaluation, id: entryAttempt.localEvaluationIds[0], type: 'Prova local', version: 3,
      assessedOn: '2026-03-20',
    }]));
  }

  it('AC-R12-013-05 discovers integral records after opening Grades and pages authorized detail/history', async () => {
    const f = await load();
    await selectRecognitionJourney(f);
    button(f.nativeElement, 'Consultar reconhecimentos').click();
    const first = http.expectOne((r) => r.url === recognitionUrl && r.method === 'GET');
    expect(first.request.params.get('journeyId')).toBe(recognitionJourney.id);
    expect(first.request.params.has('page[after]')).toBeFalse();
    first.flush(paged([recognized], 'next-recognitions'));
    await stable(f);
    expect(f.nativeElement.textContent).toContain('Matemática aplicada · Final 8.00 / 10.00');

    button(f.nativeElement, 'Mais reconhecimentos').click();
    const next = http.expectOne((r) => r.url === recognitionUrl);
    expect(next.request.params.get('page[after]')).toBe('next-recognitions');
    expect(next.request.params.get('journeyId')).toBe(recognitionJourney.id);
    next.flush(paged([]));
    await stable(f);
    expect(f.componentInstance.model.recognitionPage()?.data).toEqual([recognized]);

    button(f.nativeElement, 'Ver reconhecimento').click();
    http.expectOne(recognitionUrl + '/' + recognized.id)
      .flush({ data: recognized, meta: { version: 2 } });
    await stable(f);
    expect(f.nativeElement.textContent).toContain('Créditos da disciplina no histórico');

    button(f.nativeElement, 'Ver histórico').click();
    const historyUrl = recognitionUrl + '/' + recognized.id + '/revisions';
    http.expectOne((r) => r.url === historyUrl && r.method === 'GET')
      .flush(paged([{ ...recognized, version: 1, manualFinal: '7.00' }], 'next-history'));
    await stable(f);
    button(f.nativeElement, 'Mais revisões').click();
    const moreHistory = http.expectOne((r) => r.url === historyUrl);
    expect(moreHistory.request.params.get('page[after]')).toBe('next-history');
    moreHistory.flush(paged([recognized]));
    await stable(f);
    expect(f.componentInstance.model.recognitionRevisions()?.data.map((value) => value.version))
      .toEqual([1, 2]);
    http.expectNone((r) => r.url.includes('/entry-score-history'));
  });

  it('AC-R12-013-01/02/03 records three origin assessments and an independent rounded manual final', async () => {
    const f = await load();
    const model = f.componentInstance.model;
    await selectRecognitionJourney(f);
    button(f.nativeElement, 'Registrar reconhecimento integral').click();
    await stable(f);
    const editor = f.nativeElement.querySelector('#academic-journey-editor') as HTMLDialogElement;
    expect(editor.open).toBeTrue();
    expect(document.activeElement?.getAttribute('formcontrolname')).toBe('obligationId');
    for (let index = 0; index < 3; index++)
      button(editor, 'Adicionar avaliação de origem').click();
    const assessments = [
      { label: 'Prova 1', score: '1.5', maximum: '5' },
      { label: 'Prova 2', score: '6', maximum: '' },
      { label: 'Prova 3', score: '0', maximum: '4' },
    ];
    model.recognitionForm.setValue({
      obligationId: recognitionObligation.id,
      source: { ...source, evidence: '' },
      assessments,
      originResult: '',
      manualFinal: '9,995',
      finalAttendancePercent: '',
      reason: 'Equivalência do plano de ensino',
    });
    const submitting = model.submitAcademicEditor();
    const request = http.expectOne({ url: recognitionUrl, method: 'POST' });
    expect(request.request.headers.has('Idempotency-Key')).toBeTrue();
    expect(request.request.headers.has('If-Match')).toBeFalse();
    const expected = {
      journeyId: recognitionJourney.id,
      journeyVersion: recognitionJourney.version,
      obligationId: recognitionObligation.id,
      source,
      assessments: [assessments[0], { label: 'Prova 2', score: '6' }, assessments[2]],
      manualFinal: '9.995',
      destinationCeiling: '10.00',
      reason: 'Equivalência do plano de ensino',
    };
    expect(request.request.body).toEqual(expected);
    const result: FullRecognition = {
      id: recognized.id,
      version: 1,
      journeyId: expected.journeyId,
      obligationId: expected.obligationId,
      source,
      assessments: expected.assessments,
      destinationCeiling: expected.destinationCeiling,
      manualFinal: '10.00',
      reason: expected.reason,
      policyId: recognized.policyId,
      actorId: recognized.actorId,
      recordedAt: recognized.recordedAt,
    };
    request.flush({ data: result, meta: { version: 1 } }, {
      status: 201,
      statusText: 'Created',
      headers: { ETag: '"1"', 'Operation-Receipt': '/api/v1/operation-receipts/' + id(80) },
    });
    await stable(f);
    flushJourneys(4);
    await stable(f);
    flushRecognitionJourney([], 4);
    await submitting;
    await stable(f);
    expect(model.academicSucceeded()).toBeTrue();
    expect(editor.textContent).toContain('Operação confirmada.');
  });

  it('AC-R12-013-05 REGRESSION preserves only the intended frequency change after a concurrent revision', async () => {
    const f = await load();
    const model = f.componentInstance.model;
    await selectRecognitionJourney(f);
    const loading = model.loadRecognitions();
    http.expectOne((r) => r.url === recognitionUrl).flush(paged([recognized]));
    await loading;
    const detail = model.loadRecognitionDetail(recognized);
    const detailUrl = recognitionUrl + '/' + recognized.id;
    http.expectOne(detailUrl).flush({ data: recognized, meta: { version: 2 } });
    await detail;

    await model.openJourneyEditor('revisao-reconhecimento');
    model.recognitionRevisionForm.setValue({
      manualFinal: '8,0', finalAttendancePercent: ' 85 ', reason: '   ',
    });
    expect(model.academicDraftChanged()).toBeFalse();
    expect(model.recognitionRevisionForm.controls.manualFinal.value).toBe('8,0');
    model.recognitionRevisionForm.controls.finalAttendancePercent.setValue('');
    model.recognitionRevisionForm.controls.reason.setValue('Frequência ainda não documentada');
    const writing = model.submitAcademicEditor();
    const revisionsUrl = detailUrl + '/revisions';
    const stale = http.expectOne({ url: revisionsUrl, method: 'POST' });
    expect(stale.request.headers.get('If-Match')).toBe('"2"');
    expect(stale.request.body).toEqual({ finalAttendancePercent: null, reason: 'Frequência ainda não documentada' });
    const staleKey = stale.request.headers.get('Idempotency-Key');
    stale.flush({ error: { code: 'VERSION_CONFLICT', message: 'Atualize' } }, {
      status: 409, statusText: 'Conflict',
    });
    await writing;
    await stable(f);
    expect(model.academicReview()).toBeTrue();
    const refreshing = model.refreshAcademicEditor();
    http.expectOne(journeyUrl).flush({ data: { ...recognitionJourney, version: 4 }, meta: { version: 4 } });
    await stable(f);
    const concurrent = { ...recognized, manualFinal: '8.50', version: 3 };
    http.expectOne(detailUrl).flush({ data: concurrent, meta: { version: 3 } });
    await refreshing;
    expect(model.recognitionRevisionForm.getRawValue()).toEqual({
      manualFinal: '8.50', finalAttendancePercent: '', reason: 'Frequência ainda não documentada',
    });
    expect(model.academicReview()).toBeFalse();
    const saving = model.submitAcademicEditor();
    const request = http.expectOne({ url: revisionsUrl, method: 'POST' });
    expect(request.request.headers.get('If-Match')).toBe('"3"');
    expect(request.request.headers.get('Idempotency-Key')).not.toBe(staleKey);
    expect(request.request.body).toEqual(stale.request.body);
    const updated = { ...concurrent, finalAttendancePercent: undefined };
    request.flush({
      data: { ...updated, version: 4, reason: 'Frequência ainda não documentada' }, meta: { version: 4 },
    }, {
      status: 201,
      statusText: 'Created',
      headers: { ETag: '"4"', 'Operation-Receipt': '/api/v1/operation-receipts/' + id(81) },
    });
    await stable(f);
    flushJourneys(5);
    await stable(f);
    flushRecognitionJourney([], 5);
    await stable(f);
    http.expectOne((r) => r.url === recognitionUrl).flush(paged([{ ...updated, version: 4 }]));
    await saving;
    expect(model.academicSucceeded()).toBeTrue();
  });

  it('AC-R12-006-05/002-02 validates covered versions and keeps an unknown entry write recoverable after close', async () => {
    const f = await load();
    const model = f.componentInstance.model;
    await selectRecognitionJourney(f, [entryAttempt]);
    button(f.nativeElement, 'Nota de entrada parcial').click();
    flushEntryReferences();
    await stable(f);
    const editor = f.nativeElement.querySelector('#academic-journey-editor') as HTMLDialogElement;
    const draft = { source: { ...source, evidence: '' }, score: '8,0', maximum: '10', reason: 'Nota do trecho anterior' };
    model.entryScoreForm.setValue(draft);
    await stable(f);
    expect(editor.textContent).toContain('4.00 pontos');
    expect(editor.textContent).not.toContain('Prova local');
    button(editor, 'Ver histórico de nota de entrada').click();
    http.expectOne((r) => r.url === entryUrl + '/entry-score-history').flush(paged([]));
    await stable(f);
    expect(editor.textContent).toContain('Nenhuma nota de entrada confirmada.');

    const writing = model.submitAcademicEditor();
    const put = http.expectOne({ url: entryUrl + '/entry-score', method: 'PUT' });
    expect(put.request.headers.get('If-Match')).toBe('"9"');
    expect(put.request.body).toEqual({
      source, score: '8.0', maximum: '10', reason: draft.reason,
      coveredEvaluationIds: [entryEvaluation.id],
      evaluationVersions: [{ resourceId: entryEvaluation.id, version: 7 }],
    });
    const key = put.request.headers.get('Idempotency-Key');
    const recorded = {
      id: id(82), version: 1, attemptId: entryAttempt.id, source, score: '8.0',
      maximum: '10', coveredEvaluationIds: [entryEvaluation.id], recognizedPoints: '4.00',
      reason: draft.reason, actorId: recognized.actorId, recordedAt: recognized.recordedAt,
    };
    put.flush({ data: recorded, meta: { version: entryAttempt.version + 1 } }, {
      headers: { ETag: '"10"' },
    });
    await writing;
    await stable(f);
    expect(model.academicMessage()).toContain('Resultado desconhecido');
    editor.querySelector<HTMLButtonElement>('.close-button')?.click();
    await stable(f);
    button(editor, 'Descartar edição').click();
    await stable(f);
    expect(f.nativeElement.querySelector('#academic-journey-editor')).toBeNull();
    expect(button(f.nativeElement, 'Consultar recibo')).toBeTruthy();
    button(f.nativeElement, 'Consultar recibo').click();
    const lookup = http.expectOne((r) => r.url === api('operation-receipts'));
    expect(lookup.request.headers.get('Idempotency-Key')).toBe(key);
    expect(lookup.request.params.get('method')).toBe('PUT');
    expect(lookup.request.params.get('path')).toBe('/api/v1/academic/attempts/' + entryAttempt.id + '/entry-score');
    lookup.flush({ error: { code: 'RECEIPT_UNAVAILABLE', message: 'Indisponível' } }, {
      status: 404, statusText: 'Not Found',
    });
    await stable(f);
    expect(model.academicPending()?.command.key).toBe(key ?? undefined);
    expect(model.academicMessage()).toContain('ainda não confirmou');
    http.expectNone((r) => r.method === 'PUT');

    const checking = model.checkAcademicReceipt();
    const committed = http.expectOne((r) => r.url === api('operation-receipts'));
    expect(committed.request.headers.get('Idempotency-Key')).toBe(key);
    committed.flush({
      data: {
        receiptId: id(83), operationId: 'confirmPartialEntryScore', state: 'committed',
        committedAt: '2026-11-26T12:00:00Z', expiresAt: '2026-11-27T12:00:00Z',
        resourceIds: [entryAttempt.id, recorded.id], result: recorded,
      },
      meta: { version: 1 },
    });
    await stable(f);
    flushJourneys();
    await stable(f);
    flushRecognitionJourney([{ ...entryAttempt, version: entryAttempt.version + 1 }]);
    await checking;
    expect(model.academicPending()).toBeNull();
    expect(model.academicMessage()).toBe('Operação confirmada.');
    expect(model.attempts()[0].version).toBe(10);
    http.expectNone((r) => r.method === 'PUT');
  });

  it('AC-R12-001/013 cancels administrative reads when the context changes to student', async () => {
    const f = await load();
    const model = f.componentInstance.model;
    await selectRecognitionJourney(f);
    const loading = model.loadRecognitions();
    const delayed = http.expectOne((r) => r.url === recognitionUrl);
    session('student');
    expect(delayed.cancelled).toBeTrue();
    await loading;
    expect(model.recognitionPage()).toBeNull();
    expect(model.recognitionDetail()).toBeNull();
    await selectRecognitionJourney(f, [entryAttempt]);
    expect(f.nativeElement.textContent).not.toContain('Reconhecimentos integrais');
    expect(f.nativeElement.textContent).not.toContain('Nota de entrada parcial');
    await model.loadRecognitions();
    http.expectNone((r) => r.url === recognitionUrl);
  });

});
