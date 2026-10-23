import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of, Subject as Stream, throwError } from 'rxjs';
import { HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { Router } from '@angular/router';
import { LessonsComponent } from './lessons.component';
import { Lesson, LessonsApi, Envelope } from './lessons-api.service';
import { AcademicApi, Subject } from '../academic-structure/academic-api.service';
import { PeopleApi, Profile, Membership } from '../users/data-access/people-api.service';
import { AuthService } from '../../core/services/auth.service';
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
const failure = (status: number) => throwError(() => new HttpErrorResponse({ status }));
const form = () => ({ reportValidity: () => true }) as HTMLFormElement;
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
    api.patch.and.returnValue(of(envelope(lesson)));
    api.student.and.returnValue(of(undefined));
    api.removeMeeting.and.returnValue(of(undefined));
    api.meeting.and.returnValue(of({ data: lesson.meetings[0] }));
    api.deactivate.and.returnValue(of(undefined));
    api.evaluations.and.returnValue(of([]));
    academic = jasmine.createSpyObj<AcademicApi>('academic', ['all']);
    academic.all.and.returnValue(of([subject]));
    people = jasmine.createSpyObj<PeopleApi>('people', ['profiles', 'memberships', 'people']);
    people.profiles.and.callFake((role) => of(profiles.filter((x) => x.role === role)));
    people.memberships.and.returnValue(of(members));
    people.people.and.returnValue(of([]));
    await TestBed.configureTestingModule({
      imports: [LessonsComponent],
      providers: [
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
        { provide: Router, useValue: { navigate: jasmine.createSpy().and.resolveTo(true) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(LessonsComponent);
    component = fixture.componentInstance;
    await component.load();
  });
  async function create() {
    await component.begin('create');
    component.draft = {
      name: 'Aula',
      subjectId: 's',
      teacherId: 't',
      durationMinutes: 50,
      semester: '2',
    };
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
    expect(component.draft.teacherId).toBe('t');
  });
  it('AC-FR-007-01 / approved required-fields: creation has no duration or semester defaults', async () => {
    await component.begin('create');
    expect(component.draft.durationMinutes).toBeNull();
    expect(component.draft.semester).toBe('');
    component.draft.name = 'Aula';
    await component.submit(form());
    expect(api.create).not.toHaveBeenCalled();
  });
  it('AC-FR-007-01/03 / D046 sends IDs and explicit pairs, holds success open, and prevents duplicate create', async () => {
    await create();
    await component.submit(form());
    expect(api.create.calls.mostRecent().args[0]).toEqual({
      name: 'Aula',
      durationMinutes: 50,
      semester: 2,
      subjectId: 's',
      teacherId: 't',
      studentIds: ['a', 'b'],
      meetings: component.meetings,
    });
    expect(component.state()).toBe('success');
    expect(component.open()).toBeTrue();
    await component.submit(form());
    expect(api.create).toHaveBeenCalledTimes(1);
    component.close();
    expect(component.draft.name).toBe('');
  });
  it('AC-FR-007-03 / D035 permits repeated day or time while rejecting only the exact pair', async () => {
    await component.begin('create');
    for (const m of lesson.meetings) {
      component.meetingDraft = { weekday: m.weekday, startTime: m.startTime };
      component.addDraftMeeting();
    }
    expect(component.meetings.length).toBe(3);
    component.meetingDraft = { weekday: 'monday', startTime: '08:00' };
    component.addDraftMeeting();
    expect(component.meetings.length).toBe(3);
    expect(component.message()).toContain('par');
    component.removeDraftMeeting(0);
    expect(component.meetings).toEqual([
      { weekday: 'monday', startTime: '10:00' },
      { weekday: 'tuesday', startTime: '08:00' },
    ]);
  });
  it('AC-FR-007-03 removes exactly the selected meeting ID then reads the published version', async () => {
    await component.begin('relations', lesson);
    api.get.and.returnValue(
      of(envelope({ ...lesson, version: 2, meetings: lesson.meetings.slice(1) })),
    );
    await component.removeMeeting('m1');
    expect(api.removeMeeting).toHaveBeenCalledOnceWith('l', 'm1', 1);
    expect(component.record?.meetings.map((x) => x.id)).toEqual(['m2', 'm3']);
    expect(component.state()).toBe('success');
  });
  it('AC-FR-007-03/04 only permits selected authorized student IDs and de-duplicates them', async () => {
    await component.begin('create');
    component.toggle('foreign', true);
    component.toggle('a', true);
    component.toggle('a', true);
    expect(component.selected).toEqual(['a']);
    component.close();
    await component.begin('relations', lesson);
    await component.student('foreign', true);
    expect(api.student).not.toHaveBeenCalled();
    api.get.and.returnValue(of(envelope({ ...lesson, studentIds: ['b'], version: 2 })));
    await component.student('a', false);
    expect(api.student).toHaveBeenCalledOnceWith('l', 'a', false, 1);
    expect(component.record?.studentIds).toEqual(['b']);
  });
  it('AC-FR-009-01 refreshes the lesson and all affected evaluations after the coordinated transfer', async () => {
    await component.begin('edit', lesson);
    component.draft.teacherId = 't2';
    const transferred = { ...lesson, teacherId: 't2', version: 2 };
    api.patch.and.returnValue(of(envelope(transferred)));
    api.get.and.returnValue(of(envelope(transferred)));
    api.evaluations.and.returnValue(
      of(
        Array.from({ length: 12 }, (_, i) => ({
          id: String(i),
          teacher: 't2',
          lesson: 'l',
          version: 2,
        })),
      ),
    );
    await component.submit(form());
    expect(api.patch).toHaveBeenCalledOnceWith('l', { teacherId: 't2' }, 1);
    expect(api.evaluations).toHaveBeenCalledTimes(1);
    expect(component.evaluations().length).toBe(12);
    expect(component.state()).toBe('success');
  });
  it('AC-FR-009-01 never reports success while evaluation refresh fails or disagrees', async () => {
    await component.begin('edit', lesson);
    component.draft.teacherId = 't2';
    const transferred = { ...lesson, teacherId: 't2', version: 2 };
    api.patch.and.returnValue(of(envelope(transferred)));
    api.get.and.returnValue(of(envelope(transferred)));
    api.evaluations.and.returnValue(of([{ id: 'e', teacher: 't', lesson: 'l' }]));
    await component.submit(form());
    expect(component.state()).toBe('unknown');
    expect(component.pending()).not.toBeNull();
    api.evaluations.and.returnValue(of([{ id: 'e', teacher: 't2', lesson: 'l' }]));
    await component.check();
    expect(component.state()).toBe('success');
  });
  it('AC-FR-007-04 preserves draft after confirmed domain rejection', async () => {
    await create();
    api.create.and.returnValue(failure(422));
    await component.submit(form());
    expect(component.state()).toBe('ready');
    expect(component.draft.name).toBe('Aula');
    expect(component.open()).toBeTrue();
  });
  it('AC-FR-007-01 / D046 unknown creation persists after close and replays only the same key after consultation', async () => {
    await create();
    api.create.and.returnValues(failure(0), of(envelope(lesson)));
    await component.submit(form());
    const key = api.create.calls.first().args[1];
    component.close();
    expect(component.pending()).not.toBeNull();
    await component.begin('create');
    expect(component.open()).toBeFalse();
    component.resume();
    await component.submit(form());
    expect(api.create).toHaveBeenCalledTimes(1);
    await component.check();
    expect(component.state()).toBe('verified');
    expect(api.create).toHaveBeenCalledTimes(1);
    await component.review();
    await fixture.whenStable();
    expect(api.create.calls.mostRecent().args[1]).toBe(key);
    expect(component.state()).toBe('success');
  });
  it('AC-FR-007-01/04 conflict or refusal requires current consultation and fresh explicit confirmation', async () => {
    await component.begin('edit', lesson);
    component.draft.name = 'Novo';
    api.patch.and.returnValue(failure(409));
    await component.submit(form());
    expect(component.state()).toBe('conflict');
    await component.submit(form());
    expect(api.patch).toHaveBeenCalledTimes(1);
    api.get.and.returnValue(of(envelope({ ...lesson, version: 8 })));
    await component.check();
    expect(component.state()).toBe('verified');
    component.review();
    api.patch.and.returnValue(of(envelope({ ...lesson, name: 'Novo', version: 9 })));
    api.get.and.returnValue(of(envelope({ ...lesson, name: 'Novo', version: 9 })));
    await component.submit(form());
    expect(api.patch.calls.mostRecent().args[2]).toBe(8);
  });
  it('D030 conflict recovery preserves concurrent professor and duration changes outside the original patch', async () => {
    await component.begin('edit', lesson);
    component.draft.name = 'Novo nome';
    api.patch.and.returnValue(failure(409));
    await component.submit(form());
    const concurrent = { ...lesson, teacherId: 't2', durationMinutes: 60, version: 2 };
    api.get.and.returnValue(of(envelope(concurrent)));
    await component.check();
    await component.review();
    expect(component.draft.teacherId).toBe('t2');
    expect(component.draft.durationMinutes).toBe(60);
    expect(component.draft.name).toBe('Novo nome');
    const updated = { ...concurrent, name: 'Novo nome', version: 3 };
    api.patch.and.returnValue(of(envelope(updated)));
    api.get.and.returnValue(of(envelope(updated)));
    await component.submit(form());
    expect(api.patch.calls.mostRecent().args).toEqual(['l', { name: 'Novo nome' }, 2]);
    expect(api.evaluations).not.toHaveBeenCalled();
    expect(component.state()).toBe('success');
  });
  it('NFR-002/FEAT002 discards old context data, pending draft and delayed successful mutation', async () => {
    await create();
    const delayed = new Stream<Envelope<Lesson>>();
    api.create.and.returnValue(delayed);
    const writing = component.submit(form());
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
    expect(component.draft.name).toBe('');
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
    expect(component.draft.name).toBe('');
    expect(component.mode).toBe('create');
  });
  it('D046 renders required labels and restores focus to its opener on explicit Escape', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const opener = fixture.nativeElement.querySelector('.list-head button') as HTMLButtonElement;
    opener.focus();
    opener.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Duração em minutos');
    expect(fixture.nativeElement.textContent).toContain('Semestre');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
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
        provideHttpClient(withInterceptors([apiErrorInterceptor, authInterceptor])),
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
  function formElement(f: ComponentFixture<LessonsComponent>) {
    return f.nativeElement.querySelector('form') as HTMLFormElement;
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
    expect(f.componentInstance.name(teacher.id)).toBe('Ana atualizada');
    const dialog: HTMLElement = f.nativeElement.querySelector('[role=dialog]');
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
    const triggers = [
      ...(f.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.actions-trigger'),
    ];
    expect(triggers.length).toBe(2);
    expect(f.nativeElement.querySelectorAll('[role=menuitem]').length).toBe(5);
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
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await stable(f);
    expect(document.activeElement).toBe(trigger);
    for (const role of ['teacher', 'student', 'worker'] as const) {
      session(role);
      f.componentInstance.lessons.set([row]);
      f.detectChanges();
      expect(f.componentInstance.availableActions(row).length).toBe(role === 'teacher' ? 2 : 0);
      if (role !== 'teacher') expect(f.nativeElement.querySelector('.actions-trigger')).toBeNull();
    }
  });
  it('D046: named deactivation focuses Cancelar, sends version and retains feedback and history', async () => {
    const f = await load();
    await begin(f, 'deactivate');
    const dialog: HTMLElement = f.nativeElement.querySelector('[role=dialog]');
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
    await f.componentInstance.begin('create');
    await stable(f);
    f.componentInstance.draft = {
      name: row.name,
      teacherId: row.teacherId,
      subjectId: row.subjectId,
      durationMinutes: row.durationMinutes,
      semester: String(row.semester),
    };
    f.componentInstance.selected = [...row.studentIds];
    for (const meeting of row.meetings) {
      f.componentInstance.meetingDraft = { weekday: meeting.weekday, startTime: meeting.startTime };
      f.componentInstance.addDraftMeeting();
    }
    f.componentInstance.meetingDraft = {
      weekday: row.meetings[0].weekday,
      startTime: row.meetings[0].startTime,
    };
    f.componentInstance.addDraftMeeting();
    expect(f.componentInstance.meetings.length).toBe(3);
    await stable(f);
    const work = f.componentInstance.submit(formElement(f));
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
    await f.componentInstance.submit(formElement(f));
    http.expectNone((r) => r.method === 'POST');
  });
  it('FR007/D035: versioned participant and meeting writes preserve exact target and query resulting names', async () => {
    const f = await load();
    await begin(f, 'relations');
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
      f.componentInstance.close();
      await stable(f);
      await begin(f, 'relations', next);
      current = next;
    }
    f.componentInstance.meetingDraft = { weekday: 'friday', startTime: '12:00' };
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
    f.componentInstance.draft.teacherId = otherTeacher.id;
    const work = f.componentInstance.submit(formElement(f));
    const req = http.expectOne(origin + '/api/v1/lessons/' + row.id);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(req.request.body).toEqual({ teacherId: otherTeacher.id });
    const next = { ...row, teacherId: otherTeacher.id, teacher: otherTeacher, version: 2 };
    req.flush(envelope(next));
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
  it('D046: 403/404/409 require consultation, 422 preserves draft, 500 unknown retries creation only with original key', async () => {
    const f = await load();
    for (const [status, code] of [
      [403, 'FORBIDDEN'],
      [404, 'NOT_FOUND'],
      [409, 'VERSION_CONFLICT'],
      [422, 'DOMAIN_REJECTION'],
    ] as const) {
      await begin(f, 'edit');
      f.componentInstance.draft.name = 'Revisada';
      const write = f.componentInstance.submit(formElement(f));
      const req = http.expectOne(origin + '/api/v1/lessons/' + row.id);
      req.flush(error(code), { status, statusText: 'Rejection' });
      await write;
      expect(f.componentInstance.state()).toBe(status === 422 ? 'ready' : 'conflict');
      expect(f.componentInstance.draft.name).toBe('Revisada');
      expect(f.componentInstance.open()).toBeTrue();
      if (status !== 422) {
        await f.componentInstance.submit(formElement(f));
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
    f.componentInstance.draft = {
      name: row.name,
      teacherId: row.teacherId,
      subjectId: row.subjectId,
      durationMinutes: 50,
      semester: '2',
    };
    await stable(f);
    const write = f.componentInstance.submit(formElement(f));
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
  it('FR015/D046: expiration cancels pending HTTP and removes old names, menus, drafts and modal', async () => {
    const f = await load();
    const trigger = f.nativeElement.querySelector('.actions-trigger') as HTMLButtonElement;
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
