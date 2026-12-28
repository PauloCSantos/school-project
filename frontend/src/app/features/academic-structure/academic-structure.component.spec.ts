import { TestBed, ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';
import { map, of, Subject as Stream, throwError } from 'rxjs';
import {
  HttpErrorResponse,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
  withXhr
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { AcademicStructureComponent } from './academic-structure.component';
import {
  AcademicApi,
  Subject,
  Curriculum,
  Envelope,
  RecordData,
  Kind,
} from './academic-api.service';
import { Router } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { Offering, Policy, ReadyCurriculum, Shift, Structure } from './academic.models';
const subject: Subject = {
  id: 's',
  name: 'Matemática',
  description: 'Descrição',
  state: 'active',
  version: 1,
};
const historical: Subject = { ...subject, id: 'h', name: 'Histórica', state: 'inactive' };
const curriculum: Curriculum = {
  id: 'c',
  name: 'Currículo',
  yearsToComplete: 2,
  subjectIds: ['h'],
  state: 'active',
  version: 1,
};
const envelope = (data: RecordData): Envelope<RecordData> => ({
  data,
  meta: { version: data.version },
});
const failure = (status: number) => throwError(() => new HttpErrorResponse({ status }));
describe('FEAT-004 academic interface', () => {
  let fixture: ComponentFixture<AcademicStructureComponent>,
    component: AcademicStructureComponent,
    api: jasmine.SpyObj<AcademicApi>,
    changes: Stream<void>,
    context: ReturnType<
      typeof signal<{
        organizationId: string;
        role: string;
      }>
    >;
  beforeEach(async () => {
    changes = new Stream<void>();
    context = signal({ organizationId: 'A', role: 'master' });
    api = jasmine.createSpyObj<AcademicApi>('api', [
      'all',
      'get',
      'create',
      'patch',
      'deactivate',
      'relation',
      'prepareCurriculumWrite',
      'structure',
    ]);
    api.all.and.callFake(<T extends RecordData>(kind: Kind) =>
      of((kind === 'subjects' ? [subject, historical] : [curriculum]) as T[]),
    );
    api.structure.and.returnValue(failure(404));
    api.get.and.callFake((kind) => of(envelope(kind === 'subjects' ? subject : curriculum)));
    api.create.and.returnValue(of(envelope(subject)));
    api.patch.and.returnValue(of(envelope({ ...subject, name: 'Novo', version: 2 })));
    api.deactivate.and.returnValue(of(undefined));
    api.relation.and.returnValue(of(undefined));
    api.prepareCurriculumWrite.and.callFake((id, version, action) => {
      if (action.method === 'PATCH') throw new Error('Unexpected curriculum patch in this suite');
      const response = action.subjectId
        ? api.relation(id, action.subjectId, action.method === 'PUT', version)
        : api.deactivate('curricula', id, version);
      return {
        command: { key: 'test-command', method: action.method, path: '/api/v1/curricula/' + id },
        response: response.pipe(map(() => new HttpResponse<Envelope<Curriculum>>({ status: 204 }))),
      };
    });
    await TestBed.configureTestingModule({
      imports: [AcademicStructureComponent],
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: 'http://api' },
        { provide: AcademicApi, useValue: api },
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
    fixture = TestBed.createComponent(AcademicStructureComponent);
    component = fixture.componentInstance;
  });
  it('AC-FR-006-01: teachers/students consult; workers do not query; managers maintain', async () => {
    for (const role of ['teacher', 'student']) {
      context.set({ organizationId: 'A', role });
      await component.load();
      expect(component.allowed()).toBeTrue();
      expect(component.manager()).toBeFalse();
      await component.begin('subjects', 'create');
      expect(component.open()).toBeFalse();
    }
    api.all.calls.reset();
    context.set({ organizationId: 'A', role: 'worker' });
    await component.load();
    expect(api.all).not.toHaveBeenCalled();
    expect(component.allowed()).toBeFalse();
  });
  it('AC-FR-006-01 / D046: modal preserves successful feedback and prevents duplicate creation', async () => {
    await component.begin('subjects', 'create');
    component.subjectForm.controls.name.setValue('Matemática');
    await component.submit();
    expect(component.state()).toBe('success');
    expect(component.open()).toBeTrue();
    await component.submit();
    expect(api.create).toHaveBeenCalledTimes(1);
    component.close();
    expect(component.subjectForm.controls.name.value).toBe('');
    await component.begin('subjects', 'create');
    expect(component.subjectForm.controls.name.value).toBe('');
  });
  it('AC-FR-006-01: PATCH contains only changed fields and uses current version', async () => {
    await component.begin('subjects', 'edit', subject);
    component.subjectForm.controls.description.setValue('Alterada');
    await component.submit();
    expect(api.patch).toHaveBeenCalledOnceWith('subjects', 's', { description: 'Alterada' }, 1);
  });
  it('AC-FR-006-01: confirmed domain rejection preserves draft and allows correction', async () => {
    api.create.and.returnValue(failure(422));
    await component.begin('subjects', 'create');
    component.subjectForm.controls.name.setValue('Rascunho');
    await component.submit();
    expect(component.state()).toBe('ready');
    expect(component.subjectForm.controls.name.value).toBe('Rascunho');
    expect(component.open()).toBeTrue();
    expect(component.pending()).toBeNull();
  });
  it('AC-FR-006-02/03 / D034: inactive historical relations stay identifiable and removable; new inactive relations forbidden', async () => {
    await component.load();
    await component.begin('curricula', 'relations', curriculum);
    expect(component.relations()).toEqual(['h']);
    expect(component.subject('h')?.state).toBe('inactive');
    expect(component.activeSubjects().map((x) => x.id)).toEqual(['s']);
    await component.relation('h', true);
    expect(api.relation).not.toHaveBeenCalled();
    api.get.and.returnValue(
      of(envelope({ ...curriculum, subjectIds: [], state: 'inactive', version: 2 })),
    );
    component.model.record = { ...curriculum, state: 'inactive' };
    await component.relation('s', true);
    expect(api.relation).not.toHaveBeenCalled();
    await component.relation('h', false);
    expect(api.relation).toHaveBeenCalledOnceWith('c', 'h', false, 1);
    expect(component.state()).toBe('success');
  });
  it('AC-FR-006-01 / D046: unknown POST never infers success from an identical preexisting record; explicit retry preserves key', async () => {
    api.create.and.returnValues(failure(0), of(envelope(subject)));
    await component.begin('subjects', 'create');
    component.subjectForm.controls.name.setValue(subject.name);
    component.subjectForm.controls.description.setValue(subject.description);
    await component.submit();
    const key = api.create.calls.first().args[2];
    expect(component.state()).toBe('unknown');
    component.close();
    expect(component.pending()).not.toBeNull();
    component.resume();
    await component.submit();
    expect(api.create).toHaveBeenCalledTimes(1);
    await component.check();
    expect(component.state()).toBe('verified');
    expect(api.create).toHaveBeenCalledTimes(1);
    component.review();
    await fixture.whenStable();
    expect(api.create).toHaveBeenCalledTimes(2);
    expect(api.create.calls.mostRecent().args[2]).toBe(key);
    expect(component.state()).toBe('success');
  });
  it('AC-FR-006-01 / D046: failed recovery stays unknown and cannot resend', async () => {
    api.create.and.returnValue(failure(503));
    await component.begin('subjects', 'create');
    component.subjectForm.controls.name.setValue('Nova');
    await component.submit();
    api.all.and.returnValue(failure(503));
    await component.check();
    expect(component.state()).toBe('unknown');
    component.review();
    await component.submit();
    expect(api.create).toHaveBeenCalledTimes(1);
  });
  it('AC-FR-006-02/03 REGRESSION: confirmed relation followed by unavailable read remains unknown until consultation', async () => {
    await component.load();
    await component.begin('curricula', 'relations', curriculum);
    api.get.and.returnValue(failure(503));
    await component.relation('s', true);
    expect(component.state()).toBe('unknown');
    expect(component.pending()).not.toBeNull();
    await component.relation('s', true);
    expect(api.relation).toHaveBeenCalledTimes(1);
    api.get.and.returnValue(of(envelope({ ...curriculum, subjectIds: ['h', 's'], version: 2 })));
    await component.check();
    expect(component.state()).toBe('success');
    expect(api.relation).toHaveBeenCalledTimes(1);
  });
  it('AC-FR-006-01: stale version must query before explicit review; draft survives current base', async () => {
    api.patch.and.returnValue(failure(409));
    await component.begin('subjects', 'edit', subject);
    component.subjectForm.controls.name.setValue('Rascunho');
    await component.submit();
    expect(component.state()).toBe('conflict');
    api.get.and.returnValue(of(envelope({ ...subject, name: 'Outro gestor', version: 3 })));
    await component.check();
    expect(component.state()).toBe('verified');
    expect(api.patch).toHaveBeenCalledTimes(1);
    component.review();
    expect(component.record?.version).toBe(3);
    expect(component.subjectForm.controls.name.value).toBe('Rascunho');
    expect(component.state()).toBe('ready');
  });
  it('AC-FR-006-01 / D046: context expiration clears drafts and ignores delayed writes/reads', async () => {
    const delayed = new Stream<Envelope<RecordData>>();
    api.create.and.returnValue(delayed);
    await component.begin('subjects', 'create');
    component.subjectForm.controls.name.setValue('Sensível');
    const pending = component.submit();
    changes.next();
    delayed.next(envelope(subject));
    delayed.complete();
    await pending;
    expect(component.open()).toBeFalse();
    expect(component.pending()).toBeNull();
    expect(component.subjectForm.controls.name.value).toBe('');
    expect(component.subjects()).toEqual([]);
    expect(component.message()).toBe('');
  });
  it('AC-FR-006-01 / D046: explicit context control clears pending operation and draft', async () => {
    api.create.and.returnValue(failure(0));
    await component.begin('subjects', 'create');
    component.subjectForm.controls.name.setValue('Pendente');
    await component.submit();
    component.changeContext();
    expect(component.pending()).toBeNull();
    expect(component.open()).toBeFalse();
    expect(component.subjectForm.controls.name.value).toBe('');
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/login'], { replaceUrl: true });
  });
  it('AC-FR-006-01 / D046: shared dialog uses initial focus, explicit native cancellation and restores opener', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const opener = Array.from(fixture.nativeElement.querySelectorAll('button')).find(
      (b) => (b as HTMLButtonElement).textContent?.trim() === 'Criar disciplina',
    ) as HTMLButtonElement;
    opener.focus();
    opener.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('dialog') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(document.activeElement).toBe(dialog.querySelector('input[name="name"]'));
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

// Integrates the rendered component, forms, router, session, interceptors and API service.
// Only the external HTTP API is simulated; browser keyboard defaults are not synthesized.
describe('FEAT-004 PRD/REGRESSION canonical HTTP and listing actions integration', () => {
  const origin = 'http://academic-api.test';
  const active: Subject = { ...subject, id: '11111111-1111-4111-8111-111111111111' };
  const inactive: Subject = { ...historical, id: '22222222-2222-4222-8222-222222222222' };
  const course: Curriculum = {
    ...curriculum,
    id: '33333333-3333-4333-8333-333333333333',
    subjectIds: [inactive.id],
  };
  const linkedCourse = {
    ...course,
    academicStructureId: '55555555-5555-4555-8555-555555555555',
  } satisfies Curriculum;
  const receiptId = '66666666-6666-4666-8666-666666666666';
  const receiptPath = '/api/v1/operation-receipts';
  let http: HttpTestingController, auth: AuthService;
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AcademicStructureComponent],
      providers: [
        provideRouter(routes),
        provideHttpClient(withXhr(), withInterceptors([apiErrorInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: origin },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    auth.setSession({
      accessToken: 'synthetic-token',
      expiresIn: 900,
      context: { organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'master' },
    });
  });
  afterEach(() => http.verify());
  async function stable(f: ComponentFixture<AcademicStructureComponent>) {
    await f.whenStable();
    f.detectChanges();
  }
  function flushLists(subjects = [active, inactive], curricula = [course], summary?: Structure) {
    for (const [path, data] of [
      ['subjects', subjects],
      ['curricula', curricula],
    ] as const) {
      const req = http.expectOne((r) => r.url === origin + '/api/v1/' + path);
      expect(req.request.method).toBe('GET');
      expect(req.request.headers.get('Authorization')).toBe('Bearer synthetic-token');
      expect(req.request.params.get('page[size]')).toBe('100');
      req.flush({ data, page: { next: null } });
    }
    const attempt = () => {
      for (const request of http.match(r => r.method === 'GET' && r.url.endsWith('/academic-structure'))) {
        if (summary && request.request.url.endsWith('/' + summary.curriculumId + '/academic-structure')) {
          request.flush({ data: summary, meta: { version: summary.version } });
        } else request.flush(error(404, 'NOT_FOUND'), { status: 404, statusText: 'Not Found' });
      }
    };
    void Promise.resolve().then(attempt);
  }
  async function load(subjects = [active, inactive], curricula = [course], summary?: Structure) {
    const f = TestBed.createComponent(AcademicStructureComponent);
    f.detectChanges();
    flushLists(subjects, curricula, summary);
    await stable(f);
    return f;
  }
  function error(status: number, code: string) {
    return {
      error: {
        code,
        message: 'Recusa sintética',
        requestId: '44444444-4444-4444-8444-444444444444',
      },
    };
  }
  function button(root: HTMLElement, text: string) {
    return [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === text,
    )!;
  }
  async function begin(
    f: ComponentFixture<AcademicStructureComponent>,
    kind: Kind,
    mode: 'edit' | 'relations' | 'deactivate',
    data: RecordData,
  ) {
    const pending = f.componentInstance.begin(kind, mode, data);
    f.detectChanges();
    const req = http.expectOne(origin + '/api/v1/' + kind + '/' + data.id);
    expect(req.request.method).toBe('GET');
    req.flush(envelope(data));
    await pending;
    await stable(f);
  }

  function curriculumReceipt(operationId: string, result: Curriculum, subjectId?: string) {
    return {
      data: {
        receiptId,
        operationId,
        state: 'committed',
        committedAt: '2026-11-25T10:00:00Z',
        expiresAt: '2026-11-26T10:00:00Z',
        resourceIds: subjectId ? [result.id, subjectId] : [result.id],
        result,
      },
      meta: { version: 1 },
    };
  }

  it('AC-R12-002 REGRESSION: a lost linked PATCH keeps receipt lookup after discarding the editor', async () => {
    const f = await load([active, inactive], [linkedCourse]);
    const c = f.componentInstance;
    await begin(f, 'curricula', 'edit', linkedCourse);
    c.curriculumForm.controls.name.setValue('Nome editado');
    const submitting = c.submit();
    const path = '/api/v1/curricula/' + linkedCourse.id;
    const write = http.expectOne({ method: 'PATCH', url: origin + path });
    const key = write.request.headers.get('Idempotency-Key');
    expect(key).toBeTruthy();
    expect(write.request.headers.get('If-Match')).toBe('"1"');
    expect(write.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(write.request.body).toEqual({ name: 'Nome editado' });
    write.error(new ProgressEvent('error'));
    await submitting;
    await stable(f);

    const editor = f.nativeElement.querySelector('#academic-editor') as HTMLDialogElement;
    expect(button(editor, 'Consultar recibo')).toBeDefined();
    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    button(editor, 'Descartar edição').click();
    await stable(f);
    expect(c.open()).toBeFalse();
    expect(c.curriculumForm.controls.name.value).toBe('');
    expect(button(f.nativeElement, 'Consultar recibo')).toBeDefined();

    const published = { ...linkedCourse, name: 'Nome editado', version: 2 };
    for (const [status, code] of [
      [409, 'OPERATION_PENDING'],
      [404, 'RECEIPT_UNAVAILABLE'],
      [200, 'wrong operation'],
      [200, 'updateCurriculum'],
    ] as const) {
      const checking = c.check();
      const lookup = http.expectOne((request) => request.url === origin + receiptPath);
      expect(lookup.request.method).toBe('GET');
      expect(lookup.request.headers.get('Idempotency-Key')).toBe(key);
      expect(lookup.request.params.get('method')).toBe('PATCH');
      expect(lookup.request.params.get('path')).toBe(path);
      expect(lookup.request.body).toBeNull();
      if (status === 200) lookup.flush(curriculumReceipt(code, published));
      else lookup.flush(error(status, code), { status, statusText: 'Not confirmed' });
      await stable(f);
      http.expectNone((request) => request.method !== 'GET');
      if (status === 404) {
        http.expectOne({ method: 'GET', url: origin + path }).flush(envelope(linkedCourse));
      }
      if (code === 'updateCurriculum') {
        http.expectOne({ method: 'GET', url: origin + path }).flush(envelope(published));
        await stable(f);
        flushLists([active, inactive], [published]);
      }
      await checking;
      await stable(f);
      expect(c.state()).toBe(code === 'updateCurriculum' ? 'success' : 'unknown');
    }
    expect(c.pending()).toBeNull();
    expect(c.open()).toBeFalse();
    expect(c.curricula()).toEqual([published]);
  });

  it('AC-R12-002: linked PATCH waits for explicit conflict review and keeps confirmed refusals editable', async () => {
    const f = await load([active, inactive], [linkedCourse]);
    const c = f.componentInstance;
    await begin(f, 'curricula', 'edit', linkedCourse);
    c.curriculumForm.controls.name.setValue('Nome concorrente');
    const path = origin + '/api/v1/curricula/' + linkedCourse.id;
    const submitting = c.submit();
    const first = http.expectOne({ method: 'PATCH', url: path });
    first.flush(error(409, 'VERSION_CONFLICT'), { status: 409, statusText: 'Conflict' });
    await submitting;
    expect(c.state()).toBe('conflict');
    expect(c.model.pendingReceiptLookup()).toBeFalse();

    const current = { ...linkedCourse, name: 'Nome concorrente', yearsToComplete: 3, version: 4 };
    const checking = c.check();
    http.expectOne({ method: 'GET', url: path }).flush(envelope(current));
    await stable(f);
    flushLists([active, inactive], [current]);
    await checking;
    expect(c.state()).toBe('verified');
    http.expectNone((request) => request.method !== 'GET');
    c.review();
    expect(c.curriculumForm.controls.name.value).toBe('Nome concorrente');
    expect(c.curriculumForm.controls.yearsToComplete.value).toBe(3);
    expect(c.state()).toBe('ready');
    await stable(f);
    expect(
      button(f.nativeElement.querySelector('#academic-editor'), 'Salvar alterações').disabled,
    ).toBeFalse();
    http.expectNone((request) => request.method !== 'GET');

    c.curriculumForm.controls.name.setValue('Novo nome local');
    const retry = c.submit();
    const write = http.expectOne({ method: 'PATCH', url: path });
    expect(write.request.headers.get('If-Match')).toBe('"4"');
    expect(write.request.headers.get('Idempotency-Key'))
      .not.toBe(first.request.headers.get('Idempotency-Key'));
    expect(write.request.body).toEqual({ name: 'Novo nome local' });
    write.flush(error(409, 'OFFERING_CONCLUDED'), { status: 409, statusText: 'Conflict' });
    await retry;
    expect(c.state()).toBe('ready');
    expect(c.pending()).toBeNull();
    expect(c.open()).toBeTrue();
    expect(c.curriculumForm.controls.name.value).toBe('Novo nome local');
  });

  it('rebases a confirmed curriculum receipt against the current read and keeps the later draft', async () => {
    const f = await load([active, inactive], [linkedCourse]);
    const c = f.componentInstance;
    await begin(f, 'curricula', 'edit', linkedCourse);
    c.curriculumForm.controls.name.setValue('Nome enviado');
    const writing = c.submit();
    const path = origin + '/api/v1/curricula/' + linkedCourse.id;
    const write = http.expectOne({ method: 'PATCH', url: path });
    c.curriculumForm.controls.name.setValue(linkedCourse.name);
    write.error(new ProgressEvent('error'));
    await writing;

    const published = { ...linkedCourse, name: 'Nome enviado', version: 2 };
    const check = c.check();
    http.expectOne((request) => request.url === origin + receiptPath)
      .flush(curriculumReceipt('updateCurriculum', published));
    await stable(f);
    http.expectOne(path).flush(error(503, 'UNAVAILABLE'), { status: 503, statusText: 'Unavailable' });
    await check;
    expect(c.message()).toContain('Operação confirmada. Atualização');
    expect(c.model.hasDraftChanges()).toBeTrue();

    const current = { ...published, yearsToComplete: 4, version: 3 };
    const refresh = c.check();
    http.expectOne(path).flush(envelope(current));
    await stable(f);
    flushLists([active, inactive], [current]);
    await refresh;
    expect(c.record).toEqual(current);
    expect(c.curriculumForm.controls.name.value).toBe(linkedCourse.name);
    expect(c.curriculumForm.controls.yearsToComplete.value).toBe(4);
    expect(c.model.hasDraftChanges()).toBeTrue();
    http.expectNone((request) => request.method !== 'GET' || request.url === origin + receiptPath);
  });

  it('keeps the original curriculum recovery out of a different editor with a failed read', async () => {
    const f = await load([active, inactive], [linkedCourse]);
    const c = f.componentInstance;
    await begin(f, 'curricula', 'edit', linkedCourse);
    c.curriculumForm.controls.name.setValue('Currículo enviado');
    const writing = c.submit();
    http.expectOne({ method: 'PATCH', url: origin + '/api/v1/curricula/' + linkedCourse.id })
      .error(new ProgressEvent('error'));
    await writing;
    c.close();

    const opening = c.begin('subjects', 'edit', active);
    http.expectOne(origin + '/api/v1/subjects/' + active.id)
      .flush(error(503, 'UNAVAILABLE'), { status: 503, statusText: 'Unavailable' });
    await opening;
    await stable(f);
    expect(c.state()).toBe('conflict');
    expect(c.model.operationAvailableHere()).toBeFalse();
    expect(f.nativeElement.querySelector('#academic-editor').textContent).not.toContain('Consultar recibo');
    await c.check();
    http.expectNone((request) => request.url === origin + receiptPath);
    expect(c.pending()?.record?.id).toBe(linkedCourse.id);
  });

  it('REGRESSION: PATCH that discovers a concurrent curriculum mapping needs a matching receipt', async () => {
    const f = await load();
    const c = f.componentInstance;
    await begin(f, 'curricula', 'edit', course);
    const published = { ...linkedCourse, name: 'Mapeado durante a edição', version: 2 };
    c.curriculumForm.controls.name.setValue(published.name);
    const submitting = c.submit();
    const write = http.expectOne({ method: 'PATCH', url: origin + '/api/v1/curricula/' + course.id });
    write.flush(envelope(published), { headers: { ETag: '"2"' } });
    await submitting;
    expect(c.state()).toBe('unknown');
    expect(c.model.pendingReceiptLookup()).toBeTrue();

    const checking = c.check();
    const lookup = http.expectOne((request) => request.url === origin + receiptPath);
    expect(lookup.request.headers.get('Idempotency-Key'))
      .toBe(write.request.headers.get('Idempotency-Key'));
    lookup.flush(curriculumReceipt('updateCurriculum', published));
    await stable(f);
    http.expectOne({ method: 'GET', url: origin + '/api/v1/curricula/' + course.id })
      .flush(envelope(published));
    await stable(f);
    flushLists([active, inactive], [published]);
    await checking;
    expect(c.state()).toBe('success');
  });

  for (const operation of [
    { mode: 'relations', method: 'PUT', subjectId: active.id, operationId: 'addSubjectToCurriculum' },
    { mode: 'relations', method: 'DELETE', subjectId: inactive.id, operationId: 'removeSubjectFromCurriculum' },
    { mode: 'deactivate', method: 'DELETE', subjectId: undefined, operationId: 'deactivateCurriculum' },
  ] as const) {
    it('AC-R12-002: a linked 204 resolves through its receipt for ' + operation.operationId, async () => {
      const original = operation.mode === 'relations'
        ? { ...linkedCourse, subjectIds: [active.id] }
        : linkedCourse;
      const f = await load([active, inactive], [original]);
      const c = f.componentInstance;
      await begin(f, 'curricula', operation.mode, original);
      const writing = operation.subjectId
        ? c.relation(operation.subjectId, operation.method === 'PUT')
        : c.deactivate();
      const path = '/api/v1/curricula/' + linkedCourse.id;
      const target = operation.subjectId ? path + '/subjects/' + operation.subjectId : path;
      const write = http.expectOne({ method: operation.method, url: origin + target });
      expect(write.request.headers.get('If-Match')).toBe('"1"');
      expect(write.request.headers.get('Idempotency-Key')).toBeTruthy();
      expect(write.request.body).toEqual(operation.method === 'PUT' ? {} : null);
      write.flush(null, {
        status: 204,
        statusText: 'No Content',
        headers: { 'Operation-Receipt': receiptPath + '/' + receiptId },
      });
      await stable(f);
      http.expectNone({ method: 'GET', url: origin + path });
      const published: Curriculum = operation.mode === 'deactivate'
        ? { ...original, state: 'inactive', version: 2 }
        : original;
      http
        .expectOne({ method: 'GET', url: origin + receiptPath + '/' + receiptId })
        .flush(curriculumReceipt(operation.operationId, published, operation.subjectId));
      await stable(f);
      flushLists([active, inactive], [published]);
      await writing;
      expect(c.state()).toBe('success');
      expect(c.pending()).toBeNull();
      expect(c.curricula()).toEqual([published]);
      http.expectNone((request) => request.method !== 'GET');
    });
  }

  it('AC-R12-004: a material relation rejection leaves the linked curriculum editor open', async () => {
    const f = await load([active, inactive], [linkedCourse]);
    const c = f.componentInstance;
    await begin(f, 'curricula', 'relations', linkedCourse);
    c.model.relationControl.setValue(active.id);
    const saving = c.relation(active.id, true);
    const target = origin + '/api/v1/curricula/' + linkedCourse.id + '/subjects/' + active.id;
    http.expectOne({ method: 'PUT', url: target }).flush(error(422, 'ACADEMIC_MAPPING_REQUIRED'), {
      status: 422,
      statusText: 'Unprocessable Entity',
    });
    await saving;
    expect(c.state()).toBe('ready');
    expect(c.pending()).toBeNull();
    expect(c.open()).toBeTrue();
    expect(c.model.relationControl.value).toBe(active.id);
    expect(c.relations()).toEqual([inactive.id]);
    http.expectNone((request) => request.method !== 'PUT');
  });

  it('AC-FR-006-01 listing-actions: several actions use one disclosure, one uses a neutral button, read-only roles have none', async () => {
    const f = await load();
    const rows: HTMLElement[] = [...f.nativeElement.querySelectorAll('.item')];
    expect(rows[0].querySelectorAll('.action-trigger').length).toBe(1);
    expect(rows[0].querySelectorAll('button[aria-haspopup]').length).toBe(1);
    expect(rows[1].querySelectorAll('button').length).toBe(1);
    expect(rows[1].querySelector('button')?.textContent).toContain('Editar');
    expect(rows[1].querySelector('.primary')).toBeNull();
    expect(rows[2].querySelectorAll('.action-trigger').length).toBe(1);
    expect(button(f.nativeElement, 'Criar disciplina').classList).toContain('primary');
    for (const role of ['teacher', 'student', 'worker'] as const) {
      auth.setSession({
        accessToken: 'synthetic-token',
        expiresIn: 900,
        context: { organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role },
      });
      f.componentInstance.subjects.set([active]);
      f.componentInstance.curricula.set([course]);
      f.detectChanges();
      expect(f.nativeElement.querySelectorAll('.item button').length).toBe(0);
      expect(f.nativeElement.querySelector('.list-head .primary')).toBeNull();
      await f.componentInstance.begin('subjects', 'create');
      http.expectNone((r) => r.method !== 'GET');
    }
  });
  it('AC-R12-001-01/02/03: Cancelar keeps or discards a curriculum draft without HTTP writes', async () => {
    const f = await load();
    const trigger = button(f.nativeElement, 'Criar currículo');
    trigger.focus();
    trigger.click();
    await stable(f);
    const editor = f.nativeElement.querySelector('#academic-editor') as HTMLDialogElement;
    f.componentInstance.curriculumForm.controls.name.setValue('Currículo local');
    f.componentInstance.curriculumForm.controls.subjectIds.setValue([active.id]);
    f.detectChanges();

    button(editor, 'Cancelar').click();
    let confirmation = editor.querySelector('dialog[open]') as HTMLDialogElement;
    expect(confirmation).not.toBeNull();
    button(confirmation, 'Continuar editando').click();
    expect(editor.open).toBeTrue();
    expect(f.componentInstance.curriculumForm.getRawValue()).toEqual({
      name: 'Currículo local',
      yearsToComplete: 1,
      subjectIds: [active.id],
    });

    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    confirmation = editor.querySelector('dialog[open]') as HTMLDialogElement;
    button(confirmation, 'Descartar edição').click();
    await stable(f);
    expect(f.componentInstance.open()).toBeFalse();
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    await stable(f);
    expect(f.componentInstance.curriculumForm.getRawValue()).toEqual({
      name: '',
      yearsToComplete: 1,
      subjectIds: [],
    });
    http.expectNone((request) => request.method !== 'GET');
  });

  it('AC-R12-001-04: an equivalent name does not require discard confirmation', async () => {
    const f = await load();
    await begin(f, 'subjects', 'edit', active);
    const editor = f.nativeElement.querySelector('#academic-editor') as HTMLDialogElement;
    f.componentInstance.subjectForm.controls.name.setValue('  ' + active.name + '  ');
    f.detectChanges();
    button(editor, 'Fechar').click();
    await stable(f);
    expect(f.componentInstance.open()).toBeFalse();
    http.expectNone((request) => request.method !== 'GET');
  });

  it('AC-R12-002-02: a delayed confirmed write updates the list without restoring a discarded draft', async () => {
    const f = await load();
    await begin(f, 'subjects', 'edit', active);
    const c = f.componentInstance;
    c.subjectForm.controls.name.setValue('Disciplina publicada');
    const writing = c.submit();
    await stable(f);
    const editor = f.nativeElement.querySelector('#academic-editor') as HTMLDialogElement;
    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    button(editor, 'Descartar edição').click();
    await stable(f);
    expect(c.model.canResumePending()).toBeFalse();
    c.resume();
    expect(c.open()).toBeFalse();
    const published = { ...active, name: 'Disciplina publicada', version: 2 };
    http.expectOne(origin + '/api/v1/subjects/' + active.id).flush(envelope(published));
    await stable(f);
    flushLists([published, inactive]);
    await writing;
    await stable(f);
    expect(c.state()).toBe('success');
    expect(c.open()).toBeFalse();
    expect(c.pending()).toBeNull();
    expect(c.record).toBeNull();
    expect(c.subjectForm.controls.name.value).toBe('');
    expect(c.subjects()[0]).toEqual(published);
  });

  it('AC-FR-006-01 listing-actions/D046: menu keyboard, partial edit and explicit close return focus to the trigger', async () => {
    const f = await load();
    const trigger = f.nativeElement.querySelector('.action-trigger') as HTMLButtonElement;
    expect(trigger.getAttribute('aria-label')).toContain(active.name);
    expect(trigger.getAttribute('aria-label')).toContain(active.id);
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
    expect(menu.matches(':popover-open')).toBeFalse();
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    options[0].click();
    f.detectChanges();
    http.expectOne(origin + '/api/v1/subjects/' + active.id).flush(envelope(active));
    await stable(f);
    const description = f.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    description.value = 'Revisada';
    description.dispatchEvent(new Event('input'));
    f.detectChanges();
    button(f.nativeElement, 'Salvar alterações').click();
    const req = http.expectOne(origin + '/api/v1/subjects/' + active.id);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.headers.get('If-Match')).toBe('"1"');
    expect(req.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(req.request.body).toEqual({ description: 'Revisada' });
    const updated = { ...active, description: 'Revisada', version: 2 };
    req.flush(envelope(updated));
    await stable(f);
    flushLists([updated, inactive]);
    await stable(f);
    expect(f.componentInstance.open()).toBeTrue();
    expect(f.componentInstance.state()).toBe('success');
    button(f.nativeElement.querySelector('dialog'), 'Fechar').click();
    await stable(f);
    expect(document.activeElement).toBe(trigger);
  });
  it('AC-FR-006-01 D046: deactivation requires a named confirmation, preserves history and keeps feedback open', async () => {
    const f = await load();
    await begin(f, 'subjects', 'deactivate', active);
    const dialog: HTMLElement = f.nativeElement.querySelector('dialog');
    expect(dialog.textContent).toContain(active.name);
    expect(dialog.textContent).toContain(active.id);
    expect(document.activeElement?.textContent).toContain('Cancelar');
    button(dialog, 'Confirmar desativação').click();
    const req = http.expectOne(origin + '/api/v1/subjects/' + active.id);
    expect(req.request.method).toBe('DELETE');
    expect(req.request.headers.get('If-Match')).toBe('"1"');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    const updated = { ...active, state: 'inactive' as const, version: 2 };
    http.expectOne(origin + '/api/v1/subjects/' + active.id).flush(envelope(updated));
    await stable(f);
    flushLists([updated, inactive]);
    await stable(f);
    expect(f.componentInstance.state()).toBe('success');
    expect(f.componentInstance.open()).toBeTrue();
    expect(f.componentInstance.curricula()[0].subjectIds).toEqual(course.subjectIds);
  });
  it('AC-FR-006-01/02 D034: paginated active selector and curriculum creation preserve IDs and modal feedback', async () => {
    const f = TestBed.createComponent(AcademicStructureComponent);
    f.detectChanges();
    http
      .expectOne((r) => r.url.endsWith('/subjects'))
      .flush({ data: [inactive], page: { next: 'opaque+/=' } });
    const next = http.expectOne((r) => r.params.get('page[after]') === 'opaque+/=');
    next.flush({ data: [active], page: { next: null } });
    http.expectOne((r) => r.url.endsWith('/curricula')).flush({ data: [], page: { next: null } });
    await stable(f);
    button(f.nativeElement, 'Criar currículo').click();
    await stable(f);
    expect(f.nativeElement.querySelectorAll('.options input').length).toBe(1);
    const name = f.nativeElement.querySelector('input[name=name]') as HTMLInputElement;
    name.value = 'Curso novo';
    name.dispatchEvent(new Event('input'));
    (f.nativeElement.querySelector('.options input') as HTMLInputElement).click();
    await stable(f);
    button(f.nativeElement.querySelector('dialog'), 'Criar').click();
    const req = http.expectOne(origin + '/api/v1/curricula');
    expect(req.request.method).toBe('POST');
    expect(req.request.headers.get('Idempotency-Key')?.length).toBe(36);
    expect(req.request.body).toEqual({
      name: 'Curso novo',
      yearsToComplete: 1,
      subjectIds: [active.id],
    });
    const created = { ...course, name: 'Curso novo', yearsToComplete: 1, subjectIds: [active.id] };
    req.flush(envelope(created), { status: 201, statusText: 'Created' });
    await stable(f);
    flushLists([active, inactive], [created]);
    await stable(f);
    expect(f.componentInstance.state()).toBe('success');
    expect(f.nativeElement.querySelector('dialog')).not.toBeNull();
    button(f.nativeElement.querySelector('dialog'), 'Criar').click();
    http.expectNone((r) => r.method === 'POST');
  });
  it('AC-FR-006-02/03 D034: remove an inactive historical edge and add only active references with fresh version', async () => {
    const f = await load();
    await begin(f, 'curricula', 'relations', course);
    expect(f.nativeElement.querySelector('dialog').textContent).toContain(
      'Inativa · relação preservada',
    );
    const pending = f.componentInstance.relation(inactive.id, false);
    const req = http.expectOne(
      origin + '/api/v1/curricula/' + course.id + '/subjects/' + inactive.id,
    );
    expect(req.request.method).toBe('DELETE');
    expect(req.request.headers.get('If-Match')).toBe('"1"');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    const removed = { ...course, subjectIds: [], version: 2 };
    http.expectOne(origin + '/api/v1/curricula/' + course.id).flush(envelope(removed));
    await stable(f);
    flushLists([active, inactive], [removed]);
    await pending;
    await stable(f);
    f.componentInstance.close();
    await stable(f);
    await begin(f, 'curricula', 'relations', removed);
    await f.componentInstance.relation(inactive.id, true);
    http.expectNone((r) => r.method === 'PUT');
    const add = f.componentInstance.relation(active.id, true);
    const put = http.expectOne(
      origin + '/api/v1/curricula/' + course.id + '/subjects/' + active.id,
    );
    expect(put.request.method).toBe('PUT');
    expect(put.request.headers.get('If-Match')).toBe('"2"');
    expect(put.request.body).toEqual({});
    put.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    const added = { ...removed, subjectIds: [active.id], version: 3 };
    http.expectOne(origin + '/api/v1/curricula/' + course.id).flush(envelope(added));
    await stable(f);
    flushLists([active, inactive], [added]);
    await add;
    await stable(f);
    expect(f.componentInstance.state()).toBe('success');
  });
  it('AC-FR-006-01 D046: unknown create requires consultation and explicit retry with its original key', async () => {
    const f = await load();
    await f.componentInstance.begin('subjects', 'create');
    f.componentInstance.subjectForm.setValue({
      gradeCeiling: '',
      name: active.name,
      description: active.description,
    });
    const pending = f.componentInstance.submit();
    const first = http.expectOne(origin + '/api/v1/subjects');
    const key = first.request.headers.get('Idempotency-Key');
    first.flush(error(500, 'INTERNAL_ERROR'), { status: 500, statusText: 'Internal Server Error' });
    await pending;
    expect(f.componentInstance.state()).toBe('unknown');
    await f.componentInstance.submit();
    http.expectNone((r) => r.method === 'POST');
    const check = f.componentInstance.check();
    http
      .expectOne((r) => r.url.endsWith('/subjects'))
      .flush({ data: [active], page: { next: null } });
    await stable(f);
    flushLists();
    await check;
    expect(f.componentInstance.state()).toBe('verified');
    f.componentInstance.review();
    const retry = http.expectOne(origin + '/api/v1/subjects');
    expect(retry.request.headers.get('Idempotency-Key')).toBe(key);
    expect(retry.request.body).toEqual(first.request.body);
    retry.flush(envelope(active), { status: 201, statusText: 'Created' });
    await stable(f);
    flushLists();
    await stable(f);
    expect(f.componentInstance.state()).toBe('success');
  });
  it('AC-FR-006-01 D046: conflict queries current curriculum before explicit review and resubmits only changed fields', async () => {
    const f = await load();
    await begin(f, 'curricula', 'edit', course);
    f.componentInstance.curriculumForm.controls.name.setValue('Revisão');
    const pending = f.componentInstance.submit();
    const req = http.expectOne(origin + '/api/v1/curricula/' + course.id);
    expect(req.request.body).toEqual({ name: 'Revisão' });
    expect(req.request.headers.get('If-Match')).toBe('"1"');
    req.flush(error(409, 'VERSION_CONFLICT'), { status: 409, statusText: 'Conflict' });
    await pending;
    expect(f.componentInstance.state()).toBe('conflict');
    const current = { ...course, version: 4 };
    const check = f.componentInstance.check();
    http.expectOne(origin + '/api/v1/curricula/' + course.id).flush(envelope(current));
    await stable(f);
    flushLists([active, inactive], [current]);
    await check;
    f.componentInstance.review();
    expect(f.componentInstance.curriculumForm.controls.name.value).toBe('Revisão');
    const save = f.componentInstance.submit();
    const retry = http.expectOne(origin + '/api/v1/curricula/' + course.id);
    expect(retry.request.headers.get('If-Match')).toBe('"4"');
    expect(retry.request.body).toEqual({ name: 'Revisão' });
    retry.flush(error(422, 'DOMAIN_REJECTION'), {
      status: 422,
      statusText: 'Unprocessable Entity',
    });
    await save;
    expect(f.componentInstance.state()).toBe('ready');
    expect(f.componentInstance.curriculumForm.controls.name.value).toBe('Revisão');
    expect(f.componentInstance.open()).toBeTrue();
  });
  it('AC-FR-006-01/03 D034: deactivating a curriculum preserves its historical edges and permits removal without reactivation', async () => {
    const f = await load();
    await begin(f, 'curricula', 'deactivate', course);
    button(f.nativeElement.querySelector('dialog'), 'Confirmar desativação').click();
    const req = http.expectOne(origin + '/api/v1/curricula/' + course.id);
    expect(req.request.method).toBe('DELETE');
    expect(req.request.headers.get('If-Match')).toBe('"1"');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    const deactivated = { ...course, state: 'inactive' as const, version: 2 };
    http.expectOne(origin + '/api/v1/curricula/' + course.id).flush(envelope(deactivated));
    await stable(f);
    flushLists([active, inactive], [deactivated]);
    await stable(f);
    expect(f.componentInstance.curricula()[0].subjectIds).toEqual([inactive.id]);
    f.componentInstance.close();
    await stable(f);
    await begin(f, 'curricula', 'relations', deactivated);
    expect(f.nativeElement.querySelector('dialog select')).toBeNull();
    const removal = f.componentInstance.relation(inactive.id, false);
    const del = http.expectOne(
      origin + '/api/v1/curricula/' + course.id + '/subjects/' + inactive.id,
    );
    expect(del.request.method).toBe('DELETE');
    expect(del.request.headers.get('If-Match')).toBe('"2"');
    del.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    const removed = { ...deactivated, subjectIds: [], version: 3 };
    http.expectOne(origin + '/api/v1/curricula/' + course.id).flush(envelope(removed));
    await stable(f);
    flushLists([active, inactive], [removed]);
    await removal;
    await stable(f);
    expect(f.componentInstance.record?.state).toBe('inactive');
    expect(f.componentInstance.subjects()).toEqual([active, inactive]);
  });
  it('AC-FR-006-01 D046 REGRESSION: closing an initial read releases the next modal and ignores its late response or error', async () => {
    for (const fail of [false, true]) {
      const f = await load();
      const pending = f.componentInstance.begin('subjects', 'edit', active);
      f.detectChanges();
      const read = http.expectOne(origin + '/api/v1/subjects/' + active.id);
      f.componentInstance.close();
      await stable(f);
      expect(f.componentInstance.modalLoading()).toBeFalse();
      await f.componentInstance.begin('curricula', 'create');
      f.componentInstance.curriculumForm.controls.name.setValue('Novo rascunho');
      await stable(f);
      if (fail) read.flush(error(404, 'NOT_FOUND'), { status: 404, statusText: 'Not Found' });
      else read.flush(envelope(active));
      await pending;
      await stable(f);
      expect(f.componentInstance.open()).toBeTrue();
      expect(f.componentInstance.kind).toBe('curricula');
      expect(f.componentInstance.mode).toBe('create');
      expect(f.componentInstance.record).toBeNull();
      expect(f.componentInstance.curriculumForm.controls.name.value).toBe('Novo rascunho');
      expect(f.componentInstance.curriculumForm.controls.subjectIds.value).toEqual([]);
      expect(f.componentInstance.message()).toBe('');
      expect(f.componentInstance.state()).toBe('ready');
      f.destroy();
    }
  });
  it('AC-FR-006-01 D046: expiration cancels a pending read, closes menus/modal and clears sensitive context', async () => {
    const f = await load();
    const trigger = f.nativeElement.querySelector('.action-trigger') as HTMLButtonElement;
    trigger.click();
    await stable(f);
    const pending = f.componentInstance.begin('subjects', 'edit', active);
    const read = http.expectOne(origin + '/api/v1/subjects/' + active.id);
    auth.expire();
    await pending;
    await stable(f);
    expect(read.cancelled).toBeTrue();
    expect(f.componentInstance.subjects()).toEqual([]);
    expect(f.componentInstance.open()).toBeFalse();
    expect(f.componentInstance.subjectForm.controls.name.value).toBe('');
    expect(f.nativeElement.querySelector('[popover]:popover-open')).toBeNull();
  });
  it('AC-FR-006-01 typed forms: DOM validation rejects empty/oversized fields and sends a subject-only body', async () => {
    const f = await load();
    button(f.nativeElement, 'Criar disciplina').click();
    await stable(f);
    const dialog = f.nativeElement.querySelector('dialog') as HTMLDialogElement;
    const name = dialog.querySelector<HTMLInputElement>('input[name=name]')!;
    const description = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
    const edit = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      f.detectChanges();
    };
    button(dialog, 'Criar').click();
    await stable(f);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(dialog.textContent).toContain('Informe um nome');
    http.expectNone((r) => r.method === 'POST');
    for (const invalid of ['   ', 'x'.repeat(161)]) {
      edit(name, invalid);
      button(dialog, 'Criar').click();
      await stable(f);
      http.expectNone((r) => r.method === 'POST');
    }
    edit(name, 'Física');
    edit(description, 'x'.repeat(1001));
    button(dialog, 'Criar').click();
    await stable(f);
    expect(description.getAttribute('aria-invalid')).toBe('true');
    http.expectNone((r) => r.method === 'POST');
    edit(description, '');
    button(dialog, 'Criar').click();
    const post = http.expectOne(origin + '/api/v1/subjects');
    expect(post.request.headers.get('Authorization')).toBe('Bearer synthetic-token');
    expect(post.request.headers.get('Idempotency-Key')?.length).toBe(36);
    expect(post.request.body).toEqual({ name: 'Física', description: '' });
    const created = { ...active, name: 'Física', description: '' };
    post.flush(envelope(created), { status: 201, statusText: 'Created' });
    await stable(f);
    flushLists([created, inactive]);
    await stable(f);
    expect(dialog.open).toBeTrue();
    expect(dialog.textContent).toContain('Operação confirmada');
    button(dialog, 'Criar').click();
    http.expectNone((r) => r.method === 'POST');
  });

  it('AC-FR-006-01 typed forms: curriculum DOM requires integral years in range and preserves numeric payload', async () => {
    const f = await load();
    button(f.nativeElement, 'Criar currículo').click();
    await stable(f);
    const dialog = f.nativeElement.querySelector('dialog') as HTMLDialogElement;
    const name = dialog.querySelector<HTMLInputElement>('input[name=name]')!;
    name.value = 'Currículo válido';
    name.dispatchEvent(new Event('input'));
    const years = dialog.querySelector<HTMLInputElement>('input[name=years]')!;
    for (const invalid of ['', '0', '1.5', '21']) {
      years.value = invalid;
      years.dispatchEvent(new Event('input'));
      f.detectChanges();
      button(dialog, 'Criar').click();
      await stable(f);
      expect(years.getAttribute('aria-invalid')).toBe('true');
      http.expectNone((r) => r.method === 'POST');
    }
    years.value = '3';
    years.dispatchEvent(new Event('input'));
    f.detectChanges();
    button(dialog, 'Criar').click();
    const post = http.expectOne(origin + '/api/v1/curricula');
    expect(post.request.body).toEqual({
      name: 'Currículo válido',
      yearsToComplete: 3,
      subjectIds: [],
    });
    post.flush(error(422, 'DOMAIN_REJECTION'), { status: 422, statusText: 'Unprocessable Entity' });
    await stable(f);
    expect(f.componentInstance.state()).toBe('ready');
    expect(years.value).toBe('3');
    expect(name.value).toBe('Currículo válido');
    expect(dialog.open).toBeTrue();
  });

  it('AC-FR-006-01/02 typed filters preserve pending read records and restrict active reference selection', async () => {
    const pending: Subject = {
      ...active,
      id: '55555555-5555-4555-8555-555555555555',
      name: 'Pendente',
      state: 'pending',
    };
    const f = await load([active, inactive, pending]);
    const search = f.nativeElement.querySelector('app-list-filter input') as HTMLInputElement;
    search.value = pending.id;
    search.dispatchEvent(new Event('input'));
    await stable(f);
    expect(f.componentInstance.visibleSubjects()).toEqual([pending]);
    expect(f.nativeElement.textContent).toContain('Pendente');
    button(f.nativeElement, 'Limpar filtros').click();
    await stable(f);
    expect(f.componentInstance.visibleSubjects().length).toBe(3);
    button(f.nativeElement, 'Criar currículo').click();
    await stable(f);
    expect(f.nativeElement.querySelectorAll('.options input').length).toBe(1);
    f.componentInstance.close();
    await stable(f);
    await begin(f, 'subjects', 'edit', pending);
    expect(f.componentInstance.record?.state).toBe('pending');
    expect(f.componentInstance.subjectForm.controls.name.value).toBe('Pendente');
  });

  it('AC-FR-006-01 EDGE CASES: an inconsistent success envelope remains unknown and never triggers an automatic retry', async () => {
    const f = await load();
    await f.componentInstance.begin('subjects', 'create');
    f.componentInstance.subjectForm.setValue({
      gradeCeiling: '',
      name: active.name,
      description: active.description,
    });
    const save = f.componentInstance.submit();
    const post = http.expectOne(origin + '/api/v1/subjects');
    post.flush({ data: active, meta: { version: 2 } }, { status: 201, statusText: 'Created' });
    await save;
    await stable(f);
    expect(f.componentInstance.state()).toBe('unknown');
    expect(f.componentInstance.pending()).not.toBeNull();
    await f.componentInstance.submit();
    http.expectNone((r) => r.method === 'POST');
    expect(f.nativeElement.querySelector('dialog')).not.toBeNull();
  });

  const shift: Shift = {
    id: 'aaaaaaaa-1111-4111-8111-111111111111',
    name: 'Manhã',
    startMinute: 420,
    endMinute: 720,
    version: 1,
    frozen: true,
  };
  const policy: Policy = {
    id: 'bbbbbbbb-1111-4111-8111-111111111111',
    version: 2,
    requireGrade: true,
    minimumGradePercent: '70.00',
    requireAttendance: false,
    recoveryMode: 'none',
    createdAt: '2026-11-25T00:00:00Z',
  };
  const activeOffer: Offering = {
    id: 'cccccccc-1111-4111-8111-111111111111',
    curriculumId: course.id,
    version: 3,
    ordinal: 1,
    calendar: { year: 2026, calendarPeriod: 1 },
    cohort: 'Turma A',
    startsOn: '2026-01-01',
    endsOn: '2026-07-31',
    state: 'open',
    shiftId: shift.id,
    policyId: policy.id,
    subjects: [{ subjectId: active.id, subjectName: active.name, gradeCeiling: '8.50' }],
  };
  const option: ReadyCurriculum = {
    curriculumId: course.id,
    name: course.name,
    yearsToComplete: course.yearsToComplete,
    structureId: course.id,
    shiftId: shift.id,
    readiness: 'ready',
  };

  function apiRequest(method: string, path: string) {
    const request = http.expectOne(
      (r) => r.method === method && r.url === origin + '/api/v1/' + path,
    );
    expect(request.request.headers.get('Authorization')).toBe('Bearer synthetic-token');
    return request;
  }

  function flushCatalog(
    shifts: Shift[] = [shift],
    offers: Offering[] = [],
    ready: ReadyCurriculum[] = [],
    policies: Policy[] = [policy],
    currentPolicy: Policy = policy,
  ) {
    for (const [path, data] of [
      ['academic/shifts', shifts],
      ['academic/policies', policies],
      ['academic/offerings', offers],
      ['academic/curriculum-options', ready],
    ] as const) {
      apiRequest('GET', path).flush({ data, page: { next: null } });
    }
    apiRequest('GET', 'academic/policies/current').flush({
      data: currentPolicy,
      meta: { version: currentPolicy.version },
    });
  }

  async function openCatalog(
    f: ComponentFixture<AcademicStructureComponent>,
    offers: Offering[] = [],
    ready: ReadyCurriculum[] = [],
  ) {
    button(f.nativeElement, 'Consultar configuração').click();
    flushCatalog([shift], offers, ready);
    await stable(f);
  }

  it('FEAT-020 AC-001: consults the policy fixed to the curriculum after a new policy is published', async () => {
    const p3: Policy = {
      ...policy,
      id: 'dddddddd-1111-4111-8111-111111111111',
      version: 3,
      minimumGradePercent: '80',
      createdAt: '2026-11-26T00:00:00Z',
    };
    const current = { ...course, yearsToComplete: 1, subjectIds: [active.id, inactive.id] };
    const archived = {
      ...course,
      id: 'eeeeeeee-1111-4111-8111-111111111111',
      name: 'Currículo anterior',
      state: 'inactive' as const,
    };
    const historicalOffer: Offering = {
      ...activeOffer,
      state: 'concluded',
      cohort: 'Turma histórica',
      closedAt: p3.createdAt,
    };
    const otherCourse = {
      ...course,
      id: 'ffffffff-2222-4222-8222-222222222222',
      name: 'Outro currículo',
    };
    const openOffer: Offering = {
      ...activeOffer,
      id: 'ffffffff-1111-4111-8111-111111111111',
      curriculumId: otherCourse.id,
      policyId: p3.id,
    };
    const projection: Structure = {
      id: current.id,
      curriculumId: current.id,
      version: current.version,
      subjects: [
        { subjectId: active.id, ordinal: 1 },
        { subjectId: inactive.id, ordinal: 2 },
      ],
      readiness: 'partial',
      missingOrdinals: [2],
      shiftLocked: true,
      shiftId: shift.id,
      policyId: policy.id,
    };
    const f = await load([active, inactive], [current, archived, otherCourse], projection);
    const root: HTMLElement = f.nativeElement;
    button(root, 'Consultar configuração').click();
    flushCatalog(
      [shift],
      [openOffer, historicalOffer],
      [{ ...option, curriculumId: otherCourse.id, structureId: otherCourse.id }],
      [policy, p3],
      p3,
    );
    await stable(f);
    const initialSummary = root.querySelector('[aria-label="Currículos: registros"]')!;
    expect(initialSummary.textContent).toContain(policy.id);
    expect(initialSummary.textContent).toContain('Turno e faixa protegidos');
    const adjustFilter = async (name: string, value: string) => {
      const filter = root.querySelector<HTMLSelectElement>('.' + name + ' select')!;
      filter.value = value;
      filter.dispatchEvent(new Event('change'));
      await stable(f);
    };
    await adjustFilter('catalog-filter', 'historical');
    const policies = root.querySelector('[aria-label="Política escolar e histórico: registros"]')!;
    const offerings = root.querySelector('[aria-label="Realizações independentes: registros"]')!;
    expect(policies.textContent).toContain('Política histórica');
    expect(policies.textContent).not.toContain(p3.id);
    expect(offerings.textContent).toContain(historicalOffer.cohort);
    expect(offerings.textContent).not.toContain(openOffer.cohort);
    button(offerings as HTMLElement, 'Consultar aulas').click();
    apiRequest('GET', 'academic/offerings/' + historicalOffer.id + '/lessons').flush({
      data: [],
      page: { next: null },
    });
    await stable(f);
    expect(root.querySelector('.offering-details')?.textContent).toContain(policy.id);
    await adjustFilter('catalog-filter', 'current');
    expect(root.querySelector('.offering-details')).toBeNull();
    expect(policies.textContent).toContain(p3.id);
    expect(policies.textContent).not.toContain(policy.id);

    const lifecycle = root.querySelector<HTMLSelectElement>('app-list-filter select')!;
    lifecycle.value = 'inactive';
    lifecycle.dispatchEvent(new Event('change'));
    await stable(f);
    expect(root.querySelector('[aria-label="Currículos: registros"]')?.textContent).toContain(
      archived.name,
    );
    expect(root.querySelector('[aria-label="Disciplinas: registros"]')?.textContent).toContain(
      inactive.name,
    );
    lifecycle.value = '';
    lifecycle.dispatchEvent(new Event('change'));
    await stable(f);

    const readProjection = () => {
      apiRequest('GET', 'curricula/' + current.id).flush(envelope(current));
      apiRequest('GET', 'curricula/' + current.id + '/academic-structure').flush({
        data: projection,
        meta: { version: projection.version },
      });
    };
    f.componentInstance.runAction('curricula', 'composition', current);
    readProjection();
    await stable(f);
    const dialog = root.querySelector<HTMLElement>('#academic-catalog-editor')!;
    expect(dialog.textContent).toContain('Composição do currículo');
    expect(dialog.textContent).toContain('Vínculo histórico');
    expect(dialog.textContent).toContain(policy.id);
    expect(dialog.textContent).toContain('Política histórica');
    expect(dialog.textContent).not.toContain(p3.id);
    expect(button(dialog, 'Salvar')).toBeUndefined();
    button(dialog, 'Concluir').click();
    await stable(f);
    expect(root.querySelector('[aria-label="Currículos: registros"]')?.textContent).toContain(
      policy.id,
    );

    f.componentInstance.runAction('curricula', 'structure', current);
    readProjection();
    await stable(f);
    const editor = root.querySelector<HTMLElement>('#academic-catalog-editor')!;
    expect(editor.textContent).toContain('O turno e o horário vigente estão protegidos');
    expect(editor.querySelector('select[formControlName="shiftId"]')).toBeNull();
    expect(editor.textContent).toContain('07:00–12:00');
    expect(editor.textContent).toContain(policy.id);
    http.expectNone((request) => request.method !== 'GET');
  });

  it('FEAT-020 AC-001: preserves the published range when only the end time is refused', async () => {
    const f = await load();
    const root: HTMLElement = f.nativeElement;
    const unused = { ...shift, frozen: false };
    button(root, 'Consultar configuração').click();
    flushCatalog([unused]);
    await stable(f);
    button(root, 'Editar faixa').click();
    await stable(f);
    const dialog = root.querySelector<HTMLElement>('#academic-catalog-editor')!;
    const endTime = dialog.querySelector<HTMLInputElement>('input[formControlName="endMinute"]')!;
    endTime.value = '750';
    endTime.dispatchEvent(new Event('input'));
    button(dialog, 'Salvar').click();
    const write = apiRequest('PUT', 'academic/shifts/' + unused.id);
    expect(write.request.headers.get('If-Match')).toBe('"1"');
    expect(write.request.body).toEqual({ name: unused.name, startMinute: 420, endMinute: 750 });
    write.flush(error(409, 'SHIFT_FROZEN'), { status: 409, statusText: 'Conflict' });
    await stable(f);
    expect(dialog.textContent).toContain('Recusa sintética');
    expect(root.querySelector('[aria-label="Turnos: registros"]')?.textContent).toContain(
      '07:00–12:00',
    );
    expect(endTime.value).toBe('750');
    button(dialog, 'Consultar dados vigentes').click();
    flushCatalog([{ ...shift, version: 2 }]);
    await stable(f);
    expect(dialog.textContent).toContain('A faixa vigente está protegida');
    expect(endTime.value).toBe('750');
    expect(endTime.matches(':disabled')).toBeTrue();
    expect(button(dialog, 'Salvar')).toBeUndefined();
    button(dialog, 'Concluir').click();
    await stable(f);
    expect(button(root, 'Editar faixa')).toBeUndefined();
    expect(button(root, 'Consultar faixa')).toBeDefined();
    http.expectNone((request) => request.method !== 'GET');
  });

  for (const laterEnd of [735, 750]) {
    it(`preserves the end time entered after sending a shift edit (${laterEnd})`, async () => {
      const f = await load();
      const model = f.componentInstance.model;
      const unused = { ...shift, frozen: false };
      const root = f.nativeElement as HTMLElement;
      button(root, 'Consultar configuração').click();
      flushCatalog([unused]);
      await stable(f);
      button(root, 'Editar faixa').click();
      await stable(f);
      const dialog = root.querySelector<HTMLElement>('#academic-catalog-editor')!;
      const end = dialog.querySelector<HTMLInputElement>('input[formControlName="endMinute"]')!;
      const enterEnd = (minutes: number) => {
        end.value = String(minutes);
        end.dispatchEvent(new Event('input'));
      };
      enterEnd(750);
      button(dialog, 'Salvar').click();
      const request = apiRequest('PUT', 'academic/shifts/' + unused.id);
      await stable(f);
      expect(end.matches(':disabled')).toBeFalse();
      enterEnd(735);
      enterEnd(laterEnd);
      const saved = { ...unused, endMinute: 750, version: unused.version + 1 };
      request.flush({ data: saved, meta: { version: saved.version } });
      await stable(f);
      flushCatalog([saved]);
      await stable(f);

      expect(end.value).toBe(String(laterEnd));
      expect(model.catalogHasDraft()).toBe(laterEnd !== 750);
      expect(model.catalogState()).toBe(laterEnd === 750 ? 'success' : 'ready');
      http.expectNone(req => req.method !== 'GET');
    });
  }

  for (const outcome of ['confirmed', 'field', 'refusal', 'conflict'] as const) {
    it(`isolates the ${outcome} response of one shift from the next open editor`, async () => {
      const f = await load();
      const model = f.componentInstance.model;
      const first = { ...shift, frozen: false };
      const second = { ...first, id: policy.id, name: 'Outro turno' };
      await openCatalog(f);
      await model.beginCatalog('shift', undefined, first);
      model.shiftForm.controls.endMinute.setValue(750);
      const saving = model.saveCatalog();
      const request = apiRequest('PUT', 'academic/shifts/' + first.id);
      model.closeCatalogEditor();
      await model.beginCatalog('shift', undefined, second);
      model.shiftForm.controls.endMinute.setValue(750);
      await stable(f);
      const end = f.nativeElement.querySelector(
        '#academic-catalog-editor input[formControlName="endMinute"]',
      ) as HTMLInputElement;
      end.focus();

      if (outcome === 'confirmed') {
        const saved = { ...first, version: 2, endMinute: 750 };
        request.flush({ data: saved, meta: { version: saved.version } });
        await stable(f);
        flushCatalog([saved, second]);
      } else {
        const [status, code] = outcome === 'field' ? [400, 'VALIDATION_ERROR'] :
          outcome === 'refusal' ? [422, 'SEMANTIC_VALIDATION'] : [409, 'VERSION_CONFLICT'];
        request.flush(error(status, code), { status, statusText: code });
      }
      await saving;
      await stable(f);

      expect(model.selectedShift()).toEqual(second);
      expect(model.shiftForm.controls.endMinute.value).toBe(750);
      expect(model.catalogHasDraft()).toBeTrue();
      expect(model.catalogState()).toBe('ready');
      expect(model.catalogMessage()).toBe('');
      expect(document.activeElement).toBe(end);
      model.closeCatalogEditor();
      await stable(f);
      const feedback = model.catalogOperationMessage();
      expect(feedback).toContain('Edição do turno ' + first.name);
      expect(feedback).toContain(outcome === 'confirmed' ? 'Operação confirmada.' : 'Recusa sintética');
      expect(f.nativeElement.textContent).toContain(feedback);
    });
  }

  for (const laterDraft of [null, 735]) {
    it(`reconnects the pending shift write when the same editor is reopened (${laterDraft})`, async () => {
      const f = await load();
      const model = f.componentInstance.model;
      const unused = { ...shift, frozen: false };
      await openCatalog(f);
      await model.beginCatalog('shift', undefined, unused);
      model.shiftForm.controls.endMinute.setValue(750);
      const writing = model.saveCatalog();
      apiRequest('PUT', 'academic/shifts/' + unused.id).error(new ProgressEvent('error'));
      await writing;
      model.closeCatalogEditor();
      const reopening = model.beginCatalog('shift', undefined, unused);
      apiRequest('GET', 'academic/shifts/' + unused.id).flush({
        data: unused,
        meta: { version: unused.version },
      });
      await reopening;
      expect(model.catalogState()).toBe('unknown');
      expect(model.catalogFieldsLocked()).toBeFalse();

      if (laterDraft !== null) model.shiftForm.controls.endMinute.setValue(laterDraft);
      const saved = { ...unused, version: unused.version + 1, endMinute: 750 };
      const recovering = model.recoverCatalog();
      apiRequest('GET', 'operation-receipts').flush({
        data: {
          receiptId,
          operationId: 'updateUnusedAcademicShift',
          state: 'committed',
          committedAt: policy.createdAt,
          expiresAt: '2026-11-26T00:00:00Z',
          resourceIds: [unused.id],
          result: saved,
        },
        meta: { version: 1 },
      });
      await stable(f);
      apiRequest('GET', 'academic/shifts/' + unused.id).flush({
        data: saved,
        meta: { version: saved.version },
      });
      await stable(f);
      flushCatalog([saved]);
      await recovering;
      expect(model.catalogPending()).toBeNull();
      expect(model.selectedShift()).toEqual(saved);
      expect(model.shiftForm.controls.endMinute.value).toBe(laterDraft ?? saved.endMinute);
      expect(model.catalogHasDraft()).toBe(laterDraft !== null);
      expect(model.catalogState()).toBe(laterDraft === null ? 'success' : 'ready');
    });
  }

  it('keeps a revoked shift hidden when an older catalog read finishes after the edit refusal', async () => {
    const f = await load();
    const model = f.componentInstance.model;
    const unused = { ...shift, frozen: false };
    const initial = model.loadCatalog();
    flushCatalog([unused]);
    await initial;
    await model.beginCatalog('shift', undefined, unused);
    model.shiftForm.controls.endMinute.setValue(750);
    const editing = model.saveCatalog();
    const older = model.loadCatalog();
    apiRequest('PUT', 'academic/shifts/' + unused.id).flush(error(404, 'NOT_FOUND'), {
      status: 404,
      statusText: 'Not Found',
    });
    await editing;

    flushCatalog([unused]);
    await older;
    expect(model.catalogPending()).toBeNull();
    expect(model.catalogEditorOpen()).toBeFalse();
    expect(model.catalogLoading()).toBeFalse();
    expect(model.shifts()).toEqual([]);
  });

  it('REGRESSION: confirmed linked PATCH refreshes the open catalog and selected offering version', async () => {
    const f = await load([active, inactive], [linkedCourse]);
    const c = f.componentInstance;
    const offered: ReadyCurriculum = {
      ...option,
      structureId: linkedCourse.academicStructureId,
    };
    await openCatalog(f, [activeOffer], [offered]);
    const lessonsPath = 'academic/offerings/' + activeOffer.id + '/lessons';
    const selecting = c.model.selectOffering(activeOffer);
    apiRequest('GET', lessonsPath).flush({ data: [], page: { next: null } });
    await selecting;
    await begin(f, 'curricula', 'edit', linkedCourse);
    const updated = { ...linkedCourse, name: 'Currículo atualizado', version: 2 };
    c.curriculumForm.controls.name.setValue(updated.name);
    const save = c.submit();
    const write = apiRequest('PATCH', 'curricula/' + linkedCourse.id);
    write.flush(envelope(updated), {
      headers: { ETag: '"2"', 'Operation-Receipt': receiptPath + '/' + receiptId },
    });
    await stable(f);
    expect(c.state()).toBe('success');
    expect(c.pending()).toBeNull();
    flushLists([active, inactive], [updated]);
    await stable(f);
    const refreshed = { ...activeOffer, version: activeOffer.version + 1 };
    flushCatalog([shift], [refreshed], [{ ...offered, name: updated.name }]);
    await stable(f);
    apiRequest('GET', lessonsPath).flush({ data: [], page: { next: null } });
    await save;
    expect(c.model.offering()).toEqual(refreshed);
    expect(c.model.readyCurricula()[0].name).toBe(updated.name);
    http.expectNone((request) => request.method !== 'GET');
  });

  it('AC-R12-004: shows ten explicit periods, saves partial and excludes it from offering options', async () => {
    const listed = { ...course, yearsToComplete: 4, subjectIds: [] };
    const longer = { ...listed, yearsToComplete: 5 };
    const f = await load([active], [listed]);
    const path = 'curricula/' + longer.id + '/academic-structure';
    f.componentInstance.runAction('curricula', 'structure', listed);
    flushCatalog();
    const projection: Structure = {
      id: longer.id,
      curriculumId: longer.id,
      version: 4,
      subjects: [],
      readiness: 'partial',
      missingOrdinals: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      shiftLocked: false,
    };
    apiRequest('GET', 'curricula/' + longer.id).flush(envelope({ ...longer, version: 4 }));
    apiRequest('GET', path).flush({ data: projection, meta: { version: 4 } });
    await stable(f);
    const modal: HTMLElement = f.nativeElement.querySelector('#academic-catalog-editor');
    expect(modal.textContent).toContain('1, 2, 3, 4, 5, 6, 7, 8, 9, 10');
    expect(modal.textContent).toContain('10º período');
    expect(button(f.nativeElement, 'Criar realização').disabled).toBeTrue();
    expect(button(f.nativeElement, 'Editar faixa')).toBeUndefined();
    const ordinal = modal.querySelector<HTMLSelectElement>('select:not([formControlName])')!;
    ordinal.value = '10';
    ordinal.dispatchEvent(new Event('change'));
    const save = f.componentInstance.model.saveCatalog();
    const write = apiRequest('PUT', path);
    expect(write.request.headers.get('If-Match')).toBe('"4"');
    expect(write.request.body).toEqual({ subjects: [{ ordinal: 10, subjectId: active.id }] });
    write.flush(
      { error: { code: 'CURRICULUM_MAPPING_REQUIRED', message: 'A composição mudou.' } },
      {
        status: 422,
        statusText: 'Unprocessable Entity',
      },
    );
    await save;
    await stable(f);
    expect(ordinal.value).toBe('10');
    expect(modal.textContent).toContain('A composição mudou.');
    expect(button(modal, 'Salvar').disabled).toBeFalse();

    const accepted = f.componentInstance.model.saveCatalog();
    const saved: Structure = {
      ...projection,
      version: 5,
      subjects: [{ ordinal: 10, subjectId: active.id }],
      missingOrdinals: projection.missingOrdinals.slice(0, 9),
    };
    apiRequest('PUT', path).flush(
      { data: saved, meta: { version: 5 } },
      { headers: { ETag: '"5"' } },
    );
    await Promise.resolve();
    flushLists([active], [{ ...longer, version: 5, subjectIds: [active.id] }], saved);
    await stable(f);
    flushCatalog();
    await accepted;
    expect(f.componentInstance.model.catalogState()).toBe('success');
  });

  it('AC-R12-002/010: preserves policy fields after a refusal and keeps only receipt lookup after discard', async () => {
    const f = await load();
    await openCatalog(f);
    button(f.nativeElement, 'Criar política escolar').click();
    await stable(f);
    const model = f.componentInstance.model;
    model.policyForm.setValue({
      requireGrade: true,
      minimumGradePercent: '70.000000000001',
      requireAttendance: true,
      minimumAttendancePercent: '75.50',
      recoveryMode: 'replace_lowest',
    });
    let write = model.saveCatalog();
    const rejected = apiRequest('POST', 'academic/policies');
    expect(rejected.request.body.minimumGradePercent).toBe('70.000000000001');
    rejected.flush(error(422, 'ACADEMIC_POLICY_INVALID'), {
      status: 422,
      statusText: 'Unprocessable Entity',
    });
    await write;
    expect(model.catalogState()).toBe('ready');
    expect(model.catalogMessage()).toContain('Recusa sintética');
    expect(model.policyForm.controls.minimumAttendancePercent.value).toBe('75.50');
    write = model.saveCatalog();
    const post = apiRequest('POST', 'academic/policies');
    const key = post.request.headers.get('Idempotency-Key');
    post.error(new ProgressEvent('error'));
    await write;
    await stable(f);
    const dialog: HTMLElement = f.nativeElement.querySelector('#academic-catalog-editor');
    button(dialog, 'Fechar').click();
    await stable(f);
    expect(
      dialog.querySelector('app-discard-confirmation dialog')?.hasAttribute('open'),
    ).toBeTrue();
    button(dialog, 'Descartar edição').click();
    await stable(f);
    expect(model.catalogEditorOpen()).toBeFalse();
    expect(model.policyForm.controls.minimumAttendancePercent.value).toBe('');
    expect(button(f.nativeElement, 'Retomar operação')).toBeUndefined();
    expect(button(f.nativeElement, 'Consultar recibo')).toBeDefined();

    for (const [status, code] of [
      [409, 'OPERATION_PENDING'],
      [404, 'RECEIPT_UNAVAILABLE'],
    ] as const) {
      const recover = model.recoverCatalog();
      const lookup = apiRequest('GET', 'operation-receipts');
      expect(lookup.request.headers.get('Idempotency-Key')).toBe(key);
      expect(lookup.request.params.get('path')).toBe('/api/v1/academic/policies');
      expect(lookup.request.params.get('method')).toBe('POST');
      lookup.flush(error(status, code), { status, statusText: code });
      await recover;
      expect(model.catalogState()).toBe('unknown');
      expect(model.catalogBlocked()).toBeTrue();
      await model.saveCatalog();
      http.expectNone((req) => req.method !== 'GET');
    }
    let recover = model.recoverCatalog();
    apiRequest('GET', 'operation-receipts').flush({
      data: {
        receiptId: shift.id,
        operationId: 'createAcademicPolicy',
        state: 'committed',
        committedAt: policy.createdAt,
        expiresAt: '2026-11-26T00:00:00Z',
        resourceIds: [policy.id],
        result: policy,
      },
      meta: { version: 1 },
    });
    await stable(f);
    const policyPath = 'academic/policies/' + policy.id;
    apiRequest('GET', policyPath).flush(error(503, 'INTERNAL_ERROR'), { status: 503, statusText: 'Unavailable' });
    await recover;
    expect(model.catalogRefreshPending()).toBeTrue();
    expect(model.catalogMessage()).toContain('Operação confirmada');

    recover = model.recoverCatalog();
    http.expectNone(req => req.url.endsWith('/operation-receipts'));
    apiRequest('GET', policyPath).flush({ data: policy, meta: { version: policy.version } });
    await stable(f);
    flushCatalog();
    await recover;
    expect(model.catalogState()).toBe('success');
    expect(model.catalogPending()).toBeNull();
    http.expectNone((req) => req.method !== 'GET');
  });

  it('AC-R12-008: sends an exact ceiling for future offerings and keeps the published scale', async () => {
    const subject = { ...active, gradeCeiling: '9.75' };
    const f = await load([subject]);
    await openCatalog(f, [activeOffer]);
    const model = f.componentInstance.model;
    const read = model.selectOffering(activeOffer);
    apiRequest('GET', 'academic/offerings/' + activeOffer.id + '/lessons').flush({
      data: [],
      page: { next: null },
    });
    await read;
    await begin(f, 'subjects', 'edit', subject);
    const dialog: HTMLElement = f.nativeElement.querySelector('#academic-editor');
    const input = dialog.querySelector<HTMLInputElement>('input[name="gradeCeiling"]')!;
    expect(dialog.querySelector('#grade-ceiling-hint')?.textContent).toContain('novas ofertas');
    expect(input.value).toBe('9.75');
    input.value = '10.25';
    input.dispatchEvent(new Event('input'));
    await stable(f);

    button(dialog, 'Salvar alterações').click();
    const patch = apiRequest('PATCH', 'subjects/' + subject.id);
    expect(patch.request.body).toEqual({ gradeCeiling: '10.25' });
    expect(patch.request.headers.get('If-Match')).toBe('"1"');
    const updated = { ...subject, gradeCeiling: '10.25', version: 2 };
    patch.flush(envelope(updated));
    await Promise.resolve();
    flushLists([updated]);
    await stable(f);

    expect(model.state()).toBe('success');
    expect(model.offering()?.subjects[0].gradeCeiling).toBe('8.50');
    http.expectNone((request) => request.method !== 'GET');
  });

  it('AC-R12-005/008: preserves the historical realization and publishes a separate first dated association', async () => {
    const historical = {
      ...activeOffer,
      id: 'dddddddd-1111-4111-8111-111111111111',
      calendar: { year: 2025, calendarPeriod: 1 as const },
      state: 'concluded' as const,
    };
    const lesson = {
      offeringId: historical.id,
      lessonId: active.id,
      lessonName: 'Turma física',
      subjectName: active.name,
      subjectId: active.id,
      lessonVersion: 2,
      gradeCeiling: '8.50',
    };
    const firstLessonId = 'dddddddd-2222-4222-8222-222222222222';
    const lessonWithoutMeetings = {
      id: 'dddddddd-3333-4333-8333-333333333333',
      name: 'Aula ainda sem encontros',
      version: lesson.lessonVersion,
      state: 'active',
      subjectId: active.id,
      teacher: { displayName: 'Pessoa docente' },
      teacherId: shift.id,
      durationMinutes: 45,
      meetings: [],
    };
    const f = await load([{ ...active, gradeCeiling: '9.75' }]);
    await openCatalog(f, [historical, activeOffer], [option]);
    const model = f.componentInstance.model;
    let read = model.selectOffering(historical);
    apiRequest('GET', 'academic/offerings/' + historical.id + '/lessons').flush({
      data: [lesson],
      page: { next: null },
    });
    await read;
    await stable(f);
    expect(button(f.nativeElement, 'Associar aula existente')).toBeUndefined();
    expect(f.nativeElement.textContent).toContain('Concluída');
    expect(f.nativeElement.textContent).toContain('8.50');
    expect(f.nativeElement.textContent).toContain('9.75');
    read = model.selectOffering(activeOffer);
    apiRequest('GET', 'academic/offerings/' + activeOffer.id + '/lessons').flush({
      data: [],
      page: { next: null },
    });
    await read;
    await stable(f);
    button(f.nativeElement, 'Associar aula existente').click();
    apiRequest('GET', 'academic/offerings/' + historical.id + '/lessons').flush({
      data: [lesson],
      page: { next: null },
    });
    apiRequest('GET', 'lessons').flush({
      data: [
        lessonWithoutMeetings,
        {
          ...lessonWithoutMeetings,
          id: firstLessonId,
          name: lesson.lessonName,
          meetings: [{ id: policy.id, weekday: 'monday', startTime: '08:00' }],
        },
      ],
      page: { next: null },
    });
    await stable(f);
    model.lessonId.setValue(lessonWithoutMeetings.id);
    model.confirmSchedule.setValue(true);
    const querying = model.loadAssociationOptions();
    apiRequest('GET', 'academic/meeting-options').flush({
      data: [{ weekday: 'monday', startMinute: 480, endMinute: 525 }],
      page: { next: null },
    });
    await querying;
    await stable(f);
    expect(f.nativeElement.textContent).toContain('Selecione um horário compatível');
    await model.saveCatalog();
    http.expectNone((r) => r.method === 'PUT');

    model.resetAssociationOptions();
    model.lessonId.setValue(firstLessonId);
    await model.saveCatalog();
    http.expectNone((r) => r.method === 'PUT');
    model.confirmSchedule.setValue(true);
    await model.saveCatalog();
    http.expectNone((r) => r.method === 'PUT');
    await stable(f);
    button(f.nativeElement, 'Consultar horários compatíveis').click();
    const options = apiRequest('GET', 'academic/meeting-options');
    expect(options.request.params.get('teacherId')).toBe(shift.id);
    expect(options.request.params.get('durationMinutes')).toBe('45');
    expect(options.request.params.getAll('offeringIds')).toEqual([activeOffer.id]);
    expect(options.request.params.get('lessonId')).toBe(firstLessonId);
    options.flush({
      data: [
        { weekday: 'monday', startMinute: 500, endMinute: 545 },
        { weekday: 'monday', startMinute: 525, endMinute: 570 },
      ],
      page: { next: 'next-options' },
    });
    await stable(f);
    expect(model.associationOptions()?.slots.map((slot) => slot.startMinute)).toEqual([525]);
    button(f.nativeElement, 'Consultar mais horários').click();
    const moreOptions = apiRequest('GET', 'academic/meeting-options');
    expect(moreOptions.request.params.get('page[after]')).toBe('next-options');
    moreOptions.flush({
      data: [{ weekday: 'thursday', startMinute: 600, endMinute: 645 }],
      page: { next: null },
    });
    await stable(f);
    expect(f.nativeElement.textContent).toContain('10:00–10:45');
    model.associationSlot.setValue('thursday:600');
    const save = model.saveCatalog();
    const association = apiRequest(
      'PUT',
      'academic/offerings/' + activeOffer.id + '/lessons/' + firstLessonId,
    );
    expect(association.request.headers.get('If-Match')).toBe('"3"');
    expect(association.request.headers.get('Idempotency-Key')).toBeTruthy();
    expect(association.request.body).toEqual({
      lessonVersion: 2,
      initialSchedule: {
        teacherId: shift.id,
        durationMinutes: 45,
        meetings: [
          { weekday: 'monday', startMinute: 480, endMinute: 525, meetingId: policy.id },
          { weekday: 'thursday', startMinute: 600, endMinute: 645 },
        ],
      },
    });
    const updated = { ...activeOffer, version: 4 };
    association.flush({ data: updated, meta: { version: 4 } }, { headers: { ETag: '"4"' } });
    await Promise.resolve();
    flushCatalog([shift], [historical, updated], [option]);
    await Promise.resolve();
    apiRequest('GET', 'academic/offerings/' + activeOffer.id + '/lessons').flush({
      data: [{ ...lesson, offeringId: activeOffer.id, lessonId: firstLessonId, lessonVersion: 3 }],
      page: { next: null },
    });
    await save;
    expect(model.offering()?.id).toBe(activeOffer.id);
    expect(model.catalogState()).toBe('success');
    http.expectNone((r) => r.method === 'POST');
  });

  it('AC-R12-005: links a single physical lesson to a second compatible open realization', async () => {
    const second: Offering = { ...activeOffer, id: policy.id, cohort: 'Turma B' };
    const lesson = {
      id: active.id,
      name: 'Turma física única',
      teacherId: shift.id,
      teacher: { id: shift.id, displayName: 'Pessoa docente' },
      subjectId: active.id,
      semester: 1,
      state: 'active',
      version: 2,
      studentIds: [],
      students: [],
      durationMinutes: 45,
      meetings: [{ id: policy.id, weekday: 'monday', startTime: '08:00' }],
    };
    const resultRow = {
      offeringId: activeOffer.id,
      lessonId: lesson.id,
      lessonName: lesson.name,
      lessonVersion: 3,
      subjectId: active.id,
      subjectName: active.name,
      gradeCeiling: '8.50',
    };
    const f = await load();
    await openCatalog(f, [activeOffer, second], [option]);
    const model = f.componentInstance.model;
    const selection = model.selectOffering(second);
    apiRequest('GET', 'academic/offerings/' + second.id + '/lessons').flush({
      data: [],
      page: { next: null },
    });
    await selection;
    const editor = model.beginCatalog('associate');
    apiRequest('GET', 'lessons').flush({ data: [lesson], page: { next: null } });
    apiRequest('GET', 'academic/offerings/' + activeOffer.id + '/lessons').flush({
      data: [resultRow],
      page: { next: null },
    });
    await editor;
    model.lessonId.setValue(lesson.id);
    await stable(f);
    expect(button(f.nativeElement, 'Consultar horários compatíveis')).toBeUndefined();
    const save = model.saveCatalog();
    const write = apiRequest('PUT', 'academic/offerings/' + second.id + '/lessons/' + lesson.id);
    expect(write.request.body).toEqual({ lessonVersion: 2 });
    const updated = { ...second, version: 4 };
    write.flush({ data: updated, meta: { version: 4 } }, { headers: { ETag: '"4"' } });
    await Promise.resolve();
    flushCatalog([shift], [activeOffer, updated], [option]);
    await Promise.resolve();
    apiRequest('GET', 'academic/offerings/' + second.id + '/lessons').flush({
      data: [{ ...resultRow, offeringId: second.id }],
      page: { next: null },
    });
    await save;
    expect(model.offering()?.id).toBe(second.id);
    expect(model.offeringLessons()[0].lessonId).toBe(lesson.id);
    const inspectFirst = model.selectOffering(activeOffer);
    apiRequest('GET', 'academic/offerings/' + activeOffer.id + '/lessons').flush({
      data: [resultRow],
      page: { next: null },
    });
    await inspectFirst;
    expect(model.offeringLessons()[0].lessonId).toBe(lesson.id);
    http.expectNone((request) => request.method === 'POST');
  });

  it('AC-R12-002: a context change cancels the pending write and clears the catalog editor', async () => {
    const f = await load();
    await openCatalog(f);
    const model = f.componentInstance.model;
    await model.beginCatalog('shift');
    model.shiftForm.setValue({ name: 'Novo turno', startMinute: 420, endMinute: 720 });
    const action = model.saveCatalog();
    const post = apiRequest('POST', 'academic/shifts');
    auth.setSession({
      accessToken: 'another-context',
      expiresIn: 900,
      context: { organizationId: shift.id, role: 'teacher' },
    });
    await action;
    expect(post.cancelled).toBeTrue();
    expect(model.catalogOpen()).toBeFalse();
    expect(model.catalogPending()).toBeNull();
    expect(model.shiftForm.controls.name.value).toBe('');
    expect(model.shifts()).toEqual([]);
  });

  it('AC-R12-001/002 REGRESSION: a late rejection keeps a discarded editor closed', async () => {
    const f = await load();
    await openCatalog(f);
    const model = f.componentInstance.model;
    await model.beginCatalog('shift');
    model.shiftForm.setValue({ name: 'Novo turno', startMinute: 420, endMinute: 720 });
    const save = model.saveCatalog();
    const post = apiRequest('POST', 'academic/shifts');
    model.closeCatalogEditor();
    post.flush(error(422, 'VALIDATION_ERROR'), { status: 422, statusText: 'Unprocessable Entity' });
    await save;

    expect(model.catalogPending()).toBeNull();
    expect(model.catalogEditorOpen()).toBeFalse();
    expect(model.shiftForm.controls.name.value).toBe('');
    await stable(f);
    expect(f.nativeElement.textContent).toContain('Cadastro do turno Novo turno — Operação original recusada. Recusa sintética');
  });

  it('AC-R12-002 REGRESSION: forbidden clears the page and cancels an older scoped read', async () => {
    const f = await load([active], [course]);
    await openCatalog(f);
    const model = f.componentInstance.model;
    f.componentInstance.filters.controls.search.setValue('busca anterior');
    await model.beginCatalog('shift');
    model.shiftForm.setValue({ name: 'Novo turno', startMinute: 420, endMinute: 720 });
    const save = model.saveCatalog();
    const read = model.load();
    const subjects = apiRequest('GET', 'subjects');
    const curricula = apiRequest('GET', 'curricula');
    apiRequest('POST', 'academic/shifts').flush(error(403, 'FORBIDDEN'), {
      status: 403,
      statusText: 'Forbidden',
    });
    await save;
    expect(model.subjects()).toEqual([]);
    expect(model.curricula()).toEqual([]);
    expect(model.catalogOpen()).toBeFalse();
    expect(model.catalogEditorOpen()).toBeFalse();
    expect(f.componentInstance.filters.controls.search.value).toBe('');
    expect(subjects.cancelled).toBeTrue();
    expect(curricula.cancelled).toBeTrue();
    if (!subjects.cancelled) subjects.flush({ data: [active], page: { next: null } });
    if (!curricula.cancelled) curricula.flush({ data: [course], page: { next: null } });
    await read;
    expect(model.subjects()).toEqual([]);
  });

  it('AC-R12-010: sends explicit minima for each criteria combination and keeps the history visible', async () => {
    const f = await load();
    await openCatalog(f);
    const model = f.componentInstance.model;
    for (const [requireGrade, requireAttendance] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ]) {
      await model.beginCatalog('policy');
      model.policyForm.setValue({
        requireGrade,
        requireAttendance,
        recoveryMode: 'replace_final',
        minimumGradePercent: '0.00',
        minimumAttendancePercent: '100.00',
      });
      const save = model.saveCatalog();
      const request = apiRequest('POST', 'academic/policies');
      const body = {
        requireGrade,
        requireAttendance,
        recoveryMode: 'replace_final',
        ...(requireGrade ? { minimumGradePercent: '0.00' } : {}),
        ...(requireAttendance ? { minimumAttendancePercent: '100.00' } : {}),
      };
      expect(request.request.body).toEqual(body);
      const { id, version, createdAt } = policy;
      request.flush({ data: { id, version, createdAt, ...body }, meta: { version } }, {
        status: 201,
        statusText: 'Created',
        headers: { ETag: '"2"' },
      });
      await Promise.resolve();
      flushCatalog();
      await save;
      expect(model.catalogState()).toBe('success');
      expect(model.policies()).toEqual([policy]);
      model.closeCatalogEditor();
    }
  });

  it('AC-R12-005: creates a realization using only ready options and sends explicit civil dates', async () => {
    const partner = { ...active, id: policy.id, name: 'Segunda disciplina' };
    const current = { ...course, yearsToComplete: 1, subjectIds: [active.id, partner.id] };
    const readyOption = { ...option, yearsToComplete: 1 };
    const unusedShift = { ...shift, frozen: false };
    const f = await load([active, partner], [current]);
    button(f.nativeElement, 'Consultar configuração').click();
    flushCatalog([unusedShift], [], [readyOption]);
    await stable(f);
    const model = f.componentInstance.model;
    f.componentInstance.runAction('curricula', 'composition', current);
    const original: Structure = {
      id: current.id,
      curriculumId: current.id,
      version: current.version,
      readiness: 'ready',
      missingOrdinals: [],
      shiftId: shift.id,
      policyId: policy.id,
      shiftLocked: false,
      subjects: [
        { subjectId: active.id, ordinal: 1 },
        { subjectId: partner.id, ordinal: 2 },
      ],
    };
    apiRequest('GET', 'curricula/' + current.id).flush(envelope(current));
    apiRequest('GET', 'curricula/' + current.id + '/academic-structure').flush({
      data: original,
      meta: { version: current.version },
    });
    await stable(f);
    expect(model.summaryFor(current)?.shiftLocked).toBeFalse();
    model.closeCatalogEditor();
    await stable(f);
    button(f.nativeElement, 'Criar realização').click();
    await stable(f);
    expect(f.nativeElement.querySelector('#academic-catalog-editor').textContent).toContain(
      'primeiro uso',
    );
    model.offeringForm.setValue({
      curriculumId: option.curriculumId,
      ordinal: 2,
      year: 2027,
      calendarPeriod: 2,
      cohort: 'Turma B',
      startsOn: '2027-08-01',
      endsOn: '2027-12-15',
    });
    const save = model.saveCatalog();
    const request = apiRequest('POST', 'academic/offerings');
    const body = {
      curriculumId: option.curriculumId,
      ordinal: 2,
      calendar: { year: 2027, calendarPeriod: 2 },
      cohort: 'Turma B',
      startsOn: '2027-08-01',
      endsOn: '2027-12-15',
    };
    expect(request.request.body).toEqual(body);
    const created = {
      ...activeOffer,
      ...body,
      calendar: { year: 2027, calendarPeriod: 2 as const },
      id: policy.id,
      version: 1,
    };
    request.flush({ data: created, meta: { version: 1 } }, {
      status: 201,
      statusText: 'Created',
      headers: { ETag: '"1"' },
    });
    await Promise.resolve();
    const updated = { ...current, version: current.version + 1 };
    expect(model.summaryFor(current)).toBeUndefined();
    flushLists([active, partner], [updated]);
    await stable(f);
    flushCatalog([shift], [created], [readyOption]);
    await stable(f);
    apiRequest('GET', 'curricula/' + updated.id).flush(envelope(updated));
    apiRequest('GET', 'curricula/' + updated.id + '/academic-structure').flush({
      data: { ...original, shiftLocked: true, version: updated.version },
      meta: { version: updated.version },
    });
    await save;
    expect(model.offerings()).toEqual([created]);
    expect(model.summaryFor(updated)?.shiftLocked).toBeTrue();
    expect(model.summaryFor(updated)?.policyId).toBe(policy.id);
    expect(model.catalogHasDraft()).toBeFalse();
  });

  it('AC-R12-002 REGRESSION: a confirmed duplicate offering keeps the draft editable', async () => {
    const f = await load();
    await openCatalog(f, [activeOffer], [option]);
    button(f.nativeElement, 'Criar realização').click();
    const model = f.componentInstance.model;
    const draft = {
      curriculumId: option.curriculumId,
      ordinal: activeOffer.ordinal,
      year: activeOffer.calendar.year,
      calendarPeriod: activeOffer.calendar.calendarPeriod,
      cohort: activeOffer.cohort,
      startsOn: activeOffer.startsOn,
      endsOn: activeOffer.endsOn,
    };
    model.offeringForm.setValue(draft);

    const save = model.saveCatalog();
    apiRequest('POST', 'academic/offerings').flush(error(409, 'OFFERING_EXISTS'), {
      status: 409,
      statusText: 'Conflict',
    });
    await save;
    await stable(f);

    const dialog: HTMLElement = f.nativeElement.querySelector('#academic-catalog-editor');
    expect(model.catalogPending()).toBeNull();
    expect(model.offeringForm.getRawValue()).toEqual(draft);
    expect(dialog.textContent).toContain('Recusa sintética');
    expect(button(dialog, 'Salvar')).toBeDefined();
    expect(button(dialog, 'Consultar dados vigentes')).toBeUndefined();
    http.expectNone(() => true);
  });

  it('AC-R12-005: teacher reads only scoped offerings and never issues configuration requests', async () => {
    auth.setSession({
      accessToken: 'synthetic-token',
      expiresIn: 900,
      context: { organizationId: shift.id, role: 'teacher' },
    });
    const f = await load();
    button(f.nativeElement, 'Consultar configuração').click();
    apiRequest('GET', 'academic/offerings').flush({ data: [activeOffer], page: { next: null } });
    await stable(f);
    expect(button(f.nativeElement, 'Criar realização')).toBeUndefined();
    button(f.nativeElement, 'Consultar aulas').click();
    apiRequest('GET', 'academic/offerings/' + activeOffer.id + '/lessons').flush({
      data: [],
      page: { next: null },
    });
    await stable(f);
    expect(button(f.nativeElement, 'Associar aula existente')).toBeUndefined();
    expect(f.nativeElement.textContent).toContain('Turma A');
    http.expectNone((r) => /academic\/(policies|shifts|curriculum-options)/.test(r.url));
  });

  it('AC-R12-004 REGRESSION: rebases the deliberate ordinal change and keeps another manager’s additions', async () => {
    const otherShift = { ...shift, id: policy.id, name: 'Tarde', frozen: false };
    const externalSubject = { ...active, id: activeOffer.id, name: 'Disciplina concorrente' };
    const curriculum = { ...course, subjectIds: [active.id] };
    const initial: Structure = {
      id: course.id,
      curriculumId: course.id,
      version: 5,
      shiftId: shift.id,
      readiness: 'partial',
      missingOrdinals: [2, 3],
      shiftLocked: false,
      subjects: [{ subjectId: active.id, ordinal: 1 }],
    };
    const path = 'curricula/' + course.id + '/academic-structure';
    const f = await load([active, externalSubject], [curriculum]);
    await openCatalog(f);
    const model = f.componentInstance.model;
    const editor = model.beginCatalog('structure', curriculum);
    apiRequest('GET', 'curricula/' + course.id).flush(envelope({ ...curriculum, version: 5 }));
    apiRequest('GET', path).flush({ data: initial, meta: { version: 5 } });
    await editor;
    model.structureForm.controls.subjects.setValue([{ subjectId: active.id, ordinal: 2 }]);
    const save = model.saveCatalog();
    apiRequest('PUT', path).flush(error(409, 'VERSION_CONFLICT'), {
      status: 409,
      statusText: 'Conflict',
    });
    await save;

    const refresh = model.refreshCatalogConflict();
    flushCatalog([shift, otherShift]);
    await Promise.resolve();
    await Promise.resolve();
    const current = { ...curriculum, version: 6, subjectIds: [active.id, externalSubject.id] };
    apiRequest('GET', 'curricula/' + course.id).flush(envelope(current));
    await Promise.resolve();
    apiRequest('GET', path).flush({
      data: {
        ...initial,
        shiftId: otherShift.id,
        version: 6,
        subjects: [...initial.subjects, { subjectId: externalSubject.id, ordinal: 3 }],
      },
      meta: { version: 6 },
    });
    await refresh;
    expect(model.structureForm.controls.shiftId.value).toBe(otherShift.id);
    expect(model.ordinal(active.id)).toBe(2);
    expect(model.ordinal(externalSubject.id)).toBe(3);
    expect(model.catalogHasDraft()).toBeTrue();
    http.expectNone((request) => request.method === 'PUT');
  });

  it('AC-R12-002 REGRESSION: an incomplete successful status keeps the same command available for receipt lookup', async () => {
    const f = await load();
    await openCatalog(f);
    const model = f.componentInstance.model;
    await model.beginCatalog('shift');
    model.shiftForm.setValue({ name: 'Novo turno', startMinute: 420, endMinute: 720 });
    const save = model.saveCatalog();
    const post = apiRequest('POST', 'academic/shifts');
    const key = post.request.headers.get('Idempotency-Key');
    post.flush({ data: { id: shift.id, version: 1 }, meta: { version: 1 } }, {
      status: 201,
      statusText: 'Created',
      headers: { ETag: '"1"' },
    });
    await save;
    expect(model.catalogState()).toBe('unknown');
    expect(model.catalogPending()?.key).toBe(key ?? undefined);
    http.expectNone((request) => request.method !== 'GET');
  });

  it('AC-R12-004: submits the shift form from Salvar and preserves concurrent edits', async () => {
    const f = await load();
    const unused = { ...shift, frozen: false };
    const model = f.componentInstance.model;
    await model.beginCatalog('shift', undefined, unused);
    await stable(f);
    const modal: HTMLElement = f.nativeElement.querySelector('#academic-catalog-editor');
    const path = 'academic/shifts/' + shift.id;
    model.shiftForm.controls.startMinute.setValue(unused.startMinute + 5);
    button(modal, 'Salvar').click();
    const first = apiRequest('PUT', path);
    expect(first.request.headers.get('If-Match')).toBe('"' + unused.version + '"');
    expect(first.request.headers.get('Idempotency-Key')).toBeTruthy();
    first.flush(error(409, 'VERSION_CONFLICT'), { status: 409, statusText: 'Conflict' });
    await stable(f);

    const current = { ...unused, name: 'Nome atualizado', version: unused.version + 1 };
    button(modal, 'Consultar dados vigentes').click();
    flushCatalog([current]);
    await stable(f);
    expect(model.shiftForm.controls.name.value).toBe(current.name);
    expect(model.shiftForm.controls.startMinute.value).toBe(unused.startMinute + 5);
    http.expectNone((request) => request.method === 'PUT');

    button(modal, 'Salvar').click();
    const second = apiRequest('PUT', path);
    const key = second.request.headers.get('Idempotency-Key');
    expect(second.request.headers.get('If-Match')).toBe('"' + current.version + '"');
    expect(second.request.body).toEqual({
      name: current.name,
      startMinute: unused.startMinute + 5,
      endMinute: current.endMinute,
    });
    const saved = { ...current, ...second.request.body, version: current.version + 1 };
    second.flush({ data: { ...saved, id: policy.id }, meta: { version: saved.version } });
    await stable(f);
    expect(model.catalogState()).toBe('unknown');

    const receipt = {
      receiptId: shift.id,
      operationId: 'updateUnusedAcademicShift',
      state: 'committed',
      committedAt: policy.createdAt,
      expiresAt: '2026-11-26T00:00:00Z',
      resourceIds: [shift.id],
      result: { ...saved, id: policy.id },
    };
    let recover = model.recoverCatalog();
    let lookup = apiRequest('GET', 'operation-receipts');
    expect(lookup.request.headers.get('Idempotency-Key')).toBe(key);
    lookup.flush({ data: receipt, meta: { version: 1 } });
    await recover;
    expect(model.catalogState()).toBe('unknown');

    recover = model.recoverCatalog();
    lookup = apiRequest('GET', 'operation-receipts');
    lookup.flush({ data: { ...receipt, result: saved }, meta: { version: 1 } });
    await stable(f);
    apiRequest('GET', 'academic/shifts/' + shift.id).flush({ data: saved, meta: { version: saved.version } });
    await stable(f);
    flushCatalog([saved]);
    await recover;
    expect(model.catalogState()).toBe('success');
    http.expectNone((request) => request.method !== 'GET');
  });

  it('recovers the original composition receipt and publishes only the latest authorized composition', async () => {
    const current = { ...course, subjectIds: [active.id] };
    const f = await load([active, inactive], [current]);
    const model = f.componentInstance.model;
    await openCatalog(f);
    const detail = 'curricula/' + course.id;
    const path = detail + '/academic-structure';
    const base: Structure = {
      id: course.id, curriculumId: course.id, version: course.version, shiftId: shift.id,
      subjects: [{ subjectId: active.id, ordinal: 1 }], readiness: 'partial',
      missingOrdinals: [2], shiftLocked: false,
    };
    const starting = model.beginCatalog('structure', current);
    apiRequest('GET', detail).flush(envelope(current));
    apiRequest('GET', path).flush({ data: base, meta: { version: base.version } });
    await starting;
    const writing = model.saveCatalog();
    apiRequest('PUT', path).error(new ProgressEvent('error'));
    await writing;
    const saved = { ...base, version: base.version + 1 };
    const latest = {
      ...saved, version: saved.version + 1,
      subjects: [{ subjectId: active.id, ordinal: 2 }],
    };
    let recovering = model.recoverCatalog();
    apiRequest('GET', 'operation-receipts').flush({ data: {
      receiptId,
      operationId: 'configureAcademicStructure', state: 'committed',
      committedAt: policy.createdAt, expiresAt: '2026-11-26T00:00:00Z',
      resourceIds: [course.id], result: saved,
    }, meta: { version: 1 } });
    await stable(f);
    apiRequest('GET', detail).flush(envelope({ ...current, version: latest.version }));
    apiRequest('GET', path).flush(error(503, 'INTERNAL_ERROR'), { status: 503, statusText: 'Unavailable' });
    apiRequest('GET', 'academic/curriculum-options').flush({ data: [], page: { next: null } });
    await recovering;
    expect(model.catalogMessage()).toContain('Operação confirmada');
    expect(model.catalogRefreshPending()).toBeTrue();
    expect(model.structure()).toEqual(base);
    recovering = model.recoverCatalog();
    http.expectNone(req => req.url.endsWith('/operation-receipts'));
    apiRequest('GET', detail).flush(envelope({ ...current, version: latest.version }));
    apiRequest('GET', path).flush({ data: latest, meta: { version: latest.version } });
    apiRequest('GET', 'academic/curriculum-options').flush({ data: [option], page: { next: null } });
    await recovering;
    expect(model.structure()).toEqual(latest);
    expect(model.structureForm.controls.subjects.value).toEqual(latest.subjects);
    expect(model.readyCurricula()).toEqual([option]);
    expect(model.catalogPending()).toBeNull();
  });

  it('clears a pending composition when the reopened editor loses access to the curriculum', async () => {
    const current = { ...course, subjectIds: [active.id] };
    const f = await load([active, inactive], [current]);
    const root = f.nativeElement as HTMLElement;
    const model = f.componentInstance.model;
    await openCatalog(f);
    const detail = 'curricula/' + course.id;
    const path = detail + '/academic-structure';
    const base: Structure = {
      id: course.id, curriculumId: course.id, version: course.version, shiftId: shift.id,
      subjects: [{ subjectId: active.id, ordinal: 1 }], readiness: 'partial',
      missingOrdinals: [2], shiftLocked: false,
    };
    const openEditor = () => {
      root.querySelector<HTMLButtonElement>('[aria-label="Currículos: registros"] .action-trigger')!.click();
      f.detectChanges();
      const action = button(root, 'Períodos e turno');
      expect(action.disabled).toBeFalse();
      action.click();
    };
    openEditor();
    apiRequest('GET', detail).flush(envelope(current));
    apiRequest('GET', path).flush({ data: base, meta: { version: base.version } });
    await stable(f);
    const writing = model.saveCatalog();
    const delayedWrite = apiRequest('PUT', path);
    model.closeCatalogEditor();
    await stable(f);
    openEditor();
    const detailRead = apiRequest('GET', detail);
    apiRequest('GET', path).flush(error(404, 'NOT_FOUND'), { status: 404, statusText: 'Not Found' });
    await stable(f);
    expect(detailRead.cancelled).toBeTrue();
    expect(model.catalogPending()).toBeNull();
    expect(model.catalogEditorOpen()).toBeFalse();
    expect(root.textContent).not.toContain('Consultar recibo');

    const saved = { ...base, version: base.version + 1 };
    delayedWrite.flush({ data: saved, meta: { version: saved.version } });
    await writing;
    await stable(f);
    expect(model.curricula()).toEqual([]);
    expect(model.catalogMessage()).toBe('');
  });

  it('FEAT-020 AC-001: drops a revoked curriculum and ignores older catalog and list responses', async () => {
    const f = await load();
    await openCatalog(f, [activeOffer], [option]);
    const model = f.componentInstance.model;
    const root: HTMLElement = f.nativeElement;
    const opening = model.beginCatalog('structure', course);
    const path = 'curricula/' + course.id + '/academic-structure';
    const original: Structure = {
      id: course.id,
      curriculumId: course.id,
      version: course.version,
      readiness: 'partial',
      missingOrdinals: [2],
      shiftId: shift.id,
      shiftLocked: false,
      subjects: [],
    };
    apiRequest('GET', 'curricula/' + course.id).flush(envelope(course));
    apiRequest('GET', path).flush({ data: original, meta: { version: course.version } });
    await opening;
    model.closeCatalogEditor();
    expect(model.summaryFor(course)).toEqual(original);
    const oldList = model.load();
    const oldCatalog = model.loadCatalog();
    const revoked = model.beginCatalog('structure', course);
    apiRequest('GET', 'curricula/' + course.id).flush(envelope(course));
    apiRequest('GET', path).flush(error(404, 'NOT_FOUND'), {
      status: 404,
      statusText: 'Not Found',
    });
    await revoked;
    flushLists();
    flushCatalog([shift], [activeOffer], [option]);
    await Promise.all([oldList, oldCatalog]);
    await stable(f);
    expect(model.summaryFor(course)).toBeUndefined();
    expect(model.readyCurricula()).toEqual([]);
    expect(model.offerings()).toEqual([]);
    expect(root.querySelector('#academic-catalog-editor')).toBeNull();
    expect(root.querySelector('[aria-label="Currículos: registros"]')).toBeNull();
    expect(root.textContent).toContain('O currículo está indisponível no contexto atual.');
    expect(model.loading() || model.catalogLoading()).toBeFalse();
  });

  it('removes a previously visible composition when its current summary read returns 404', async () => {
    const structure: Structure = {
      id: course.id, curriculumId: course.id, version: course.version, shiftId: shift.id,
      subjects: [{ subjectId: active.id, ordinal: 1 }], readiness: 'partial',
      missingOrdinals: [2], shiftLocked: true,
    };
    const f = await load([active, inactive], [course], structure);
    const model = f.componentInstance.model;
    expect(model.summaryFor(course)).toEqual(structure);

    const refreshing = model.load();
    flushLists();
    await refreshing;
    await stable(f);

    expect(model.curricula()).toContain(course);
    expect(model.summaryFor(course)).toBeUndefined();
    expect(f.nativeElement.textContent).not.toContain('Turno e faixa protegidos');
  });

  it('AC-R12-002 REGRESSION: hides a stale offering after a scoped read returns not found', async () => {
    const f = await load();
    await openCatalog(f, [activeOffer]);
    const model = f.componentInstance.model;
    const read = model.selectOffering(activeOffer);
    expect(model.offering()).toBeNull();
    apiRequest('GET', 'academic/offerings/' + activeOffer.id + '/lessons').flush(
      error(404, 'NOT_FOUND'),
      { status: 404, statusText: 'Not Found' },
    );
    await read;
    expect(model.offering()).toBeNull();
    expect(model.offerings()).toEqual([]);
  });
});
