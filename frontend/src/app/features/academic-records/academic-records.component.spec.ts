import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { of, Subject, throwError } from 'rxjs';
import { Router } from '@angular/router';
import { AcademicRecordsComponent } from './academic-records.component';
import { AcademicRecordsApi, Envelope, RecordData } from './academic-records-api.service';
import { LessonsApi, Lesson } from '../lessons/lessons-api.service';
import { PeopleApi } from '../users/data-access/people-api.service';
import { AuthService } from '../../core/services/auth.service';
const lesson: Lesson = {
  id: 'l',
  name: 'Aula',
  durationMinutes: 50,
  semester: 2,
  teacherId: 't',
  teacher: { id: 't', displayName: null },
  students: ['a', 'b'].map((id) => ({ id, displayName: null })),
  subjectId: 's',
  state: 'active',
  version: 1,
  studentIds: ['a', 'b'],
  meetings: [{ id: 'm', weekday: 'monday', startTime: '08:00' }],
};
const evaluation: RecordData = {
  id: 'e',
  version: 1,
  state: 'active',
  lessonId: 'l',
  teacherId: 't',
  type: 'Prova',
  maxScore: 5,
};
const grade: RecordData = {
  id: 'g',
  version: 1,
  state: 'active',
  evaluationId: 'e',
  studentId: 'a',
  score: 0,
};
const occurrence: RecordData = {
  id: 'o',
  version: 1,
  state: 'active',
  lessonId: 'l',
  occurredOn: '2026-10-19',
  weekday: 'monday',
  startTime: '08:00',
  presentStudentIds: ['a'],
};
const envelope = (data: RecordData): Envelope => ({ data, meta: { version: data.version } });
const form = { reportValidity: () => true } as HTMLFormElement;
const fail = (status: number) => throwError(() => new HttpErrorResponse({ status }));
describe('FEAT-007 contextual academic records', () => {
  let fixture: ComponentFixture<AcademicRecordsComponent>,
    c: AcademicRecordsComponent,
    api: jasmine.SpyObj<AcademicRecordsApi>,
    lessons: jasmine.SpyObj<LessonsApi>,
    changes: Subject<void>,
    context: ReturnType<typeof signal<{ organizationId: string; role: string }>>;
  beforeEach(async () => {
    changes = new Subject<void>();
    context = signal({ organizationId: 'A', role: 'master' });
    api = jasmine.createSpyObj('records', ['all', 'get', 'create', 'patch', 'deactivate', 'entry']);
    api.all.and.callFake((kind) =>
      of(kind === 'evaluations' ? [evaluation] : kind === 'grades' ? [grade] : [occurrence]),
    );
    api.get.and.callFake((kind) =>
      of(envelope(kind === 'evaluations' ? evaluation : kind === 'grades' ? grade : occurrence)),
    );
    api.create.and.returnValue(of(envelope(evaluation)));
    api.patch.and.returnValue(of(envelope(grade)));
    api.entry.and.returnValue(of(undefined));
    api.deactivate.and.returnValue(of(undefined));
    lessons = jasmine.createSpyObj('lessons', ['all', 'get']);
    lessons.all.and.returnValue(of([lesson]));
    lessons.get.and.returnValue(of({ data: lesson, meta: { version: 1 } }));
    const people = jasmine.createSpyObj('people', ['people', 'profiles']);
    people.people.and.returnValue(of([]));
    people.profiles.and.returnValue(of([]));
    await TestBed.configureTestingModule({
      imports: [AcademicRecordsComponent],
      providers: [
        { provide: AcademicRecordsApi, useValue: api },
        { provide: LessonsApi, useValue: lessons },
        { provide: PeopleApi, useValue: people },
        {
          provide: AuthService,
          useValue: { context, contextChanged: changes, logout: () => of(true) },
        },
        { provide: Router, useValue: { navigate: () => Promise.resolve(true) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AcademicRecordsComponent);
    c = fixture.componentInstance;
    await c.load();
  });
  async function startGrade(score: number | null = 0) {
    await c.begin('grades', 'create');
    c.draft.evaluationId = 'e';
    c.draft.studentId = 'a';
    c.draft.score = score;
  }
  it('AC-FR-010-01/02 accepts zero and maximum, rejects out of range and missing values before transport', async () => {
    await startGrade();
    api.create.and.returnValue(of(envelope(grade)));
    await c.submit(form);
    expect(api.create.calls.mostRecent().args[1].score).toBe(0);
    expect(c.state()).toBe('success');
    expect(c.open()).toBeTrue();
    for (const score of [-1, 6, null, NaN]) {
      c.close();
      await startGrade(score);
      api.create.calls.reset();
      await c.submit(form);
      expect(api.create).not.toHaveBeenCalled();
    }
    c.close();
    c.evaluations.set([{ ...evaluation, maxScore: 20 }]);
    await startGrade(20);
    api.create.and.returnValue(of(envelope({ ...grade, score: 20 })));
    api.get.and.returnValue(of(envelope({ ...grade, score: 20 })));
    await c.submit(form);
    expect(c.state()).toBe('success');
  });
  it('AC-FR-010-03 correction patches the existing identity with its version', async () => {
    await c.begin('grades', 'edit', grade);
    c.draft.score = 4;
    c.draft.reason = 'Correção';
    api.patch.and.returnValue(of(envelope({ ...grade, version: 2, score: 4 })));
    api.get.and.returnValue(of(envelope({ ...grade, version: 2, score: 4 })));
    await c.submit(form);
    expect(api.patch).toHaveBeenCalledWith('grades', 'g', { score: 4, reason: 'Correção' }, 1);
    expect(api.create).not.toHaveBeenCalled();
    expect(c.record?.id).toBe('g');
  });
  it('D-030 derives teacher from current authorized lesson and confirms the relation after writing', async () => {
    await c.begin('evaluations', 'create');
    c.draft.lessonId = 'l';
    await c.selectLesson();
    c.draft.type = 'Prova';
    c.draft.maxScore = 5;
    c.draft.teacherId = 'forged';
    await c.submit(form);
    expect(api.create.calls.mostRecent().args[1].teacherId).toBe('t');
    expect(lessons.get.calls.count()).toBe(2);
    expect(c.state()).toBe('success');
  });
  it('D-030 never confirms malformed evaluation or mismatching published teacher', async () => {
    await c.begin('evaluations', 'create');
    c.draft.lessonId = 'l';
    c.draft.type = 'Prova';
    c.draft.maxScore = 5;
    lessons.get.and.returnValue(
      of({ data: { ...lesson, teacherId: 'other' }, meta: { version: 1 } }),
    );
    await c.submit(form);
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
  });
  it('D-039 rejects impossible dates, inconsistent weekdays and uncatalogued meetings; permits empty attendance', async () => {
    await c.begin('attendance-occurrences', 'create');
    c.draft.lessonId = 'l';
    c.draft.meeting = 'monday|08:00';
    for (const date of ['2026-02-30', '2026-10-20', '']) {
      c.draft.occurredOn = date;
      await c.submit(form);
      expect(api.create).not.toHaveBeenCalled();
    }
    c.draft.occurredOn = '2026-10-19';
    c.draft.meeting = 'monday|10:00';
    await c.submit(form);
    expect(api.create).not.toHaveBeenCalled();
    c.draft.meeting = 'monday|08:00';
    api.create.and.returnValue(of(envelope({ ...occurrence, presentStudentIds: [] })));
    api.get.and.returnValue(of(envelope({ ...occurrence, presentStudentIds: [] })));
    await c.submit(form);
    expect(api.create.calls.mostRecent().args[1].presentStudentIds).toEqual([]);
    expect(c.record?.id).toBe('o');
  });
  it('D-040 temporal correction preserves occurrence identity and excludes attendance snapshots', async () => {
    await c.begin('attendance-occurrences', 'edit', occurrence);
    c.draft.occurredOn = '2026-10-26';
    const current = { ...occurrence, occurredOn: '2026-10-26', version: 2 };
    api.patch.and.returnValue(of(envelope(current)));
    api.get.and.returnValue(of(envelope(current)));
    await c.submit(form);
    expect(api.patch).toHaveBeenCalledWith(
      'attendance-occurrences',
      'o',
      { occurredOn: '2026-10-26' },
      1,
    );
    expect(c.record?.id).toBe('o');
  });
  it('D-040 adjusts one present by PUT/DELETE and verifies published identity', async () => {
    await c.begin('attendance-occurrences', 'entries', occurrence);
    api.get.and.returnValue(
      of(envelope({ ...occurrence, version: 2, presentStudentIds: ['a', 'b'] })),
    );
    await c.entry('b', true);
    expect(api.entry).toHaveBeenCalledWith('o', 'b', true, 1);
    expect(api.patch).not.toHaveBeenCalled();
    expect(c.state()).toBe('success');
  });
  it('D-046 unknown creation stays pending when closed and cannot repeat before consultation', async () => {
    await startGrade();
    api.create.and.returnValue(fail(0));
    await c.submit(form);
    const key = c.pending()!.key;
    expect(c.state()).toBe('unknown');
    c.close();
    expect(c.pending()!.key).toBe(key);
    await c.begin('evaluations', 'create');
    expect(c.open()).toBeFalse();
    c.resume();
    await c.submit(form);
    expect(api.create.calls.count()).toBe(1);
    await c.check();
    expect(c.state()).toBe('verified');
    api.create.and.returnValue(of(envelope(grade)));
    api.get.and.returnValue(of(envelope(grade)));
    await c.review();
    expect(api.create.calls.mostRecent().args[2]).toBe(key);
    expect(c.state()).toBe('success');
  });
  it('D-046 stale conflict requires consultation and preserves original patch intent', async () => {
    await c.begin('grades', 'edit', grade);
    c.draft.score = 4;
    api.patch.and.returnValue(fail(409));
    await c.submit(form);
    expect(c.state()).toBe('conflict');
    api.get.and.returnValue(of(envelope({ ...grade, version: 3, score: 2 })));
    await c.check();
    await c.review();
    expect(c.record?.version).toBe(3);
    expect(c.draft.score).toBe(4);
    expect(c.state()).toBe('ready');
  });
  it('D-046 rejects invalid success payload as unknown and keeps pending', async () => {
    await startGrade();
    api.create.and.returnValue(of({ data: {} as RecordData, meta: { version: 1 } }));
    await c.submit(form);
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
  });
  it('D-046 context expiration clears sensitive state and ignores delayed writes', async () => {
    await startGrade();
    const late = new Subject<Envelope>();
    api.create.and.returnValue(late);
    const writing = c.submit(form);
    context.set({ organizationId: 'B', role: 'student' });
    changes.next();
    late.next(envelope(grade));
    late.complete();
    await writing;
    expect(c.open()).toBeFalse();
    expect(c.pending()).toBeNull();
    expect(c.record).toBeNull();
    expect(c.grades()).toEqual([]);
    expect(c.draft.studentId).toBe('');
    expect(c.message()).toBe('');
  });
  it('AC permissions student cannot mutate and worker does not query', async () => {
    context.set({ organizationId: 'A', role: 'student' });
    await c.begin('grades', 'create');
    expect(c.open()).toBeFalse();
    await c.entry('a', true);
    expect(api.entry).not.toHaveBeenCalled();
    context.set({ organizationId: 'A', role: 'worker' });
    api.all.calls.reset();
    await c.load();
    expect(api.all).not.toHaveBeenCalled();
  });
  it('D-046 close discards confirmed draft and reopened edit reads current data', async () => {
    await c.begin('grades', 'edit', grade);
    c.draft.score = 4;
    c.close();
    expect(c.draft.score).toBeNull();
    api.get.and.returnValue(of(envelope({ ...grade, version: 5, score: 3 })));
    await c.begin('grades', 'edit', grade);
    expect(c.draft.score).toBe(3);
    expect(c.record?.version).toBe(5);
  });
  it('D-046 delayed edit response after closing cannot repopulate draft', async () => {
    const late = new Subject<Envelope>();
    api.get.and.returnValue(late);
    const opening = c.begin('grades', 'edit', grade);
    await Promise.resolve();
    c.close();
    late.next(envelope(grade));
    late.complete();
    await opening;
    expect(c.record).toBeNull();
    expect(c.draft.studentId).toBe('');
  });
  it('D-030/046 confirmed creation conflict permits revised intent only after current relation consultation', async () => {
    await c.begin('evaluations', 'create');
    c.draft.lessonId = 'l';
    c.draft.type = 'Prova';
    c.draft.maxScore = 5;
    api.create.and.returnValue(fail(409));
    await c.submit(form);
    const key = c.pending()!.key;
    lessons.get.and.returnValue(
      of({ data: { ...lesson, teacherId: 'new' }, meta: { version: 2 } }),
    );
    await c.check();
    api.create.calls.reset();
    await c.review();
    expect(api.create).not.toHaveBeenCalled();
    expect(c.pending()).toBeNull();
    expect(c.state()).toBe('ready');
    expect(c.draft.teacherId).toBe('new');
    api.create.and.returnValue(of(envelope({ ...evaluation, teacherId: 'new' })));
    api.get.and.returnValue(of(envelope({ ...evaluation, teacherId: 'new' })));
    await c.submit(form);
    expect(api.create.calls.mostRecent().args[2]).not.toBe(key);
    expect(api.create.calls.mostRecent().args[1].teacherId).toBe('new');
    expect(c.state()).toBe('success');
  });
  it('D-046 DELETE 204 confirms inactivation even when subsequent detail is deliberately hidden', async () => {
    await c.begin('grades', 'deactivate', grade);
    api.get.and.returnValue(fail(404));
    await c.deactivate();
    expect(c.state()).toBe('success');
    expect(c.pending()).toBeNull();
    expect(c.open()).toBeTrue();
  });
  it('D-046 unknown DELETE consults authorized collection; only matching inactive identity confirms', async () => {
    await c.begin('grades', 'deactivate', grade);
    api.deactivate.and.returnValue(fail(0));
    await c.deactivate();
    api.get.and.returnValue(fail(404));
    api.all.and.callFake((kind) => of(kind === 'grades' ? [] : [evaluation]));
    await c.check();
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
    api.all.and.callFake((kind) =>
      of(kind === 'grades' ? [{ ...grade, state: 'inactive', version: 2 }] : [evaluation]),
    );
    await c.check();
    expect(c.state()).toBe('success');
    expect(api.deactivate.calls.count()).toBe(1);
  });
  it('AC-FR-009-02/FR-010 responsible teacher can confirm inactivation exposed by the API policy', async () => {
    context.set({ organizationId: 'A', role: 'teacher' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Inativar avaliação');
    await c.begin('evaluations', 'deactivate', evaluation);
    expect(c.open()).toBeTrue();
    await c.deactivate();
    expect(api.deactivate).toHaveBeenCalledWith('evaluations', 'e', 1);
    expect(c.state()).toBe('success');
  });
});

// PRD / REGRESSION FR-015 and listing actions: real frontend, only the API is simulated.
describe('FEAT-007 HTTP integration, projected names and contextual actions', () => {
  const origin = 'http://academic-api.test';
  const id = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
  const teacher = { id: id(1), displayName: 'Professor <img src=x> ' + 'Silva '.repeat(20) };
  const student = { id: id(2), displayName: 'Ana Martins' };
  const other = { id: id(3), displayName: 'Ana Martins' };
  const l: Lesson = {
    ...lesson,
    id: id(4),
    teacherId: teacher.id,
    teacher,
    studentIds: [student.id, other.id],
    students: [student, other],
    subjectId: id(5),
    meetings: [{ id: id(6), weekday: 'monday', startTime: '08:00' }],
  };
  const e: RecordData = {
    ...evaluation,
    id: id(7),
    lessonId: l.id,
    teacherId: teacher.id,
    teacher,
  };
  const g: RecordData = { ...grade, id: id(8), evaluationId: e.id, studentId: student.id, student };
  const o: RecordData = {
    ...occurrence,
    id: id(9),
    lessonId: l.id,
    presentStudentIds: [student.id],
    presentStudents: [student],
  };
  let http: HttpTestingController, auth: AuthService;
  const url = (path: string) => origin + '/api/v1/' + path;
  const env = (data: RecordData | Lesson) => ({ data, meta: { version: data.version } });
  const page = (data: unknown[]) => ({ data, page: { next: null } });
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AcademicRecordsComponent],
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
  async function stable(f: ComponentFixture<AcademicRecordsComponent>) {
    await f.whenStable();
    f.detectChanges();
  }
  function lists(es = [e], gs = [g], os = [o]) {
    for (const [path, data] of [
      ['lessons', [l]],
      ['evaluations', es],
      ['grades', gs],
      ['attendance-occurrences', os],
    ] as [string, unknown[]][]) {
      const r = http.expectOne((req) => req.url === url(path));
      expect(r.request.method).toBe('GET');
      expect(r.request.params.get('page[size]')).toBe('100');
      expect(r.request.headers.get('Authorization')).toBe('Bearer synthetic-token');
      r.flush(page(data));
    }
    http.expectNone((r) => /\/people|\/profiles\//.test(r.url));
  }
  async function load() {
    const f = TestBed.createComponent(AcademicRecordsComponent);
    f.detectChanges();
    lists();
    await stable(f);
    return f;
  }
  async function begin(
    f: ComponentFixture<AcademicRecordsComponent>,
    kind: 'evaluations' | 'grades' | 'attendance-occurrences',
    mode: 'create' | 'edit' | 'deactivate' | 'entries',
    record: RecordData | null = null,
  ) {
    const work = f.componentInstance.begin(kind, mode, record);
    f.detectChanges();
    http.expectOne((r) => r.url === url('lessons')).flush(page([l]));
    await stable(f);
    if (record) http.expectOne(url(kind + '/' + record.id)).flush(env(record));
    await work;
    await stable(f);
  }
  function button(root: HTMLElement, text: string) {
    return [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (x) => x.textContent?.trim() === text,
    )!;
  }
  function error(path: string, status: number) {
    http
      .expectOne((r) => r.url === url(path))
      .flush(
        {
          error: {
            code: status === 409 ? 'CONFLICT' : status === 403 ? 'FORBIDDEN' : 'INTERNAL_ERROR',
            message: 'Operação recusada',
            requestId: id(98),
          },
        },
        { status, statusText: 'Error' },
      );
  }
  it('AC-FR-015-03/04/05 uses resource names, null detail and historical labels without a directory or HTML injection', async () => {
    session('teacher');
    const f = await load(),
      root = f.nativeElement as HTMLElement;
    expect(root.textContent).toContain(teacher.displayName);
    expect(root.textContent).toContain(student.displayName);
    expect(root.textContent).toContain(student.id);
    expect(root.querySelector('img')).toBeNull();
    await begin(f, 'grades', 'edit', { ...g, student: { id: student.id, displayName: null } });
    expect(root.querySelector('dialog')!.textContent).toContain('Nome indisponível');
    expect(
      (root.querySelector('dialog select[name="studentId"]') as HTMLSelectElement)
        .selectedOptions[0].textContent,
    ).toContain('Nome indisponível');
    f.componentInstance.close();
    await stable(f);
    const historical = { id: id(10), displayName: 'Aluno histórico' };
    await begin(f, 'attendance-occurrences', 'entries', {
      ...o,
      presentStudentIds: [historical.id],
      presentStudents: [historical],
    });
    expect(root.querySelector('dialog')!.textContent).toContain('Aluno histórico');
    expect(root.querySelector('dialog')!.textContent).toContain('(histórico)');
    f.destroy();
  });
  it('AC-FR-015-05 follows opaque pages and keeps homonymous IDs and unavailable labels distinct', async () => {
    const f = TestBed.createComponent(AcademicRecordsComponent);
    f.detectChanges();
    http
      .expectOne((r) => r.url === url('grades'))
      .flush({ data: [g], page: { next: 'opaque+/=' } });
    const next = http.expectOne(
      (r) => r.url === url('grades') && r.params.get('page[after]') === 'opaque+/=',
    );
    next.flush(
      page([
        { ...g, id: id(11), studentId: other.id, student: other },
        { ...g, id: id(12), studentId: id(13), student: { id: id(13), displayName: null } },
      ]),
    );
    http.expectOne((r) => r.url === url('lessons')).flush(page([l]));
    http.expectOne((r) => r.url === url('evaluations')).flush(page([e]));
    http.expectOne((r) => r.url === url('attendance-occurrences')).flush(page([o]));
    await stable(f);
    expect(f.componentInstance.grades()).toHaveSize(3);
    const root = f.nativeElement as HTMLElement;
    expect(root.textContent).toContain(other.id);
    expect(root.textContent).toContain(id(13));
    expect(root.textContent).toContain('Nome indisponível');
    http.expectNone((r) => /\/people|\/profiles\//.test(r.url));
    f.destroy();
  });
  it('listing-actions/D046 groups writer actions, supports keyboard and restores focus from edit and destructive confirmation', async () => {
    const f = await load(),
      root = f.nativeElement as HTMLElement;
    expect(button(root, 'Criar avaliação').classList.contains('primary')).toBeTrue();
    const trigger = root.querySelector<HTMLButtonElement>('.actions-trigger')!;
    expect(trigger.getAttribute('aria-label')).toContain(teacher.displayName);
    trigger.focus();
    trigger.click();
    await stable(f);
    const menu = root.querySelector<HTMLElement>('[popover]')!;
    expect(menu.matches(':popover-open')).toBeTrue();
    expect(menu.querySelectorAll('button')).toHaveSize(2);
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(button(menu, 'Inativar avaliação'));
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(document.activeElement).toBe(button(menu, 'Editar avaliação'));
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await stable(f);
    expect(menu.matches(':popover-open')).toBeFalse();
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    await stable(f);
    button(menu, 'Editar avaliação').click();
    http.expectOne((r) => r.url === url('lessons')).flush(page([l]));
    await stable(f);
    http.expectOne(url('evaluations/' + e.id)).flush(env(e));
    await stable(f);
    const dialog = root.querySelector<HTMLDialogElement>('dialog')!;
    expect(dialog.open).toBeTrue();
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await stable(f);
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    await stable(f);
    button(menu, 'Inativar avaliação').click();
    http.expectOne((r) => r.url === url('lessons')).flush(page([l]));
    await stable(f);
    http.expectOne(url('evaluations/' + e.id)).flush(env(e));
    await stable(f);
    expect(document.activeElement).toBe(root.querySelector('[data-cancel-action]'));
    expect(root.querySelector('dialog')!.textContent).toContain(e.id);
    button(root.querySelector('dialog')!, 'Cancelar').click();
    await stable(f);
    expect(document.activeElement).toBe(trigger);
    session('student');
    await stable(f);
    const reload = f.componentInstance.load();
    lists();
    await reload;
    await stable(f);
    expect(root.querySelector('[popover]')).toBeNull();
    expect(root.querySelector('.list-head button')).toBeNull();
    session('master');
    await stable(f);
    const inactive = f.componentInstance.load();
    lists(
      [{ ...e, state: 'inactive' }],
      [{ ...g, state: 'inactive' }],
      [{ ...o, state: 'inactive' }],
    );
    await inactive;
    await stable(f);
    expect(root.querySelector('[popover]')).toBeNull();
    f.destroy();
  });
  it('D030/FR015 creates with IDs, consults current teacher relation and retains success inside the modal', async () => {
    const f = await load(),
      c = f.componentInstance;
    await begin(f, 'evaluations', 'create');
    c.draft.lessonId = l.id;
    const selecting = c.selectLesson();
    http.expectOne(url('lessons/' + l.id)).flush(env(l));
    await selecting;
    c.draft.type = 'Prova';
    c.draft.maxScore = 20;
    c.draft.teacherId = 'forged';
    await stable(f);
    expect(
      (f.nativeElement.querySelector('input[name="teacherId"]') as HTMLInputElement).value,
    ).toBe(teacher.displayName);
    const work = c.submit(f.nativeElement.querySelector('form'));
    const request = http.expectOne(url('evaluations'));
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      teacherId: teacher.id,
      lessonId: l.id,
      type: 'Prova',
      maxScore: 20,
    });
    expect(request.request.headers.get('Idempotency-Key')).toMatch(/^[\da-f-]{36}$/);
    const created = { ...e, maxScore: 20 };
    request.flush(env(created), { status: 201, statusText: 'Created' });
    await stable(f);
    http.expectOne(url('evaluations/' + e.id)).flush(env(created));
    await stable(f);
    http.expectOne(url('lessons/' + l.id)).flush(env(l));
    await stable(f);
    lists([created]);
    await work;
    await stable(f);
    expect(c.state()).toBe('success');
    expect(f.nativeElement.querySelector('dialog').open).toBeTrue();
    expect(f.nativeElement.querySelector('dialog [role="status"]').textContent).toContain(
      'Operação confirmada',
    );
    f.destroy();
  });
  it('D028/D046 corrects grade identity with merge patch and keeps refused drafts until a current consultation', async () => {
    const f = await load(),
      c = f.componentInstance;
    await begin(f, 'grades', 'edit', g);
    c.draft.score = 5;
    c.draft.reason = 'Correção';
    await stable(f);
    const write = c.submit(f.nativeElement.querySelector('form'));
    const r = http.expectOne(url('grades/' + g.id));
    expect(r.request.method).toBe('PATCH');
    expect(r.request.headers.get('If-Match')).toBe('"1"');
    expect(r.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(r.request.body).toEqual({ score: 5, reason: 'Correção' });
    r.flush(
      { error: { code: 'CONFLICT', message: 'Versão obsoleta', requestId: id(98) } },
      { status: 409, statusText: 'Conflict' },
    );
    await write;
    expect(c.state()).toBe('conflict');
    expect(c.draft.score).toBe(5);
    await c.submit(f.nativeElement.querySelector('form'));
    http.expectNone(url('grades/' + g.id));
    const checking = c.check();
    const current = { ...g, version: 3, score: 2 };
    http.expectOne(url('grades/' + g.id)).flush(env(current));
    await stable(f);
    lists([e], [current]);
    await checking;
    await c.review();
    expect(c.record?.version).toBe(3);
    expect(c.draft.score).toBe(5);
    expect(c.open()).toBeTrue();
    f.destroy();
  });
  it('D039/D040 validates meetings and treats equivalent replay as one occurrence; temporal correction excludes roster', async () => {
    const f = await load(),
      c = f.componentInstance;
    await begin(f, 'attendance-occurrences', 'create');
    c.draft.lessonId = l.id;
    c.draft.meeting = 'monday|08:00';
    c.draft.occurredOn = '2026-10-20';
    await c.submit(form);
    http.expectNone(url('attendance-occurrences'));
    c.draft.occurredOn = '2026-10-19';
    c.draft.presentStudentIds = [student.id];
    const write = c.submit(form);
    const r = http.expectOne(url('attendance-occurrences'));
    expect(r.request.body).toEqual({
      lessonId: l.id,
      occurredOn: o.occurredOn,
      weekday: 'monday',
      startTime: '08:00',
      presentStudentIds: [student.id],
    });
    r.flush(env(o), { status: 201, statusText: 'Created' });
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + o.id)).flush(env(o));
    await stable(f);
    lists();
    await write;
    expect(c.occurrences()).toHaveSize(1);
    expect(c.record?.id).toBe(o.id);
    c.close();
    await stable(f);
    await begin(f, 'attendance-occurrences', 'edit', o);
    c.draft.occurredOn = '2026-10-26';
    const corrected = { ...o, occurredOn: '2026-10-26', version: 2 };
    const patch = c.submit(form);
    const pr = http.expectOne(url('attendance-occurrences/' + o.id));
    expect(pr.request.body).toEqual({ occurredOn: '2026-10-26' });
    expect(pr.request.headers.get('If-Match')).toBe('"1"');
    pr.flush(env(corrected));
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + o.id)).flush(env(corrected));
    await stable(f);
    lists([e], [g], [corrected]);
    await patch;
    expect(c.record?.id).toBe(o.id);
    expect(c.record?.presentStudentIds).toEqual([student.id]);
    f.destroy();
  });
  it('D040 marks individual present/absent entries with versions, queries identity and preserves unrelated students', async () => {
    const f = await load(),
      c = f.componentInstance;
    await begin(f, 'attendance-occurrences', 'entries', o);
    const write = c.entry(other.id, true),
      path = 'attendance-occurrences/' + o.id + '/entries/' + other.id;
    const r = http.expectOne(url(path));
    expect(r.request.method).toBe('PUT');
    expect(r.request.body).toEqual({});
    expect(r.request.headers.get('If-Match')).toBe('"1"');
    const current = {
      ...o,
      version: 2,
      presentStudentIds: [student.id, other.id],
      presentStudents: [student, other],
    };
    r.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + o.id)).flush(env(current));
    await stable(f);
    lists([e], [g], [current]);
    await write;
    expect(c.record?.presentStudentIds).toEqual([student.id, other.id]);
    c.close();
    await stable(f);
    await begin(f, 'attendance-occurrences', 'entries', current);
    const remove = c.entry(other.id, false);
    const del = http.expectOne(url(path));
    expect(del.request.method).toBe('DELETE');
    expect(del.request.headers.get('If-Match')).toBe('"2"');
    const remaining = { ...o, version: 3 };
    del.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + o.id)).flush(env(remaining));
    await stable(f);
    lists([e], [g], [remaining]);
    await remove;
    expect(c.record?.presentStudentIds).toEqual([student.id]);
    f.destroy();
  });
  it('D046 unknown creation cannot repeat before consultation and expiry cancels transport and clears projected labels', async () => {
    const f = await load(),
      c = f.componentInstance;
    await begin(f, 'grades', 'create');
    c.draft.evaluationId = e.id;
    c.draft.studentId = student.id;
    c.draft.score = 0;
    const write = c.submit(form);
    http.expectOne(url('grades')).error(new ProgressEvent('network'));
    await write;
    const key = c.pending()!.key;
    expect(c.state()).toBe('unknown');
    c.close();
    await stable(f);
    expect(c.pending()!.key).toBe(key);
    c.resume();
    await stable(f);
    await c.submit(form);
    http.expectNone(url('grades'));
    const checking = c.check();
    http.expectOne((r) => r.url === url('grades')).flush(page([g]));
    await stable(f);
    lists();
    await checking;
    expect(c.state()).toBe('verified');
    const retry = c.review();
    const r = http.expectOne(url('grades'));
    expect(r.request.headers.get('Idempotency-Key')).toBe(key);
    auth.expire();
    expect(r.cancelled).toBeTrue();
    await retry;
    await stable(f);
    expect(c.pending()).toBeNull();
    expect(c.grades()).toEqual([]);
    expect(c.lessons()).toEqual([]);
    expect(f.nativeElement.querySelector('dialog')).toBeNull();
    expect(f.nativeElement.textContent).not.toContain(student.displayName);
    f.destroy();
  });
  it('AC-FR-015-04 distinguishes failed queries from empty collections and ignores expired detail labels', async () => {
    const f = await load(),
      c = f.componentInstance;
    const loading = c.load();
    error('evaluations', 500);
    http.match((r) =>
      ['lessons', 'grades', 'attendance-occurrences'].some((p) => r.url === url(p)),
    );
    await loading;
    await stable(f);
    expect(f.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
    expect(f.nativeElement.querySelector('.empty')).toBeNull();
    const opening = c.begin('grades', 'edit', g);
    http.expectOne((r) => r.url === url('lessons')).flush(page([l]));
    await stable(f);
    const detail = http.expectOne(url('grades/' + g.id));
    auth.expire();
    expect(detail.cancelled).toBeTrue();
    await opening;
    await stable(f);
    expect(c.record).toBeNull();
    expect(c.open()).toBeFalse();
    f.destroy();
  });
  it('FR009/FR010/D046 confirms evaluation patch, grade creation and inactivation through canonical HTTP operations', async () => {
    const f = await load(),
      c = f.componentInstance;
    await begin(f, 'evaluations', 'edit', e);
    c.draft.type = 'Trabalho';
    const changed = { ...e, type: 'Trabalho', version: 2 };
    const patch = c.submit(form),
      pr = http.expectOne(url('evaluations/' + e.id));
    expect(pr.request.method).toBe('PATCH');
    expect(pr.request.body).toEqual({ type: 'Trabalho' });
    expect(pr.request.headers.get('If-Match')).toBe('"1"');
    pr.flush(env(changed));
    await stable(f);
    http.expectOne(url('evaluations/' + e.id)).flush(env(changed));
    await stable(f);
    http.expectOne(url('lessons/' + l.id)).flush(env(l));
    await stable(f);
    lists([changed]);
    await patch;
    expect(c.state()).toBe('success');
    c.close();
    await stable(f);
    await begin(f, 'grades', 'create');
    c.draft.evaluationId = e.id;
    c.draft.studentId = student.id;
    c.draft.score = 0;
    const creating = c.submit(form),
      post = http.expectOne(url('grades'));
    expect(post.request.body).toEqual({ evaluationId: e.id, studentId: student.id, score: 0 });
    expect(post.request.headers.get('Idempotency-Key')).toBeTruthy();
    post.flush(env(g), { status: 201, statusText: 'Created' });
    await stable(f);
    http.expectOne(url('grades/' + g.id)).flush(env(g));
    await stable(f);
    lists();
    await creating;
    expect(c.state()).toBe('success');
    c.close();
    await stable(f);
    for (const [kind, row] of [
      ['evaluations', e],
      ['grades', g],
    ] as const) {
      await begin(f, kind, 'deactivate', row);
      const removing = c.deactivate(),
        del = http.expectOne(url(kind + '/' + row.id));
      expect(del.request.method).toBe('DELETE');
      expect(del.request.headers.get('If-Match')).toBe('"1"');
      del.flush(null, { status: 204, statusText: 'No Content' });
      await stable(f);
      lists(
        kind === 'evaluations' ? [{ ...e, state: 'inactive' }] : [e],
        kind === 'grades' ? [{ ...g, state: 'inactive' }] : [g],
      );
      await removing;
      expect(c.state()).toBe('success');
      expect(c.open()).toBeTrue();
      c.close();
      await stable(f);
    }
    f.destroy();
  });
});
