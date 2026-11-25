import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { AcademicRecordsComponent } from './academic-records.component';
import { AcademicRecord, Evaluation, Grade, AttendanceOccurrence } from './academic-records.models';
import { Lesson } from '../lessons';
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
  const url = (path: string) => origin + '/api/v1/' + path;
  const env = (data: AcademicRecord | Lesson) => ({ data, meta: { version: data.version } });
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
});
