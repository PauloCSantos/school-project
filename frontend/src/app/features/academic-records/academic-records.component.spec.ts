import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { routes } from '../../app.routes';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { AcademicRecordsComponent } from './academic-records.component';
import { AcademicOccurrence, AcademicRecord, Evaluation, Grade, AttendanceOccurrence } from './academic-records.models';
import { Lesson } from '../lessons';
import { AuthService } from '../../core/services/auth.service';
import type { AcademicAttempt } from '../../core/services/academic-participation-api.service';
import type { Offering } from '../academic-structure';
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
const evaluation: Evaluation = {
  id: 'e',
  version: 1,
  state: 'active',
  lessonId: 'l',
  teacherId: 't',
  type: 'Prova',
  maxScore: 5,
  teacher: { id: 't', displayName: null },
};
const grade: Grade = {
  id: 'g',
  version: 1,
  state: 'active',
  evaluationId: 'e',
  studentId: 'a',
  score: 0,
  student: { id: 'a', displayName: null },
};
const occurrence: AttendanceOccurrence = {
  id: 'o',
  version: 1,
  state: 'active',
  lessonId: 'l',
  occurredOn: '2026-10-19',
  weekday: 'monday',
  startTime: '08:00',
  studentId: 'a',
  student: { id: 'a', displayName: null },
  present: true,
};
const form = { reportValidity: () => true } as HTMLFormElement;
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
  const e: Evaluation = {
    ...evaluation,
    id: id(7),
    lessonId: l.id,
    teacherId: teacher.id,
    teacher,
  };
  const g: Grade = { ...grade, id: id(8), evaluationId: e.id, studentId: student.id, student };
  const o: AttendanceOccurrence = {
    ...occurrence,
    id: id(9),
    lessonId: l.id,
    studentId: student.id,
    student,
    present: true,
  };
  let http: HttpTestingController, auth: AuthService;
  let params: BehaviorSubject<ReturnType<typeof convertToParamMap>>;
  const url = (path: string) => origin + '/api/v1/' + path;
  const env = (data: AcademicRecord | Lesson) => ({ data, meta: { version: data.version } });
  const page = (data: unknown[]) => ({ data, page: { next: null } });
  beforeEach(async () => {
    params = new BehaviorSubject(convertToParamMap({}));
    await TestBed.configureTestingModule({
      imports: [AcademicRecordsComponent],
      providers: [
        provideRouter(routes),
        { provide: ActivatedRoute, useValue: { queryParamMap: params } },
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
  async function stable(f: ComponentFixture<AcademicRecordsComponent>) {
    await f.whenStable();
    f.detectChanges();
  }
  function lists(es = [e], gs = [g], os = [o], lessons: Lesson[] | null = [l]) {
    for (const [path, data] of [
      ...(lessons ? [['lessons', lessons]] : []),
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
    record: AcademicRecord | null = null,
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
    f.componentInstance.model.close();
    await stable(f);
    const historical = { id: id(10), displayName: 'Aluno histórico' };
    await begin(f, 'attendance-occurrences', 'entries', {
      ...o,
      studentId: historical.id,
      student: historical,
    });
    expect(root.querySelector('dialog')!.textContent).toContain('Aluno histórico');
    expect(root.querySelector('dialog')!.textContent).toContain(historical.id);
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
    expect(f.componentInstance.model.grades()).toHaveSize(3);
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
    const trigger = root.querySelector<HTMLButtonElement>(
      'app-record-actions button[aria-haspopup]',
    )!;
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
    expect(document.activeElement).toBe(root.querySelector('[data-modal-cancel]'));
    expect(root.querySelector('dialog')!.textContent).toContain(e.id);
    button(root.querySelector('dialog')!, 'Cancelar').click();
    await stable(f);
    expect(document.activeElement).toBe(trigger);
    session('student');
    await stable(f);
    const reload = f.componentInstance.model.load();
    lists();
    await reload;
    await stable(f);
    expect(root.querySelector('[popover]')).toBeNull();
    expect(root.querySelector('.list-head button')).toBeNull();
    session('master');
    await stable(f);
    const inactive = f.componentInstance.model.load();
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
      c = f.componentInstance.model;
    await begin(f, 'evaluations', 'create');
    c.evaluationForm.controls.lessonId.setValue(l.id);
    const selecting = c.selectLesson();
    http.expectOne(url('lessons/' + l.id)).flush(env(l));
    await stable(f);
    http.expectOne(url('lessons/' + l.id + '/academic-distribution')).flush({
      data: { lessonId: l.id, offerings: [] },
      meta: { version: l.version },
    });
    await selecting;
    c.evaluationForm.controls.type.setValue('Prova');
    c.evaluationForm.controls.maxScore.setValue(20);
    await stable(f);
    expect(
      (f.nativeElement.querySelector('input[name="teacherId"]') as HTMLInputElement).value,
    ).toBe(teacher.displayName);
    const work = c.submit(f.nativeElement.querySelector('dialog form'));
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
      c = f.componentInstance.model;
    await begin(f, 'grades', 'edit', g);
    c.gradeForm.controls.score.setValue(5);
    c.gradeForm.controls.reason.setValue('Correção');
    await stable(f);
    const write = c.submit(f.nativeElement.querySelector('dialog form'));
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
    await c.submit(f.nativeElement.querySelector('dialog form'));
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
  it('PRD D039/D047 validates meetings, creates one student and patches temporal fields with immutable owner', async () => {
    const f = await load(),
      c = f.componentInstance.model;
    await begin(f, 'attendance-occurrences', 'create');
    c.attendanceForm.controls.lessonId.setValue(l.id);
    c.attendanceForm.controls.meeting.setValue('monday|08:00');
    for (const date of ['', '2026-02-30', '2026-10-20']) {
      c.attendanceForm.controls.occurredOn.setValue(date);
      await c.submit(form);
      http.expectNone(url('attendance-occurrences'));
    }
    c.attendanceForm.controls.occurredOn.setValue('2026-10-19');
    c.attendanceForm.controls.studentId.setValue(student.id);
    const write = c.submit(form);
    const r = http.expectOne(url('attendance-occurrences'));
    expect(r.request.body).toEqual({
      lessonId: l.id,
      occurredOn: o.occurredOn,
      weekday: 'monday',
      startTime: '08:00',
      studentId: student.id,
      present: false,
    });
    r.flush(env({ ...o, present: false }), { status: 201, statusText: 'Created' });
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + o.id)).flush(env({ ...o, present: false }));
    await stable(f);
    lists();
    await write;
    expect(c.occurrences()).toHaveSize(1);
    expect(c.record?.id).toBe(o.id);
    c.close();
    await stable(f);
    await begin(f, 'attendance-occurrences', 'edit', o);
    c.attendanceForm.controls.occurredOn.setValue('2026-10-26');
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
    expect(c.record && 'studentId' in c.record && c.record.studentId).toBe(student.id);
    f.destroy();
  });
  it('PRD D047 entries only target the immutable owner and preserve individual identity on present/absent correction', async () => {
    const f = await load(),
      c = f.componentInstance.model;
    await begin(f, 'attendance-occurrences', 'entries', { ...o, present: false });
    await c.entry(other.id, true);
    http.expectNone((r) => r.method === 'PUT');
    const write = c.entry(student.id, true),
      path = 'attendance-occurrences/' + o.id + '/entries/' + student.id;
    const r = http.expectOne(url(path));
    expect(r.request.method).toBe('PUT');
    expect(r.request.body).toEqual({});
    expect(r.request.headers.get('If-Match')).toBe('"1"');
    const current = { ...o, version: 2, present: true };
    r.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + o.id)).flush(env(current));
    await stable(f);
    lists([e], [g], [current]);
    await write;
    expect(c.record?.id).toBe(o.id);
    c.close();
    await stable(f);
    await begin(f, 'attendance-occurrences', 'entries', current);
    const remove = c.entry(student.id, false),
      del = http.expectOne(url(path));
    expect(del.request.method).toBe('DELETE');
    expect(del.request.headers.get('If-Match')).toBe('"2"');
    const absent = { ...o, version: 3, present: false };
    del.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + o.id)).flush(env(absent));
    await stable(f);
    lists([e], [g], [absent]);
    await remove;
    expect(c.record).toEqual(absent);
    f.destroy();
  });
  it('D046 unknown creation cannot repeat before consultation and expiry cancels transport and clears projected labels', async () => {
    const f = await load(),
      c = f.componentInstance.model;
    await begin(f, 'grades', 'create');
    c.gradeForm.controls.evaluationId.setValue(e.id);
    c.gradeForm.controls.studentId.setValue(student.id);
    c.gradeForm.controls.score.setValue(0);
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
      c = f.componentInstance.model;
    const loading = c.load();
    error('evaluations', 500);
    http.match((r) =>
      ['lessons', 'grades', 'attendance-occurrences'].some((p) => r.url === url(p)),
    );
    await loading;
    await stable(f);
    expect(f.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
    expect(f.nativeElement.textContent).not.toContain('Nenhum registro disponível');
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
      c = f.componentInstance.model;
    await begin(f, 'evaluations', 'edit', e);
    c.evaluationForm.controls.type.setValue('Trabalho');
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
    c.gradeForm.controls.evaluationId.setValue(e.id);
    c.gradeForm.controls.studentId.setValue(student.id);
    c.gradeForm.controls.score.setValue(0);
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
  it('D046 handles validation refusal without pending intent and rejects a collective or incomplete attendance response', async () => {
    const f = await load(),
      c = f.componentInstance.model;
    await begin(f, 'attendance-occurrences', 'create');
    c.attendanceForm.patchValue({
      lessonId: l.id,
      studentId: student.id,
      occurredOn: '2026-10-19',
      meeting: 'monday|08:00',
      present: false,
    });
    const refused = c.submit(form),
      r = http.expectOne(url('attendance-occurrences'));
    r.flush(
      { error: { code: 'VALIDATION_ERROR', message: 'Aluno não elegível', requestId: id(98) } },
      { status: 422, statusText: 'Unprocessable Entity' },
    );
    await refused;
    expect(c.state()).toBe('ready');
    expect(c.pending()).toBeNull();
    expect(c.attendanceForm.controls.studentId.value).toBe(student.id);
    const malformed = c.submit(form),
      bad = http.expectOne(url('attendance-occurrences'));
    bad.flush(
      {
        data: { id: o.id, version: 1, state: 'active', lessonId: l.id, occurredOn: o.occurredOn },
        meta: { version: 1 },
      },
      { status: 201, statusText: 'Created' },
    );
    await malformed;
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
    http.expectNone(url('attendance-occurrences/' + o.id));
    f.destroy();
  });
  // EDGE CASES: form, transport and contextual state are real; only HTTP responses are doubles.
  it('AC-FR-010-02 accepts zero and maximum and refuses missing, negative, infinite or excessive scores before transport', async () => {
    const f = await load(),
      c = f.componentInstance.model;
    await begin(f, 'grades', 'create');
    c.gradeForm.patchValue({ evaluationId: e.id, studentId: student.id });
    for (const score of [null, -1, 6, NaN, Infinity]) {
      c.gradeForm.controls.score.setValue(score);
      await c.submit(form);
      http.expectNone((r) => r.method === 'POST');
    }
    c.gradeForm.controls.score.setValue(5);
    const write = c.submit(form),
      r = http.expectOne(url('grades'));
    expect(r.request.body).toEqual({ evaluationId: e.id, studentId: student.id, score: 5 });
    const max = { ...g, score: 5 };
    r.flush(env(max), { status: 201, statusText: 'Created' });
    await stable(f);
    http.expectOne(url('grades/' + g.id)).flush(env(max));
    await stable(f);
    lists([e], [max]);
    await write;
    expect(c.state()).toBe('success');
    f.destroy();
  });
  it('AC-FR-011-01/04 creates through the individual UI with one POST, explicit present and no change to another student', async () => {
    const f = await load(),
      c = f.componentInstance.model,
      root = f.nativeElement as HTMLElement;
    await begin(f, 'attendance-occurrences', 'create');
    c.attendanceForm.patchValue({
      lessonId: l.id,
      occurredOn: '2026-10-19',
      meeting: 'monday|08:00',
    });
    await c.submit(form);
    http.expectNone((r) => r.method === 'POST');
    await stable(f);
    const select = root.querySelector<HTMLSelectElement>('dialog select[name="studentId"]')!;
    select.value = other.id;
    select.dispatchEvent(new Event('change'));
    const checkbox = root.querySelector<HTMLInputElement>('dialog input[name="present"]')!;
    checkbox.click();
    await stable(f);
    expect(c.attendanceForm.controls.studentId.value).toBe(other.id);
    expect(c.attendanceForm.controls.present.value).toBeTrue();
    const write = c.submit(root.querySelector('dialog form')!),
      r = http.expectOne(url('attendance-occurrences'));
    expect(r.request.body).toEqual({
      lessonId: l.id,
      studentId: other.id,
      occurredOn: '2026-10-19',
      weekday: 'monday',
      startTime: '08:00',
      present: true,
    });
    expect(r.request.headers.get('Authorization')).toBe('Bearer synthetic-token');
    const created = { ...o, id: id(21), studentId: other.id, student: other, version: 1 };
    r.flush(env(created), { status: 201, statusText: 'Created' });
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + created.id)).flush(env(created));
    await stable(f);
    lists([e], [g], [o, created]);
    await write;
    await stable(f);
    expect(c.occurrences().find((x) => x.id === o.id)).toEqual(o);
    expect(c.occurrences().find((x) => x.id === created.id)?.version).toBe(1);
    expect(root.querySelector('dialog')!.textContent).toContain('Operação confirmada');
    f.destroy();
  });
  it('AC-FR-011-04 corrects only present on a historical meeting and locks the student and lesson controls', async () => {
    const f = await load(),
      c = f.componentInstance.model,
      root = f.nativeElement as HTMLElement;
    await begin(f, 'attendance-occurrences', 'edit', o);
    c.lessons.set([{ ...l, meetings: [], studentIds: [], students: [] }]);
    await stable(f);
    expect(
      root.querySelector<HTMLSelectElement>('dialog select[name="studentId"]')!.disabled,
    ).toBeTrue();
    expect(
      root.querySelector<HTMLSelectElement>('dialog select[name="lessonId"]')!.disabled,
    ).toBeTrue();
    expect(root.querySelector<HTMLSelectElement>('dialog select[name="meeting"]')!.value).toBe(
      'monday|08:00',
    );
    c.attendanceForm.controls.present.setValue(false);
    const write = c.submit(root.querySelector('dialog form')!),
      r = http.expectOne(url('attendance-occurrences/' + o.id));
    expect(r.request.body).toEqual({ present: false });
    expect(r.request.headers.get('If-Match')).toBe('"1"');
    const current = { ...o, present: false, version: 2 };
    r.flush(env(current));
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + o.id)).flush(env(current));
    await stable(f);
    lists([e], [g], [current]);
    await write;
    expect(c.record).toEqual(current);
    expect(c.state()).toBe('success');
    f.destroy();
  });
  it('AC-FR-011-04 refuses stale attendance, consults the same individual ID and retains the proposed correction', async () => {
    const f = await load(),
      c = f.componentInstance.model;
    await begin(f, 'attendance-occurrences', 'edit', o);
    c.attendanceForm.patchValue({ occurredOn: '2026-10-26', present: false });
    const write = c.submit(form),
      r = http.expectOne(url('attendance-occurrences/' + o.id));
    expect(r.request.body).toEqual({ occurredOn: '2026-10-26', present: false });
    r.flush(
      { error: { code: 'CONFLICT', message: 'Versão obsoleta', requestId: id(98) } },
      { status: 409, statusText: 'Conflict' },
    );
    await write;
    expect(c.state()).toBe('conflict');
    const checking = c.check(),
      current = { ...o, version: 3 };
    http.expectOne(url('attendance-occurrences/' + o.id)).flush(env(current));
    await stable(f);
    lists([e], [g], [current]);
    await checking;
    await c.review();
    expect(c.record?.id).toBe(o.id);
    expect(c.record?.version).toBe(3);
    expect(c.attendanceForm.getRawValue()).toEqual({
      lessonId: l.id,
      studentId: student.id,
      occurredOn: '2026-10-26',
      meeting: 'monday|08:00',
      present: false,
    });
    expect(c.attendanceForm.controls.studentId.disabled).toBeTrue();
    expect(c.message()).toBe('');
    expect(c.locked()).toBeFalse();
    http.expectNone((request) => request.method !== 'GET');
    f.destroy();
  });
  it('AC-R12-001-01: a dependent lesson lookup does not bypass draft confirmation', async () => {
    const f = await load();
    const c = f.componentInstance.model;
    await begin(f, 'attendance-occurrences', 'create');
    c.attendanceForm.patchValue({ occurredOn: '2026-10-26', lessonId: l.id });
    const lookup = c.selectLesson();
    const reading = http.expectOne(url('lessons/' + l.id));
    await stable(f);
    const editor = f.nativeElement.querySelector('#academic-record-modal') as HTMLDialogElement;
    button(editor, 'Fechar').click();
    const confirmation = editor.querySelector('dialog[open]') as HTMLDialogElement;
    expect(confirmation.open).toBeTrue();
    button(confirmation, 'Continuar editando').click();
    expect(c.attendanceForm.controls.lessonId.value).toBe(l.id);
    expect(c.attendanceForm.controls.occurredOn.value).toBe('2026-10-26');

    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    button(confirmation, 'Descartar edição').click();
    await stable(f);
    expect(c.open()).toBeFalse();
    reading.flush(env(l));
    await lookup;
    expect(c.attendanceForm.controls.lessonId.value).toBe('');
    expect(c.attendanceForm.controls.occurredOn.value).toBe('');
    http.expectNone((request) => request.method !== 'GET');
  });

  it('AC-R12-002-03: confirmed rejection retains the correction and requires discard confirmation', async () => {
    const f = await load();
    const c = f.componentInstance.model;
    await begin(f, 'grades', 'edit', g);
    c.gradeForm.patchValue({ score: 5, reason: 'Correção' });
    const writing = c.submit(form);
    error('grades/' + g.id, 422);
    await writing;
    await stable(f);
    expect(c.pending()).toBeNull();
    expect(c.gradeForm.controls.reason.value).toBe('Correção');
    const editor = f.nativeElement.querySelector('#academic-record-modal') as HTMLDialogElement;
    button(editor, 'Fechar').click();
    const confirmation = editor.querySelector('dialog[open]') as HTMLDialogElement;
    expect(confirmation).not.toBeNull();
    button(confirmation, 'Continuar editando').click();
    expect(c.gradeForm.controls.score.value).toBe(5);
    expect(c.open()).toBeTrue();
    http.expectNone((request) => request.method !== 'GET');
  });

  it('D046 preserves individual creation intent and key on unknown result; retry requires consultation', async () => {
    const f = await load(),
      c = f.componentInstance.model;
    await begin(f, 'attendance-occurrences', 'create');
    c.attendanceForm.patchValue({
      lessonId: l.id,
      studentId: student.id,
      occurredOn: '2026-10-19',
      meeting: 'monday|08:00',
      present: false,
    });
    const write = c.submit(form),
      r = http.expectOne(url('attendance-occurrences'));
    const key = r.request.headers.get('Idempotency-Key'),
      body = r.request.body;
    r.error(new ProgressEvent('network'));
    await write;
    c.close();
    await stable(f);
    c.resume();
    await stable(f);
    await c.submit(form);
    http.expectNone((req) => req.method === 'POST');
    const checking = c.check();
    http.expectOne((req) => req.url === url('attendance-occurrences')).flush(page([]));
    await stable(f);
    lists();
    await checking;
    const retry = c.review(),
      post = http.expectOne(url('attendance-occurrences'));
    expect(post.request.headers.get('Idempotency-Key')).toBe(key);
    expect(post.request.body).toEqual(body);
    const absent = { ...o, present: false };
    post.flush(env(absent), { status: 201, statusText: 'Created' });
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + o.id)).flush(env(absent));
    await stable(f);
    lists([e], [g], [absent]);
    await retry;
    expect(c.record).toEqual(absent);
    expect(c.state()).toBe('success');
    f.destroy();
  });
  it('D046/FR009 rejects an inconsistent teacher relation instead of confirming it', async () => {
    const f = await load(),
      c = f.componentInstance.model;
    await begin(f, 'evaluations', 'create');
    c.evaluationForm.patchValue({ lessonId: l.id, type: 'Prova', maxScore: 5 });
    const write = c.submit(form),
      r = http.expectOne(url('evaluations'));
    r.flush(env(e), { status: 201, statusText: 'Created' });
    await stable(f);
    http.expectOne(url('evaluations/' + e.id)).flush(env(e));
    await stable(f);
    http.expectOne(url('lessons/' + l.id)).flush(env({ ...l, teacherId: id(30) }));
    await write;
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
    f.destroy();
  });
  it('D046 unknown inactivation requires an authorized inactive identity; a missing detail is not confirmation', async () => {
    const f = await load(),
      c = f.componentInstance.model;
    await begin(f, 'grades', 'deactivate', g);
    const write = c.deactivate(),
      r = http.expectOne(url('grades/' + g.id));
    r.error(new ProgressEvent('network'));
    await write;
    const checking = c.check();
    http.expectOne((req) => req.url === url('grades')).flush(page([]));
    await checking;
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
    const again = c.check(),
      current = { ...g, state: 'inactive' as const, version: 2 };
    http.expectOne((req) => req.url === url('grades')).flush(page([current]));
    await stable(f);
    lists([e], [current]);
    await again;
    expect(c.state()).toBe('unknown');
    expect(c.message()).toContain('pedido segue sem confirmação');
    expect(c.pending()?.record?.id).toBe(g.id);
    f.destroy();
  });
  it('D046 closing a delayed edit ignores its response; student/worker cannot write and worker cannot query', async () => {
    const f = await load(),
      c = f.componentInstance.model;
    const opening = f.componentInstance.begin('grades', 'edit', g);
    http.expectOne((req) => req.url === url('lessons')).flush(page([l]));
    await stable(f);
    const detail = http.expectOne(url('grades/' + g.id));
    c.close();
    detail.flush(env(g));
    await opening;
    await stable(f);
    expect(c.record).toBeNull();
    expect(c.gradeForm.controls.studentId.value).toBe('');
    session('student');
    await c.begin('grades', 'create');
    await c.entry(student.id, true);
    http.expectNone((req) => req.method !== 'GET');
    expect(c.open()).toBeFalse();
    session('worker');
    await c.load();
    http.expectNone((req) => req.url.startsWith(url('')));
    f.destroy();
  });

  // PRD AC-R12-007-06: server classification and physical grades use the exact attempt.
  const offering: Offering = {
    id: id(71), version: 4, curriculumId: id(72), ordinal: 1, cohort: 'Turma A',
    calendar: { year: 2026, calendarPeriod: 2 }, startsOn: '2026-08-01', endsOn: '2026-12-01',
    state: 'open', policyId: id(74), shiftId: id(75),
    subjects: [{ subjectId: l.subjectId, subjectName: 'Matemática', gradeCeiling: '5.00' }],
  };
  const secondOffering: Offering = { ...offering, id: id(76), cohort: 'Turma B' };
  const planned: Evaluation = {
    ...e, type: 'Prova 2', exactMaxScore: '5.00', assessedOn: '2026-10-19', applicationStatus: 'planned',
  };
  const declaredApplication = {
    applicationStatus: 'applied' as const,
    assessedOn: '2026-10-19',
    appliedAt: '2026-10-19T09:00:00-03:00',
  };
  const endedAttempt: AcademicAttempt = {
    id: id(77), version: 2, studentId: student.id, journeyId: id(78),
    offeringId: offering.id, lessonId: l.id, obligationId: id(79),
    destinationCurriculumId: offering.curriculumId, originCurriculumId: offering.curriculumId,
    participationFrom: offering.startsOn, endedOn: '2026-10-19',
    localEvaluationIds: [e.id], coveredEvaluationIds: [], state: 'ended',
  };
  const secondAttempt: AcademicAttempt = {
    ...endedAttempt, id: id(80), offeringId: secondOffering.id, obligationId: id(81),
  };
  const retiredLesson = {
    ...l, students: [other], studentIds: [other.id],
  };
  const distributionUrl = url('lessons/' + l.id + '/academic-distribution');
  const applicationUrl = url('evaluations/' + e.id);
  const attemptUrl = url('academic/attempts');
  const requirementUrl = (attempt: AcademicAttempt) => attemptUrl + '/' + attempt.id + '/evaluation-requirements';

  function distribution(current: Evaluation, offers: Offering[]) {
    return {
      data: {
        lessonId: l.id, gradeCeiling: '5.00', regularMaximumTotal: '5.00', complete: true,
        evaluations: [{ evaluationId: current.id, maximum: '5.00', version: current.version }],
        offerings: offers.map((offer) => ({ offeringId: offer.id, version: offer.version })),
      },
      meta: { version: l.version },
    };
  }

  it('R1.3 AC-001: revalidates the exact offering and keeps the titular view scoped to that attempt', async () => {
    session('student');
    const closed: Offering = { ...secondOffering, state: 'concluded', closedAt: '2026-12-01T12:00:00Z' };
    params.next(convertToParamMap({ lessonId: l.id, offeringId: closed.id }));
    const f = TestBed.createComponent(AcademicRecordsComponent);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Carregando a rotina da aula');
    expect(f.nativeElement.textContent).not.toContain(e.type);
    http.expectOne(url('lessons/' + l.id)).flush(env(retiredLesson));
    await stable(f);
    http.expectOne(url('academic/offerings/' + closed.id)).flush({ data: closed, meta: { version: closed.version } });
    http.expectOne((r) => r.url === url('academic/offerings/' + closed.id + '/lessons'))
      .flush(page([{ lessonId: l.id }]));
    await stable(f);
    const foreignGrade: Grade = { ...g, attemptId: endedAttempt.id, exactScore: '4' };
    const ownGrade: Grade = { ...g, id: id(84), attemptId: secondAttempt.id, score: 3, exactScore: '3' };
    lists([planned], [foreignGrade, ownGrade], [], null);
    await stable(f);
    await stable(f);
    expect(f.componentInstance.model.entryState()).toBe('ready');
    expect(f.componentInstance.model.lessonFilterId()).toBe(l.id);
    expect(f.nativeElement.querySelector('app-academic-routine-panel')).not.toBeNull();
    http.expectOne(distributionUrl).flush(distribution(planned, [offering, closed]));
    http.expectOne((r) => r.url === url('academic/occurrences')).flush(page([]));
    await stable(f);
    http.expectOne(url('academic/offerings/' + offering.id)).flush({ data: offering, meta: { version: offering.version } });
    await stable(f);
    const read = http.expectOne((r) => r.url === attemptUrl);
    expect(read.request.params.get('offeringId')).toBe(closed.id);
    read.flush(page([endedAttempt, secondAttempt]));
    await stable(f);
    const model = f.componentInstance.model;
    expect(model.entryState()).toBe('ready');
    expect(model.routineOffering()?.state).toBe('concluded');
    expect(model.attempts().map((item) => item.id)).toEqual([secondAttempt.id]);
    expect(model.visible('grades')).toEqual([ownGrade]);
    expect(f.nativeElement.textContent).toContain('Turma B');
    expect(f.nativeElement.textContent).not.toContain(endedAttempt.id);
    expect(f.nativeElement.textContent).not.toContain('Criar avaliação');
  });

  it('R1.3 AC-001: discards a stale route read, refuses invalid parameters and clears entry on the menu', async () => {
    params.next(convertToParamMap({ lessonId: l.id, offeringId: offering.id }));
    const f = TestBed.createComponent(AcademicRecordsComponent);
    f.detectChanges();
    const late = http.expectOne(url('lessons/' + l.id));
    for (const input of [
      { offeringId: offering.id },
      { lessonId: '', offeringId: offering.id },
      { lessonId: [l.id, l.id], offeringId: offering.id },
      { lessonId: l.id, offeringId: [offering.id, offering.id] },
      { lessonId: l.id, offeringId: 'invalido' },
    ]) {
      params.next(convertToParamMap(input));
      await stable(f);
      expect(f.componentInstance.model.entryState()).toBe('unavailable');
      http.expectNone((r) => r.method === 'GET');
    }
    late.flush(env(l));
    await stable(f);
    http.expectNone((r) => r.method === 'GET');
    expect(f.nativeElement.textContent).toContain('indisponível neste contexto');
    params.next(convertToParamMap({}));
    await stable(f);
    lists();
    await stable(f);
    expect(f.componentInstance.model.entryState()).toBe('menu');
    expect(f.componentInstance.model.lessonFilter.value).toBe('');
    expect(f.nativeElement.querySelector('select[name="lessonFilter"]')).not.toBeNull();
  });

  it('R1.3 AC-001: discards the original context read and checks the new context before exposing the pair', async () => {
    params.next(convertToParamMap({ lessonId: l.id, offeringId: offering.id }));
    const f = TestBed.createComponent(AcademicRecordsComponent);
    f.detectChanges();
    const original = http.expectOne(url('lessons/' + l.id));
    session('student');
    expect(original.cancelled).toBeTrue();
    await stable(f);
    http.expectOne(url('lessons/' + l.id)).flush({
      error: { code: 'NOT_FOUND', message: 'Indisponível', requestId: id(95) },
    }, { status: 404, statusText: 'Not Found' });
    await stable(f);
    expect(f.componentInstance.model.entryState()).toBe('unavailable');
    expect(f.componentInstance.model.evaluations()).toEqual([]);
    expect(f.nativeElement.querySelector('app-academic-routine-panel')).toBeNull();
    http.expectNone((r) => r.url.includes('/academic/offerings/'));
  });

  it('R1.3 AC-001: accepts only the genuinely legacy lesson without an offering', async () => {
    params.next(convertToParamMap({ lessonId: l.id }));
    const f = TestBed.createComponent(AcademicRecordsComponent);
    f.detectChanges();
    http.expectOne(url('lessons/' + l.id)).flush(env(l));
    await stable(f);
    http.expectOne(distributionUrl).flush(distribution(e, [offering]));
    await stable(f);
    expect(f.componentInstance.model.entryState()).toBe('unavailable');
    const retry = f.componentInstance.model.refreshEntry();
    http.expectOne(url('lessons/' + l.id)).flush(env(l));
    await stable(f);
    http.expectOne(distributionUrl).flush(distribution(e, []));
    await stable(f);
    lists([e], [g], [o], null);
    await retry;
    await stable(f);
    expect(f.componentInstance.model.entryState()).toBe('ready');
    expect(f.componentInstance.model.visible('grades')).toEqual([g]);
    expect(f.nativeElement.textContent).toContain('Criar avaliação');
    expect(f.nativeElement.querySelector('select[name="routineOffering"]')).toBeNull();
  });

  async function openRoutine(
    current: Evaluation, grades: Grade[], offers: Offering[] = [offering],
    occurrences: AcademicOccurrence[] = [], attempts: AcademicAttempt[] = [endedAttempt],
    otherEvaluations: Evaluation[] = [],
  ) {
    const f = TestBed.createComponent(AcademicRecordsComponent);
    f.detectChanges();
    lists([current, ...otherEvaluations], grades, [o], [retiredLesson]);
    await stable(f);
    f.componentInstance.model.lessonFilter.setValue(l.id);
    await stable(f);
    http.expectOne(distributionUrl).flush(distribution(current, offers));
    http.expectOne((r) => r.url === url('academic/occurrences')).flush(page(occurrences));
    await stable(f);
    for (const offer of offers) {
      http.expectOne(url('academic/offerings/' + offer.id)).flush({
        data: offer, meta: { version: offer.version },
      });
    }
    await stable(f);
    if (offers.length === 1) {
      http.expectOne((r) => r.url === attemptUrl).flush(page(attempts));
      await stable(f);
    }
    return f;
  }

  async function chooseOffering(f: ComponentFixture<AcademicRecordsComponent>, selected: AcademicAttempt) {
    const control = f.nativeElement.querySelector('select[name="routineOffering"]') as HTMLSelectElement;
    control.value = selected.offeringId;
    control.dispatchEvent(new Event('change'));
    await stable(f);
    const read = http.expectOne((r) => r.url === attemptUrl);
    expect(read.request.params.get('offeringId')).toBe(selected.offeringId);
    read.flush(page([selected]));
    await stable(f);
  }

  async function settleRoutineRefresh(
    f: ComponentFixture<AcademicRecordsComponent>,
    current: Evaluation,
    grades: Grade[],
    attempt: AcademicAttempt,
    status: 'required_recorded' | 'required_pending',
  ) {
    let requirementReads = 0;
    for (let wave = 0; wave < 6; wave++) {
      await stable(f);
      for (const read of http.match((r) => r.method === 'GET')) {
        const target = read.request.url;
        if (target === distributionUrl) read.flush(distribution(current, [offering]));
        else if (target === url('academic/offerings/' + offering.id)) {
          read.flush({ data: offering, meta: { version: offering.version } });
        } else if (target === attemptUrl) read.flush(page([attempt]));
        else if (target === url('academic/occurrences')) read.flush(page([]));
        else if (target === requirementUrl(attempt)) {
          requirementReads++;
          read.flush(page([{ evaluationId: current.id, status }]));
        } else if (target === url('lessons')) read.flush(page([retiredLesson]));
        else if (target === url('evaluations')) read.flush(page([current]));
        else if (target === url('grades')) read.flush(page(grades));
        else if (target === url('attendance-occurrences')) read.flush(page([o]));
        else fail('GET inesperado: ' + target);
      }
    }
    await stable(f);
    expect(requirementReads).toBe(1);
  }

  it('F01-FR007 cria a primeira avaliação planejada pela aula vinculada e reagenda o mesmo registro', async () => {
    const f = TestBed.createComponent(AcademicRecordsComponent);
    f.detectChanges();
    lists([], [], []);
    await stable(f);
    const c = f.componentInstance.model;
    const root = f.nativeElement as HTMLElement;
    await begin(f, 'evaluations', 'create');
    const lessonChoice = root.querySelector('dialog select[name="lessonId"]') as HTMLSelectElement;
    lessonChoice.value = l.id;
    lessonChoice.dispatchEvent(new Event('change'));
    http.expectOne(url('lessons/' + l.id)).flush(env(l));
    await stable(f);
    const mapped = distribution(planned, [offering]);
    http.expectOne(distributionUrl).flush({
      ...mapped,
      data: { ...mapped.data, regularMaximumTotal: '0.00', complete: false, evaluations: [] },
    });
    await stable(f);
    expect(c.evaluationForm.controls.applicationStatus.value).toBe('planned');
    expect(root.querySelector('dialog input[name="assessedOn"]')).not.toBeNull();
    expect(root.querySelector('dialog input[name="appliedAt"]')).toBeNull();
    c.evaluationForm.patchValue({
      type: planned.type, maxScore: planned.maxScore, assessedOn: planned.assessedOn,
    });
    const creating = c.submit(form);
    const create = http.expectOne({ method: 'POST', url: url('evaluations') });
    expect(create.request.headers.get('Idempotency-Key')).toBeTruthy();
    expect(create.request.body).toEqual({
      lessonId: l.id, teacherId: l.teacherId, type: planned.type, maxScore: planned.maxScore,
      assessedOn: planned.assessedOn, applicationStatus: 'planned',
    });
    create.flush(env(planned), { status: 201, statusText: 'Created' });
    await stable(f);
    lists([planned], [], []);
    await creating;
    expect(c.state()).toBe('success');
    c.close();
    await stable(f);

    await begin(f, 'evaluations', 'edit', planned);
    const rescheduled = { ...planned, assessedOn: '2026-10-26', version: 2 };
    c.evaluationForm.controls.assessedOn.setValue(rescheduled.assessedOn);
    const editing = c.submit(form);
    const patch = http.expectOne({ method: 'PATCH', url: applicationUrl });
    expect(patch.request.headers.get('If-Match')).toBe('"1"');
    expect(patch.request.body).toEqual({ assessedOn: rescheduled.assessedOn });
    patch.flush(env(rescheduled));
    await stable(f);
    lists([rescheduled], [], []);
    await editing;
    expect(c.evaluationForm.controls.maxScore.value).toBe(planned.maxScore);
    expect(c.evaluationForm.controls.applicationStatus.value).toBe('planned');
    expect(c.state()).toBe('success');
    f.destroy();
  });

  it('R1.3 AC-001: creates an applied evaluation with the declared civil date and instant', async () => {
    const f = await openRoutine(planned, []);
    await begin(f, 'evaluations', 'create');
    const c = f.componentInstance.model;
    c.evaluationForm.patchValue({
      type: 'Prova aplicada', maxScore: 5, ...declaredApplication,
    });
    const saving = c.submit(form);
    const command = http.expectOne({ method: 'POST', url: url('evaluations') });
    expect(command.request.body).toEqual({
      lessonId: l.id, teacherId: l.teacherId, type: 'Prova aplicada', maxScore: 5,
      ...declaredApplication,
    });
    const applied = { ...planned, id: id(85), type: 'Prova aplicada', ...declaredApplication };
    command.flush(env(applied), { status: 201, statusText: 'Created' });
    await stable(f);
    lists([planned, applied], [], []);
    await saving;
    await refreshedClosure(f, offering, applied, []);
    expect(c.state()).toBe('success');
    expect(c.evaluations()).toContain(applied);
    f.destroy();
  });

  it('R1.3 AC-001: associates a late application refusal with the original send and keeps the corrected draft', async () => {
    const f = await openRoutine(planned, []);
    const c = f.componentInstance.model;
    f.componentInstance.runAction('evaluations', 'confirmApplication', planned);
    http.expectOne((r) => r.url === url('lessons')).flush(page([retiredLesson]));
    await stable(f);
    http.expectOne(applicationUrl).flush(env(planned));
    await stable(f);
    c.evaluationForm.patchValue(declaredApplication);
    const original = c.submit(form);
    const request = http.expectOne({ method: 'PATCH', url: applicationUrl });
    await stable(f);
    const dialog = f.nativeElement.querySelector('dialog[open]') as HTMLDialogElement;
    const date = dialog.querySelector('input[name="assessedOn"]') as HTMLInputElement;
    const instant = dialog.querySelector('input[name="appliedAt"]') as HTMLInputElement;
    expect(date.matches(':disabled')).toBeFalse();
    date.value = '2026-10-18';
    date.dispatchEvent(new Event('input'));
    instant.value = '2026-10-18T09:00:00-03:00';
    instant.dispatchEvent(new Event('input'));
    const firstKey = request.request.headers.get('Idempotency-Key');
    request.flush({
      error: { code: 'APPLICATION_INSTANT_INVALID', message: 'O instante do primeiro envio foi recusado.', requestId: id(93) },
    }, { status: 422, statusText: 'Unprocessable Entity' });
    await original;
    await stable(f);
    expect(c.state()).toBe('ready');
    expect(c.message()).toContain('O envio anterior foi recusado');
    expect(date.getAttribute('aria-invalid')).toBeNull();
    expect(date.value).toBe('2026-10-18');
    expect(c.evaluations()[0].applicationStatus).toBe('planned');
    http.expectNone((req) => req.method === 'PATCH');

    const sending = c.submit(form);
    const corrected = http.expectOne({ method: 'PATCH', url: applicationUrl });
    expect(corrected.request.headers.get('Idempotency-Key')).not.toBe(firstKey);
    expect(corrected.request.body).toEqual({
      applicationStatus: 'applied', assessedOn: date.value, appliedAt: instant.value,
    });
    const applied = { ...planned, ...corrected.request.body, version: 2 };
    corrected.flush(env(applied));
    await stable(f);
    http.expectOne({ method: 'GET', url: applicationUrl }).flush(env(applied));
    await stable(f);
    lists([applied], [], []);
    await sending;
    await refreshedClosure(f, offering, applied, []);
    expect(c.evaluations()[0]).toEqual(jasmine.objectContaining({
      id: planned.id, type: planned.type, maxScore: planned.maxScore,
    }));
    f.destroy();
  });

  for (const outcome of [
    200, 422, 403, 409, 'scope denied after confirmation', 'scope check unavailable',
  ] as const) {
    it('R1.3 INT-EDITORES-021: protege o rascunho de Y da resposta tardia ' + outcome + ' de X', async () => {
      const otherEvaluation = { ...planned, id: id(88), type: 'Prova 3' };
      const f = await openRoutine(planned, [], [offering], [], [endedAttempt], [otherEvaluation]);
      const model = f.componentInstance.model;
      const root = f.nativeElement as HTMLElement;
      const otherUrl = url('evaluations/' + otherEvaluation.id);
      const editor = () => root.querySelector<HTMLDialogElement>('#academic-record-modal')!;
      const discard = () => editor().querySelector<HTMLDialogElement>('dialog[open]')!;
      const openApplication = async (target: Evaluation) => {
        f.componentInstance.runAction('evaluations', 'confirmApplication', target);
        http.expectOne((r) => r.url === url('lessons')).flush(page([retiredLesson]));
        await stable(f);
        http.expectOne(url('evaluations/' + target.id)).flush(env(target));
        await stable(f);
      };

      await openApplication(planned);
      model.evaluationForm.patchValue(declaredApplication);
      const sending = model.submit(form);
      const write = http.expectOne({ method: 'PATCH', url: applicationUrl });
      const key = write.request.headers.get('Idempotency-Key') ?? undefined;
      await stable(f);
      editor().querySelector<HTMLButtonElement>('.close-button')!.click();
      await stable(f);
      button(discard(), 'Descartar edição').click();
      await stable(f);
      expect(root.querySelector('dialog[open]')).toBeNull();
      expect(model.detachedEdit()?.pending.key).toBe(key);
      expect(f.componentInstance.availableActions('evaluations', planned).every(({ disabled }) => disabled)).toBeTrue();
      expect(f.componentInstance.availableActions('evaluations', otherEvaluation)
        .some(({ id, disabled }) => id === 'confirmApplication' && !disabled)).toBeTrue();

      await openApplication(otherEvaluation);
      model.evaluationForm.patchValue(declaredApplication);
      await stable(f);
      expect(model.hasDraftChanges()).toBeTrue();
      editor().querySelector<HTMLButtonElement>('.close-button')!.click();
      await stable(f);
      const keep = button(discard(), 'Continuar editando');
      expect(document.activeElement).toBe(keep);
      if (typeof outcome === 'string' || outcome === 200) {
        const applied = { ...planned, ...declaredApplication, version: 2 };
        write.flush(env(applied));
        await stable(f);
        const reread = http.expectOne({ method: 'GET', url: applicationUrl });
        if (typeof outcome === 'string') {
          const denied = { error: { code: 'FORBIDDEN', message: 'Acesso revogado.', requestId: id(93) } };
          const forbidden = { status: 403, statusText: 'Forbidden' };
          reread.flush(denied, forbidden);
          await stable(f);
          const lessonRead = http.expectOne(url('lessons/' + retiredLesson.id));
          if (outcome === 'scope denied after confirmation') {
            lessonRead.flush(denied, forbidden);
            await sending;
            await stable(f);
            expect(auth.context()).not.toBeNull();
            expect(root.querySelector('dialog[open]')).toBeNull();
            expect(model.lessonFilter.value).toBe('');
            expect(model.detachedEdit()).toBeNull();
            expect(model.evaluations()).toEqual([]);
            expect(model.record).toBeNull();
            http.expectNone({ method: 'PATCH', url: otherUrl });
            f.destroy();
            return;
          }
          lessonRead.flush(null, { status: 503, statusText: 'Unavailable' });
        } else {
          reread.flush(env(applied));
          await refreshedClosure(f, offering, applied, []);
        }
      } else {
        const codes: Record<number, string> = {
          422: 'APPLICATION_INSTANT_INVALID', 403: 'FORBIDDEN', 409: 'VERSION_CONFLICT',
        };
        write.flush(
          { error: { code: codes[outcome], message: 'Resposta apenas do alvo X.', requestId: id(93) } },
          { status: outcome, statusText: 'Error' },
        );
      }

      await sending;
      await stable(f);
      expect(model.record?.id).toBe(otherEvaluation.id);
      expect(model.state()).toBe('ready');
      expect(model.message()).toBe('');
      expect(model.applicationError()).toBe('');
      expect(model.evaluationForm.controls.assessedOn.value).toBe(declaredApplication.assessedOn);
      expect(model.evaluationForm.controls.appliedAt.value).toBe(declaredApplication.appliedAt);
      expect(discard().open).toBeTrue();
      expect(document.activeElement).toBe(keep);
      expect(editor().textContent).not.toContain('Resposta apenas do alvo X');
      expect(model.evaluation(otherEvaluation.id)?.applicationStatus).toBe('planned');
      if (outcome === 200) expect(model.evaluation(planned.id)?.applicationStatus).toBe('applied');
      if (outcome === 403) expect(model.evaluation(planned.id)?.applicationStatus).toBe('planned');
      if (outcome === 409) expect(model.detachedEdit()?.state).toBe('conflict');
      if (outcome === 'scope check unavailable') {
        expect(model.detachedEdit()?.state).toBe('unknown');
        expect(model.detachedEdit()?.pending.acknowledged).toBeTrue();
        expect(model.lessonFilter.value).toBe(retiredLesson.id);
      }
      keep.click();
      await stable(f);
      expect(editor().open).toBeTrue();
      expect(model.hasDraftChanges()).toBeTrue();
      http.expectNone({ method: 'PATCH', url: otherUrl });
    });
  }

  it('F01-FR007 confirma a aplicação pelo instante real e recupera a mesma operação por recibo', async () => {
    const physicalGrade = { ...g, exactScore: '0', attemptId: endedAttempt.id };
    const f = await openRoutine(planned, [physicalGrade]);
    const c = f.componentInstance.model;
    const history = c.selectHistoricalAttempt(endedAttempt.id);
    http.expectOne((r) => r.url === requirementUrl(endedAttempt))
      .flush(page([{ evaluationId: e.id, status: 'exempt' }]));
    await history;
    await stable(f);
    const root = f.nativeElement as HTMLElement;
    expect(root.querySelector('.history-table tbody')?.textContent).toContain('Dispensada nesta tentativa');
    expect(root.querySelector('.history-table tbody td')?.textContent?.trim()).toBe('0');

    f.componentInstance.runAction('evaluations', 'confirmApplication', planned);
    http.expectOne((r) => r.url === url('lessons')).flush(page([retiredLesson]));
    await stable(f);
    http.expectOne(applicationUrl).flush(env(planned));
    await stable(f);
    const dialog = root.querySelector('dialog[open]') as HTMLDialogElement;
    expect(document.activeElement).toBe(dialog.querySelector('input[name="assessedOn"]'));
    c.evaluationForm.patchValue({ assessedOn: declaredApplication.assessedOn, appliedAt: '2026-10-20T09:00:00-03:00' });
    await c.submit(form);
    await stable(f);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('deslocamento UTC');
    expect(dialog.querySelector('input[name="appliedAt"]')?.getAttribute('aria-describedby')).toContain('application-help');
    http.expectNone((r) => r.method === 'PATCH');

    c.evaluationForm.patchValue({ appliedAt: declaredApplication.appliedAt });
    const confirming = c.submit(form);
    const command = http.expectOne({ method: 'PATCH', url: applicationUrl });
    expect(command.request.body).toEqual(declaredApplication);
    expect(command.request.headers.get('If-Match')).toBe('"1"');
    const key = command.request.headers.get('Idempotency-Key');
    command.flush(
      { error: { code: 'OPERATION_PENDING', message: 'Processando o comando.', requestId: id(93) } },
      { status: 409, statusText: 'Conflict' },
    );
    await confirming;
    expect(c.state()).toBe('unknown');
    await c.submit(form);
    http.expectNone((r) => r.method === 'PATCH');

    const deniedReading = c.check();
    http.expectOne((r) => r.url === url('operation-receipts')).flush(
      { error: { code: 'FORBIDDEN', message: 'Consulta do recibo recusada.', requestId: id(94) } },
      { status: 403, statusText: 'Forbidden' },
    );
    await stable(f);
    http.expectOne({ method: 'GET', url: applicationUrl }).flush(env(planned));
    await deniedReading;
    expect(c.state()).toBe('unknown');
    expect(c.pending()?.key).toBe(key!);
    expect(c.evaluation(e.id)?.applicationStatus).toBe('planned');
    await c.submit(form);
    http.expectNone((r) => r.method === 'PATCH');

    const reading = c.check();
    const byCommand = http.expectOne((r) => r.url === url('operation-receipts'));
    expect(byCommand.request.headers.get('Idempotency-Key')).toBe(key);
    expect(byCommand.request.params.get('method')).toBe('PATCH');
    expect(byCommand.request.params.get('path')).toBe('/api/v1/evaluations/' + e.id);
    const applied = { ...planned, ...declaredApplication, version: 2 };
    byCommand.flush({
      data: {
        receiptId: id(82), operationId: 'updateEvaluation', state: 'committed',
        committedAt: '2026-10-20T10:01:00Z', expiresAt: '2026-10-21T10:01:00Z',
        resourceIds: [e.id, l.id], result: applied,
      },
      meta: { version: 1 },
    });
    await stable(f);
    http.expectOne({ method: 'GET', url: applicationUrl }).flush(env(applied));
    await settleRoutineRefresh(f, applied, [physicalGrade], endedAttempt, 'required_recorded');
    await reading;
    expect(c.state()).toBe('success');
    expect(c.evaluationForm.controls.maxScore.value).toBe(planned.maxScore);
    expect(root.querySelector('.history-table tbody')?.textContent).toContain('Registrada');
    expect(root.querySelector('.history-table tbody td')?.textContent?.trim()).toBe('0');
    http.expectNone((r) => r.method === 'PATCH');
    f.destroy();
  });

  it('R1.3 AC-003 hides an unavailable receipt target and keeps the original command recoverable', async () => {
    const f = await openRoutine(planned, []);
    const model = f.componentInstance.model;
    const root = f.nativeElement as HTMLElement;
    f.componentInstance.runAction('evaluations', 'confirmApplication', planned);
    http.expectOne(req => req.url === url('lessons')).flush(page([retiredLesson]));
    await stable(f);
    http.expectOne(applicationUrl).flush(env(planned));
    await stable(f);
    model.evaluationForm.patchValue(declaredApplication);
    const sending = model.submit(form);
    const write = http.expectOne({ method: 'PATCH', url: applicationUrl });
    const key = write.request.headers.get('Idempotency-Key');
    write.error(new ProgressEvent('network'));
    await sending;

    const reading = model.check();
    http.expectOne(req => req.url === url('operation-receipts')).flush(
      { error: { code: 'RECEIPT_UNAVAILABLE', message: 'Recibo indisponível.', requestId: id(93) } },
      { status: 404, statusText: 'Not Found' },
    );
    await stable(f);
    http.expectOne({ method: 'GET', url: applicationUrl }).flush(
      { error: { code: 'FORBIDDEN', message: 'Alvo indisponível.', requestId: id(94) } },
      { status: 403, statusText: 'Forbidden' },
    );
    await stable(f);
    http.expectOne(url('lessons/' + retiredLesson.id)).flush(env(retiredLesson));
    await reading;
    await stable(f);

    expect(root.querySelector('dialog[open]')).toBeNull();
    expect(model.lessonFilter.value).toBe(retiredLesson.id);
    expect(model.evaluation(planned.id)).toBeUndefined();
    expect(model.detachedEdit()?.pending.key).toBe(key!);
    expect(model.detachedEdit()?.state).toBe('unknown');
    expect(root.textContent).not.toContain('Consultar recibo');
    button(root, 'Verificar acesso').click();
    http.expectOne({ method: 'GET', url: applicationUrl }).flush(env(planned));
    await stable(f);
    expect(root.querySelector('dialog[open]')).toBeNull();
    http.expectNone(req => req.url === url('operation-receipts'));

    button(root, 'Retomar operação pendente').click();
    await stable(f);
    const dialog = root.querySelector<HTMLDialogElement>('dialog[open]')!;
    button(dialog, 'Consultar recibo').click();
    const retry = http.expectOne(req => req.url === url('operation-receipts'));
    expect(retry.request.headers.get('Idempotency-Key')).toBe(key);
    expect(retry.request.params.get('path')).toBe('/api/v1/evaluations/' + planned.id);
    http.expectNone((r) => r.method === 'PATCH');
    f.destroy();
  });

  it('F01-FR007 lança zero na pendência histórica da gestão e relê a situação confirmada', async () => {
    const applied = { ...planned, ...declaredApplication };
    const f = await openRoutine(applied, []);
    const c = f.componentInstance.model;
    const history = c.selectHistoricalAttempt(endedAttempt.id);
    http.expectOne((r) => r.url === requirementUrl(endedAttempt))
      .flush(page([{ evaluationId: e.id, status: 'required_pending' }]));
    await history;
    await stable(f);
    const root = f.nativeElement as HTMLElement;
    const launch = button(root.querySelector('.history-table') as HTMLElement, 'Lançar nota');
    launch.click();
    http.expectOne((r) => r.url === url('lessons')).flush(page([retiredLesson]));
    await stable(f);
    expect(c.gradeForm.controls.studentId.disabled).toBeTrue();
    expect(c.gradeForm.controls.studentId.value).toBe(student.id);
    c.gradeForm.controls.linkedScore.setValue('0');
    const writing = c.submit(form);
    const command = http.expectOne({ method: 'POST', url: url('grades') });
    expect(JSON.parse(await (command.request.body as Blob).text())).toEqual({
      studentId: student.id, evaluationId: e.id, attemptId: endedAttempt.id, score: 0,
    });
    const saved = { ...g, exactScore: '0', attemptId: endedAttempt.id };
    command.flush(env(saved), { status: 201, statusText: 'Created' });
    await settleRoutineRefresh(f, applied, [saved], endedAttempt, 'required_recorded');
    await writing;
    expect(c.state()).toBe('success');
    expect(root.querySelector('.history-table tbody td')?.textContent?.trim()).toBe('0');
    expect(root.querySelector('.history-table tbody')?.textContent).toContain('Registrada');
    f.destroy();
  });

  it('F01-FR007 isola duas tentativas da mesma aula e ignora a leitura cancelada', async () => {
    const oneGrade = { ...g, exactScore: '0', attemptId: endedAttempt.id };
    const f = await openRoutine(planned, [oneGrade], [offering, secondOffering]);
    const c = f.componentInstance.model;
    const root = f.nativeElement as HTMLElement;
    await chooseOffering(f, endedAttempt);
    expect(c.visible('grades')).toEqual([oneGrade]);
    expect(c.visible('attendance-occurrences')).toEqual([o]);
    const read = c.selectHistoricalAttempt(endedAttempt.id);
    http.expectOne((r) => r.url === requirementUrl(endedAttempt) && !r.params.has('page[after]'))
      .flush({ data: [], page: { next: 'opaque-cursor' } });
    const secondPage = http.expectOne((r) => r.url === requirementUrl(endedAttempt) && r.params.get('page[after]') === 'opaque-cursor');
    secondPage.flush(page([{ evaluationId: e.id, status: 'required_recorded' }]));
    await read;
    await stable(f);
    expect(root.querySelector('.history-table tbody td')?.textContent?.trim()).toBe('0');

    const staleRead = c.selectHistoricalAttempt(endedAttempt.id);
    const stale = http.expectOne((r) => r.url === requirementUrl(endedAttempt));
    await chooseOffering(f, { ...secondAttempt, participationFrom: '2026-10-20', endedOn: '2026-10-22' });
    expect(c.visible('grades')).toEqual([]);
    expect(c.visible('attendance-occurrences')).toEqual([]);
    expect(stale.cancelled).toBeTrue();
    await staleRead;
    expect(c.historicalAttempt()).toBeNull();

    const next = c.selectHistoricalAttempt(secondAttempt.id);
    http.expectOne((r) => r.url === requirementUrl(secondAttempt))
      .flush(page([{ evaluationId: e.id, status: 'required_pending' }]));
    await next;
    await stable(f);
    expect(root.querySelector('.history-table tbody td')?.textContent?.trim()).toBe('—');
    expect(root.querySelector('.history-table tbody')?.textContent).toContain('Pendente');

    const blank = c.selectHistoricalAttempt(secondAttempt.id);
    http.expectOne((r) => r.url === requirementUrl(secondAttempt)).flush(page([]));
    await blank;
    await stable(f);
    expect(root.querySelector('.history-table tbody')?.textContent).toContain('Sem classificação');

    const fault = c.selectHistoricalAttempt(secondAttempt.id);
    http.expectOne((r) => r.url === requirementUrl(secondAttempt)).flush(
      { error: { code: 'UNAVAILABLE', message: 'Consulta indisponível', requestId: id(99) } },
      { status: 500, statusText: 'Internal Server Error' },
    );
    await fault;
    await stable(f);
    expect(root.querySelector('.history-table tbody')?.textContent).toContain('Sem classificação');
    expect(root.querySelector('#history-title')?.parentElement?.textContent).toContain('Consulta indisponível');
    f.destroy();
  });

  // REGRESSION — the parent context change removes the panel and its authorized draft.
  it('clears recovery in the actual records page when the role changes during its reads', async () => {
    const f = await openRoutine({ ...planned, ...declaredApplication }, [g]);
    const root = f.nativeElement as HTMLElement;
    const select = root.querySelector<HTMLSelectElement>('select[name="routineResultAttempt"]')!;
    select.value = endedAttempt.id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await stable(f);
    http.expectOne((req) => req.url === url('academic/journeys/' + endedAttempt.journeyId + '/results'))
      .flush(page([{
        journeyId: endedAttempt.journeyId,
        obligationId: endedAttempt.obligationId,
        attemptId: endedAttempt.id,
        sourceKind: 'local',
        ceiling: '5.00',
        regularFinal: '2.00',
        currentFinal: '2.00',
        gradePercent: '40.00',
        attendancePercent: null,
        attendanceStatus: 'not_assessable',
        realizedCount: 0,
        status: 'pending',
      }]));
    await stable(f);

    const action = [...root.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Recuperação',
    )!;
    action.click();
    await stable(f);
    const history = http.expectOne(
      (req) => req.url === url('academic/attempts/' + endedAttempt.id + '/recoveries'),
    );
    const policy = http.expectOne(url('academic/policies/' + offering.policyId));
    expect(root.querySelector('dialog#routine-recovery[open]')).not.toBeNull();

    session('student');
    await stable(f);
    expect(history.cancelled).toBeTrue();
    expect(policy.cancelled).toBeTrue();
    expect(root.querySelector('dialog#routine-recovery[open]')).toBeNull();
    expect(root.textContent).not.toContain('Consultar recibo');
    expect(root.querySelector('select[name="routineResultAttempt"]')).toBeNull();
    http.expectNone((req) => req.method !== 'GET');
  });
  it('R1.3 AC-003: clears the routine and nested discard when a confirmed batch loses access before reread', async () => {
    session('teacher');
    const active: AcademicAttempt = { ...endedAttempt, studentId: other.id, state: 'active' };
    const applied = { ...planned, ...declaredApplication };
    const f = await openRoutine(applied, [], [offering], [], [active]);
    const root = f.nativeElement as HTMLElement;
    const model = f.componentInstance.model;
    const batch = root.querySelector<HTMLSelectElement>('select[name="batchEvaluation"]')!;
    batch.value = applied.id;
    batch.dispatchEvent(new Event('change'));
    await stable(f);
    const score = root.querySelector<HTMLInputElement>('#routine-grade-batch-title + form input')!;
    score.value = '3';
    score.dispatchEvent(new Event('input'));
    button(root, 'Salvar lote').click();
    const command = http.expectOne(url('evaluations/' + applied.id + '/grade-batches'));
    const key = command.request.headers.get('Idempotency-Key');
    command.error(new ProgressEvent('network'));
    await stable(f);
    button(root, 'Consultar recibo').click();
    const receipt = http.expectOne((req) => req.url === url('operation-receipts'));
    expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);

    const editor = model.begin('evaluations', 'edit', applied);
    http.expectOne((req) => req.url === url('lessons')).flush(page([retiredLesson]));
    await stable(f);
    http.expectOne(applicationUrl).flush(env(applied));
    await editor;
    await stable(f);
    model.evaluationForm.controls.type.setValue('Dado local protegido');
    await stable(f);
    root.querySelector<HTMLButtonElement>('#academic-record-modal .close-button')!.click();
    await stable(f);
    expect(root.querySelector('#academic-record-modal dialog[open]')).not.toBeNull();

    receipt.flush({ data: {
      receiptId: id(96), state: 'committed', operationId: 'writeAtomicGradeBatch',
      committedAt: '2026-11-28T12:00:00Z', expiresAt: '2026-11-29T12:00:00Z',
      resourceIds: [applied.id, active.id],
      result: { evaluationId: applied.id, grades: [
        { ...g, attemptId: active.id, studentId: active.studentId, score: 3, exactScore: '3' },
      ] },
    }, meta: { version: 1 } });
    await stable(f);
    http.expectOne((req) => req.url === url('academic/occurrences')).flush(page([]));
    http.expectOne(distributionUrl).flush(
      { error: { code: 'FORBIDDEN', message: 'Acesso à aula retirado', requestId: id(99) } },
      { status: 403, statusText: 'Forbidden' },
    );
    await stable(f);
    expect(auth.context()?.role).toBe('teacher');
    expect(model.lessonFilter.value).toBe('');
    expect(model.evaluations()).toEqual([]);
    expect(model.grades()).toEqual([]);
    expect(model.record).toBeNull();
    expect(model.evaluationForm.controls.type.value).toBe('');
    expect(root.querySelector('dialog[open]')).toBeNull();
    expect(root.textContent).not.toContain('Dado local protegido');
    http.expectNone((req) => req.method !== 'GET');
  });

  const closurePath = url('academic/offerings/' + offering.id);
  const closureDetail = (data: Offering) => ({ data, meta: { version: data.version } });

  async function selectClosure(
    f: ComponentFixture<AcademicRecordsComponent>, data: Offering, pending: { code: string; resourceId: string; message: string }[],
  ) {
    const model = f.componentInstance.model;
    const task = model.beginClosure('pending');
    http.expectOne(closurePath).flush(closureDetail(data));
    await stable(f);
    http.expectOne(closurePath + '/pending-summary').flush({
      data: { offeringId: data.id, pendingCount: pending.length, canClose: !pending.length && model.manager() },
      meta: { version: data.version },
    });
    const items = http.expectOne(r => r.url === closurePath + '/pending');
    if (pending.length > 1) {
      items.flush({ data: [pending[0]], page: { next: 'opaque-remaining' } });
      const more = http.expectOne(r => r.url === closurePath + '/pending');
      expect(more.request.params.get('page[after]')).toBe('opaque-remaining');
      more.flush(page(pending.slice(1)));
    } else items.flush(page(pending));
    await task;
    await stable(f);
  }

  async function refreshedClosure(
    f: ComponentFixture<AcademicRecordsComponent>, data: Offering, current: Evaluation, grades: Grade[],
    attendance: AttendanceOccurrence[] = [o], history: unknown[] = [],
  ) {
    for (let wave = 0; wave < 6; wave++) {
      await stable(f);
      for (const read of http.match(req => req.method === 'GET')) {
        const target = read.request.url;
        if (target === distributionUrl) read.flush(distribution(current, [data]));
        else if (target === closurePath) read.flush(closureDetail(data));
        else if (target === attemptUrl) read.flush(page([endedAttempt]));
        else if (target === url('academic/occurrences')) read.flush(page([]));
        else if (target === url('lessons')) read.flush(page([retiredLesson]));
        else if (target === url('evaluations')) read.flush(page([current]));
        else if (target === url('grades')) read.flush(page(grades));
        else if (target === url('attendance-occurrences')) read.flush(page(attendance));
        else if (target === closurePath + '/corrections') read.flush(page(history));
        else if (target.startsWith(url('grades/'))) {
          const grade = grades.find(({ id }) => target === url('grades/' + id));
          if (grade) read.flush(env(grade));
          else fail('Nota inesperada: ' + target);
        } else if (target.startsWith(url('attendance-occurrences/'))) {
          const occurrence = attendance.find(({ id }) => target === url('attendance-occurrences/' + id));
          if (occurrence) read.flush(env(occurrence));
          else fail('Presença inesperada: ' + target);
        } else fail('GET inesperado: ' + target);
      }
    }
    await stable(f);
  }

  it('PRD AC-R12-014: mostra pendências paginadas e fecha somente a realização confirmada pela API', async () => {
    const f = await openRoutine(planned, []);
    const root = f.nativeElement as HTMLElement;
    const model = f.componentInstance.model;
    expect(root.textContent).toContain('Conferir e concluir realização');
    await selectClosure(f, offering, [
      { code: 'GRADE_MISSING', resourceId: e.id, message: 'Avaliação aplicada sem nota' },
      { code: 'ATTENDANCE_MISSING', resourceId: o.id, message: 'Marcação abrangida pendente' },
    ]);
    expect(root.textContent).toContain('Avaliação aplicada sem nota');
    expect(root.textContent).toContain('Marcação abrangida pendente');
    expect(button(root, 'Fechar realização').disabled).toBeTrue();
    await model.submitClosure();
    http.expectNone(closurePath + '/close');
    model.closeClosure();
    await stable(f);
    await selectClosure(f, { ...offering, version: 9 }, []);
    button(root, 'Fechar realização').click();
    const write = http.expectOne(closurePath + '/close');
    expect(write.request.headers.get('If-Match')).toBe('"9"');
    expect(write.request.headers.get('Idempotency-Key')).toBeTruthy();
    expect(write.request.body).toEqual({});
    const closed: Offering = { ...offering, version: 10, state: 'concluded', closedAt: '2026-12-01T12:00:00Z' };
    write.flush(closureDetail(closed), { headers: { ETag: '"10"' } });
    await refreshedClosure(f, closed, planned, []);
    expect(root.querySelector('dialog[open]')?.textContent).toContain('Operação confirmada');
    expect(model.closureState()).toBe('success');
    expect(model.closureDraftChanged()).toBeFalse();
    root.querySelector<HTMLButtonElement>('dialog[open] .close-button')!.click();
    await stable(f);
    expect(root.querySelector('dialog[open]')).toBeNull();
    http.expectNone(url('academic/offerings/' + secondOffering.id + '/close'));
  });

  it('REGRESSION: fechamento parcial exige o recibo original com a realização completa', async () => {
    const f = await openRoutine(planned, []);
    const model = f.componentInstance.model;
    await selectClosure(f, offering, []);
    const submission = model.submitClosure();
    const write = http.expectOne(closurePath + '/close');
    const key = write.request.headers.get('Idempotency-Key');
    const closed: Offering = {
      ...offering, state: 'concluded', version: 5, closedAt: '2026-12-01T12:00:00Z',
    };
    const incomplete = { id: closed.id, state: closed.state, version: closed.version };
    write.flush({ data: incomplete, meta: { version: 5 } }, { headers: { ETag: '"5"' } });
    await submission;
    expect(model.closureState()).toBe('unknown');

    const recover = (result: unknown) => {
      const recovery = model.recoverClosure();
      const receipt = http.expectOne(req => req.url === url('operation-receipts'));
      expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
      receipt.flush({ data: {
        receiptId: id(96), state: 'committed', operationId: 'closeAcademicOffering',
        committedAt: '2026-11-28T12:00:00Z', expiresAt: '2026-11-29T12:00:00Z',
        resourceIds: [offering.id], result,
      }, meta: { version: 1 } });
      return recovery;
    };
    await recover(incomplete);
    expect(model.closureState()).toBe('unknown');
    await recover(closed);
    await refreshedClosure(f, closed, planned, []);
    expect(model.closureState()).toBe('success');
    http.expectNone(closurePath + '/close');
  });

  it('PRD AC-R12-014/015: professor consulta pendência sem abrir escrita ou histórico', async () => {
    session('teacher');
    const f = await openRoutine(planned, []);
    const root = f.nativeElement as HTMLElement;
    expect(root.textContent).toContain('Consultar pendências');
    await selectClosure(f, offering, []);
    expect(button(root, 'Fechar realização')).toBeUndefined();
    await f.componentInstance.model.submitClosure();
    await f.componentInstance.model.beginClosure('history');
    http.expectNone(r => r.method !== 'GET' || r.url === closurePath + '/corrections');
  });

  it('PRD AC-R12-015 e D-073: ajuste pontual usa form, versão nova após conflito e recibo original após Escape', async () => {
    const current = { ...planned, ...declaredApplication };
    const linked = { ...g, attemptId: endedAttempt.id, exactScore: '0' };
    const closed: Offering = { ...offering, state: 'concluded' };
    const f = await openRoutine(current, [linked], [closed]);
    const root = f.nativeElement as HTMLElement;
    const model = f.componentInstance.model;
    const begin = model.beginConcludedCorrection(linked);
    http.expectOne(closurePath).flush(closureDetail(closed));
    await stable(f);
    http.expectOne(url('grades/' + linked.id)).flush(env(linked));
    await begin;
    await stable(f);
    const dialog = root.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(dialog.open).toBeTrue();
    expect(dialog.textContent).toContain('Nota atual 0');
    expect(dialog.querySelector('[name="concludedScore"]')).toBe(document.activeElement);
    model.closureForm.setValue({ score: '4,0', reason: 'Ajuste administrativo', presence: '', side: '' });
    await stable(f);
    expect(model.closureDraftChanged()).toBeTrue();
    button(dialog, 'Registrar ajuste').click();
    const post = http.expectOne(closurePath + '/corrections');
    const key = post.request.headers.get('Idempotency-Key');
    expect(post.request.headers.get('If-Match')).toBe('"4"');
    expect(post.request.body).toEqual({
      reason: 'Ajuste administrativo', target: { kind: 'grade', gradeId: linked.id, version: 1, score: '4.0' },
    });
    post.flush({ error: { code: 'VERSION_CONFLICT', message: 'Versão mudou.', requestId: id(98) } },
      { status: 409, statusText: 'Conflict' });
    await stable(f);
    button(dialog, 'Consultar dados vigentes').click();
    const revised = { ...closed, version: 5 };
    http.expectOne(closurePath).flush(closureDetail(revised));
    await stable(f);
    http.expectOne(url('grades/' + linked.id)).flush(env({ ...linked, version: 2 }));
    await stable(f);
    expect(model.closureForm.controls.reason.value).toBe('Ajuste administrativo');
    expect(model.closureForm.controls.score.value).toBe('4,0');
    http.expectNone(closurePath + '/corrections');

    button(dialog, 'Registrar ajuste').click();
    const retry = http.expectOne(closurePath + '/corrections');
    const retryKey = retry.request.headers.get('Idempotency-Key');
    expect(retryKey).not.toBe(key);
    expect(retry.request.headers.get('If-Match')).toBe('"5"');
    expect(retry.request.body.target.version).toBe(2);
    const confirmed = {
      id: id(97), offeringId: offering.id, targetKind: 'grade', targetId: linked.id,
      version: 1, previousVersion: 2, newVersion: 3, before: '0', after: '4',
      reason: 'Ajuste administrativo', actorId: id(99), recordedAt: '2026-11-28T12:00:00Z',
    };
    retry.flush({ data: { ...confirmed, before: undefined, after: 4 }, meta: { version: 6 } },
      { status: 201, statusText: 'Created', headers: { ETag: '"6"' } });
    await stable(f);
    expect(model.closureState()).toBe('unknown');
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await stable(f);
    expect(root.querySelector('dialog[open]')).toBeNull();
    button(root, 'Retomar operação').click();
    await stable(f);
    const receiptOf = (ids: string[]) => {
      button(root, 'Consultar recibo').click();
      const receipt = http.expectOne(req => req.url === url('operation-receipts'));
      expect(receipt.request.headers.get('Idempotency-Key')).toBe(retryKey);
      expect(receipt.request.params.get('path')).toBe('/api/v1/academic/offerings/' + offering.id + '/corrections');
      receipt.flush({ data: {
        receiptId: id(96), state: 'committed', operationId: 'correctConcludedAcademicRecord',
        committedAt: '2026-11-28T12:00:00Z', expiresAt: '2026-11-29T12:00:00Z',
        resourceIds: ids, result: confirmed,
      }, meta: { version: 1 } });
    };
    receiptOf([offering.id]);
    await stable(f);
    expect(model.closureState()).toBe('unknown');
    receiptOf([offering.id, confirmed.id]);
    await refreshedClosure(f, { ...revised, version: 6 }, current, [{ ...linked, score: 4, version: 3 }]);
    expect(root.querySelector('dialog[open]')?.textContent).toContain('Operação confirmada pelo recibo');
    expect(model.closureDraftChanged()).toBeFalse();
    http.expectNone(closurePath + '/corrections');
  });

  for (const temporaryFailure of [false, true]) {
    it('R1.3 AC-003: preserves the current closed grade and draft after the original receipt' +
        (temporaryFailure ? ' and a failed reread' : ''), async () => {
      const current = { ...planned, ...declaredApplication, maxScore: 100, exactMaxScore: '100' };
      const linked = { ...g, attemptId: endedAttempt.id, score: 40, exactScore: '40' };
      const closed: Offering = { ...offering, state: 'concluded' };
      const f = await openRoutine(current, [linked], [closed]);
      const root = f.nativeElement as HTMLElement;
      const model = f.componentInstance.model;
      const opening = model.beginConcludedCorrection(linked);
      http.expectOne(closurePath).flush(closureDetail(closed));
      await stable(f);
      http.expectOne(url('grades/' + linked.id)).flush(env(linked));
      await opening;
      await stable(f);
      model.closureForm.patchValue({ score: '50', reason: 'Ajuste original' });
      const sending = model.submitClosure();
      const write = http.expectOne({ method: 'POST', url: closurePath + '/corrections' });
      const key = write.request.headers.get('Idempotency-Key');
      expect(write.request.body.target.score).toBe('50');
      write.error(new ProgressEvent('network'));
      await sending;
      await stable(f);
      await stable(f);
      expect(document.activeElement).toBe(button(root, 'Consultar recibo'));
      model.closureForm.patchValue({ score: '40' });

      button(root, 'Consultar recibo').click();
      const receipt = http.expectOne((request) => request.url === url('operation-receipts'));
      expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
      const result = {
        id: id(96), offeringId: closed.id, targetKind: 'grade', targetId: linked.id,
        version: 1, previousVersion: 1, newVersion: 2, before: '40', after: '50',
        reason: 'Ajuste original', actorId: id(99), recordedAt: '2026-11-28T12:00:00Z',
      };
      receipt.flush({ data: {
        receiptId: id(98), state: 'committed', operationId: 'correctConcludedAcademicRecord',
        committedAt: '2026-11-28T12:00:00Z', expiresAt: '2026-11-29T12:00:00Z',
        resourceIds: [closed.id, result.id], result,
      }, meta: { version: 1 } });
      await stable(f);

      if (temporaryFailure) {
        http.expectOne(closurePath).flush(
          { error: { code: 'TEMPORARY', message: 'Tente novamente', requestId: id(99) } },
          { status: 503, statusText: 'Unavailable' },
        );
        await stable(f);
        expect(model.closureState()).toBe('unknown');
        expect(model.closureTarget()).toEqual(linked);
        expect(model.closureForm.controls.score.value).toBe('40');
        expect(model.closureDraftChanged()).toBeTrue();
        expect(model.closureMessage()).toContain('Nota registrada nessa operação: 50.');
        await stable(f);
        expect(document.activeElement).toBe(button(root, 'Atualizar dados vigentes'));
        const editor = root.querySelector<HTMLDialogElement>('#academic-offering-editor')!;
        for (const close of [
          () => editor.querySelector<HTMLButtonElement>('.close-button')!.click(),
          () => editor.dispatchEvent(new Event('cancel', { cancelable: true })),
        ]) {
          close();
          await stable(f);
          expect(editor.querySelector('dialog[open]')?.textContent).toContain('Descartar alterações não salvas?');
          button(editor, 'Continuar editando').click();
          await stable(f);
          expect(editor.open).toBeTrue();
          expect(model.closureForm.controls.score.value).toBe('40');
        }
        button(root, 'Atualizar dados vigentes').click();
      }
      const latest = { ...linked, score: 60, exactScore: '60', version: 3 };
      await refreshedClosure(f, { ...closed, version: closed.version + 2 }, current, [latest]);
      expect(model.closureTarget()).toEqual(latest);
      expect(model.closureState()).toBe('ready');
      expect(model.closureForm.controls.score.value).toBe('40');
      expect(model.closureDraftChanged()).toBeTrue();
      expect(model.routineOffering()?.state).toBe('concluded');
      expect(root.textContent).toContain('Nota atual 60');
      expect(root.textContent).toContain('Nota registrada nessa operação: 50.');
      http.expectNone((request) => request.method !== 'GET');
    });
  }

  it('REGRESSION: presença corrige somente ocorrência realizada no intervalo e usa o histórico da realização', async () => {
    const closed: Offering = { ...offering, state: 'concluded' };
    const occurrence: AcademicOccurrence = {
      id: id(90), version: 1, coverageVersion: 1, state: 'realized',
      lessonId: l.id, occurredOn: o.occurredOn, meetingId: l.meetings[0].id,
      weekday: o.weekday, startMinute: 480, endMinute: 530,
    };
    const cancelled: AcademicOccurrence = { ...occurrence, id: id(91), state: 'cancelled' };
    const later: AcademicOccurrence = { ...occurrence, id: id(92), occurredOn: '2026-10-26' };
    const earlier: AcademicOccurrence = { ...occurrence, id: id(93), occurredOn: '2026-07-27' };
    const f = await openRoutine(planned, [], [closed], [occurrence, cancelled, later, earlier]);
    const model = f.componentInstance.model;
    const mark: AttendanceOccurrence = { ...o, realizedOccurrenceId: occurrence.id, version: 3 };
    const outside = (item: AcademicOccurrence) =>
      ({ ...mark, realizedOccurrenceId: item.id, occurredOn: item.occurredOn });
    expect(model.canCorrectConcluded(outside(cancelled))).toBeFalse();
    expect(model.canCorrectConcluded(outside(earlier))).toBeFalse();
    expect(model.canCorrectConcluded(outside(later))).toBeFalse();
    expect(model.canCorrectConcluded(mark)).toBeTrue();

    const first = model.beginConcludedCorrection(mark);
    http.expectOne(closurePath).flush(closureDetail(closed));
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + mark.id)).flush(env(outside(cancelled)));
    http.expectOne(r => r.url === closurePath + '/corrections').flush(page([]));
    await first;
    await stable(f);
    expect(model.closureState()).toBe('conflict');
    expect(model.closureTarget()).toBeNull();
    await model.submitClosure();
    http.expectNone(closurePath + '/corrections');

    const retry = model.recoverClosure();
    http.expectOne(closurePath).flush(closureDetail(closed));
    await stable(f);
    http.expectOne(url('attendance-occurrences/' + mark.id)).flush(env(mark));
    const prior = {
      id: id(97), offeringId: closed.id, targetKind: 'attendance', targetId: mark.id,
      version: 1, previousVersion: 1, newVersion: 2, before: true, after: false,
      reason: '🌿'.repeat(251), actorId: id(99), recordedAt: '2026-11-28T12:00:00Z',
    };
    http.expectOne(r => r.url === closurePath + '/corrections').flush({
      data: [{ ...prior, id: id(98), after: true, newVersion: 1 }], page: { next: 'more-adjustments' },
    });
    const last = http.expectOne(r => r.url === closurePath + '/corrections');
    expect(last.request.params.get('page[after]')).toBe('more-adjustments');
    last.flush(page([prior]));
    await retry;
    await stable(f);
    expect(model.closureTarget()).toEqual({ ...mark, present: false });
    expect(f.nativeElement.textContent).toContain('Marcação atual Ausente');

    model.closureForm.patchValue({ presence: 'present', reason: 'Conferência individual' });
    const submission = model.submitClosure();
    const write = http.expectOne(closurePath + '/corrections');
    expect(write.request.headers.get('If-Match')).toBe('"4"');
    expect(write.request.body.target).toEqual({
      kind: 'attendance', attendanceId: mark.id, version: 3, present: true,
    });
    write.flush({
      data: { ...prior, id: id(100), previousVersion: 3, newVersion: 4, before: false, after: true,
        reason: 'Conferência individual' },
      meta: { version: 5 },
    }, { status: 201, statusText: 'Created', headers: { ETag: '"5"' } });
    await submission;
    const changed = { ...mark, version: 4, present: true };
    const confirmed = {
      ...prior, id: id(100), previousVersion: 3, newVersion: 4, before: false, after: true,
      reason: 'Conferência individual',
    };
    await refreshedClosure(f, { ...closed, version: 5 }, planned, [], [changed], [prior, confirmed]);
    expect(model.closureTarget()).toEqual(changed);
    expect(model.closureState()).toBe('success');
  });

  for (const action of ['correction', 'reversal'] as const) {
    for (const invalidation of ['membership', 'role', 'school'] as const) {
      it('R1.3 AC-003 clears ' + action + ' and nested discard when authority changes by ' + invalidation, async () => {
        const original = {
          accessToken: 'synthetic-token',
          expiresIn: 900,
          context: { organizationId: id(99), role: 'master' as const },
          refreshSlot: 'synthetic-slot',
        };
        auth.setSession(original);
        const linked = { ...g, attemptId: endedAttempt.id, score: 4, exactScore: '4', version: 3 };
        const closed: Offering = { ...offering, state: 'concluded' };
        const f = await openRoutine({ ...planned, ...declaredApplication }, [linked], [closed]);
        const root = f.nativeElement as HTMLElement;
        const model = f.componentInstance.model;
        if (action === 'correction') {
          void model.beginConcludedCorrection(linked);
        } else {
          const history = model.beginClosure('history');
          http.expectOne(closurePath).flush(closureDetail(closed));
          await stable(f);
          http.expectOne(req => req.url === closurePath + '/corrections').flush(page([{
            id: id(97), offeringId: closed.id, targetKind: 'grade', targetId: linked.id,
            version: 1, previousVersion: 2, newVersion: 3, before: '0.00', after: '4.00',
            reason: 'Histórico autorizado', actorId: id(99), recordedAt: '2026-11-28T12:00:00Z',
          }]));
          await history;
          await stable(f);
          button(root, 'Reverter ajuste').click();
        }
        http.expectOne(closurePath).flush(closureDetail(closed));
        await stable(f);
        http.expectOne(url('grades/' + linked.id)).flush(env(linked));
        await stable(f);
        model.closureForm.patchValue({ score: '5', side: 'before', reason: 'Motivo local' });
        await stable(f);
        const editor = root.querySelector<HTMLDialogElement>('dialog[open]')!;
        expect(editor.open).toBeTrue();
        expect(model.closureDraftChanged()).toBeTrue();
        editor.querySelector<HTMLButtonElement>('.close-button')!.click();
        await stable(f);
        expect(editor.querySelector('dialog[open]')).not.toBeNull();

        if (invalidation === 'membership') {
          auth.markOriginIneligible(auth.sessionSelection());
        } else if (invalidation === 'role') {
          auth.setSession({ ...original, context: { ...original.context, role: 'teacher' } });
        } else {
          auth.setSession({ ...original, context: { ...original.context, organizationId: id(98) } });
        }
        await stable(f);

        expect(root.querySelector('dialog[open]')).toBeNull();
        expect(model.closure()).toBeNull();
        expect(model.closureTarget()).toBeNull();
        expect(model.closureHistory()).toEqual([]);
        expect(model.closureForm.controls.reason.value).toBe('');
        expect(model.lessonFilter.value).toBe('');
        await model.submitClosure();
        http.expectNone(req => req.method === 'POST' && req.url.startsWith(closurePath));
        f.destroy();
      });
    }
  }

  it('REGRESSION AC-R12-015-04: reverte evento com valor escolhido, motivo e versão vigente do alvo', async () => {
    const current = { ...planned, ...declaredApplication };
    const linked = { ...g, attemptId: endedAttempt.id, score: 4, exactScore: '4', version: 3 };
    const closed: Offering = { ...offering, state: 'concluded' };
    const f = await openRoutine(current, [linked], [closed]);
    const root = f.nativeElement as HTMLElement;
    const model = f.componentInstance.model;
    const history = model.beginClosure('history');
    http.expectOne(closurePath).flush(closureDetail(closed));
    await stable(f);
    const event = {
      id: id(97), offeringId: offering.id, targetKind: 'grade',
      targetId: linked.id, version: 1, previousVersion: 2, newVersion: 3, before: '0.00', after: '4.00',
      reason: 'Busca do registro', actorId: id(99), recordedAt: '2026-11-28T12:00:00Z',
    };
    http.expectOne(req => req.url === closurePath + '/corrections').flush(page([event]));
    await history;
    await stable(f);
    expect(root.querySelector('dialog[open]')?.textContent).toContain('Busca do registro');
    button(root, 'Reverter ajuste').click();
    http.expectOne(closurePath).flush(closureDetail(closed));
    await stable(f);
    http.expectOne(url('grades/' + linked.id)).flush(env(linked));
    await stable(f);
    model.closureForm.patchValue({ side: 'after', reason: 'Conferência de versão' });
    await stable(f);
    button(root, 'Registrar reversão').click();
    const write = http.expectOne(closurePath + '/reversals');
    expect(write.request.headers.get('If-Match')).toBe('"4"');
    expect(write.request.body).toEqual({
      historicalCorrectionId: event.id, targetVersion: 3, valueSide: 'after', reason: 'Conferência de versão',
    });
    write.flush({
      data: { ...event, id: id(98), before: '4', after: '4', reversesId: event.id,
        previousVersion: 3, reason: 'Conferência de versão' },
      meta: { version: 5 },
    }, { status: 201, statusText: 'Created', headers: { ETag: '"5"' } });
    await refreshedClosure(f, { ...closed, version: 5 }, current, [linked]);
    expect(model.closureState()).toBe('success');
    expect(root.querySelector('dialog[open]')?.textContent).toContain('Operação confirmada');
  });

});
