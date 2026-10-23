import { TestBed, ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of, Subject as Stream, throwError } from 'rxjs';
import { HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { routes } from '../../app.routes';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { AcademicStructureComponent } from './academic-structure.component';
import { AcademicApi, Subject, Curriculum, Envelope, RecordData, Kind } from './academic-api.service';
import { Router } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
const subject: Subject = { id: 's', name: 'Matemática', description: 'Descrição', state: 'active', version: 1 };
const historical: Subject = { ...subject, id: 'h', name: 'Histórica', state: 'inactive' };
const curriculum: Curriculum = { id: 'c', name: 'Currículo', yearsToComplete: 2, subjectIds: ['h'], state: 'active', version: 1 };
const envelope = (data: RecordData): Envelope<RecordData> => ({ data, meta: { version: data.version } });
const failure = (status: number) => throwError(() => new HttpErrorResponse({ status }));
describe('FEAT-004 academic interface', () => {
    let fixture: ComponentFixture<AcademicStructureComponent>, component: AcademicStructureComponent, api: jasmine.SpyObj<AcademicApi>, changes: Stream<void>, context: ReturnType<typeof signal<{
        organizationId: string;
        role: string;
    }>>;
    beforeEach(async () => {
        changes = new Stream<void>();
        context = signal({ organizationId: 'A', role: 'master' });
        api = jasmine.createSpyObj<AcademicApi>('api', ['all', 'get', 'create', 'patch', 'deactivate', 'relation']);
        api.all.and.callFake(<T extends RecordData>(kind: Kind) => of((kind === 'subjects' ? [subject, historical] : [curriculum]) as T[]));
        api.get.and.callFake((kind) => of(envelope(kind === 'subjects' ? subject : curriculum)));
        api.create.and.returnValue(of(envelope(subject)));
        api.patch.and.returnValue(of(envelope({ ...subject, name: 'Novo', version: 2 })));
        api.deactivate.and.returnValue(of(undefined));
        api.relation.and.returnValue(of(undefined));
        await TestBed.configureTestingModule({ imports: [AcademicStructureComponent], providers: [{ provide: AcademicApi, useValue: api }, { provide: AuthService, useValue: { context, contextChanged: changes, logout: () => { changes.next(); return of(true); } } }, { provide: Router, useValue: { navigate: jasmine.createSpy().and.resolveTo(true) } }] }).compileComponents();
        fixture = TestBed.createComponent(AcademicStructureComponent);
        component = fixture.componentInstance;
    });
    const form = () => ({ reportValidity: () => true }) as HTMLFormElement;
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
        component.draft.name = 'Matemática';
        await component.submit(form());
        expect(component.state()).toBe('success');
        expect(component.open()).toBeTrue();
        await component.submit(form());
        expect(api.create).toHaveBeenCalledTimes(1);
        component.close();
        expect(component.draft.name).toBe('');
        await component.begin('subjects', 'create');
        expect(component.draft.name).toBe('');
    });
    it('AC-FR-006-01: PATCH contains only changed fields and uses current version', async () => {
        await component.begin('subjects', 'edit', subject);
        component.draft.description = 'Alterada';
        await component.submit(form());
        expect(api.patch).toHaveBeenCalledOnceWith('subjects', 's', { description: 'Alterada' }, 1);
    });
    it('AC-FR-006-01: confirmed domain rejection preserves draft and allows correction', async () => {
        api.create.and.returnValue(failure(422));
        await component.begin('subjects', 'create');
        component.draft.name = 'Rascunho';
        await component.submit(form());
        expect(component.state()).toBe('ready');
        expect(component.draft.name).toBe('Rascunho');
        expect(component.open()).toBeTrue();
        expect(component.pending()).toBeNull();
    });
    it('AC-FR-006-02/03 / D034: inactive historical relations stay identifiable and removable; new inactive relations forbidden', async () => {
        await component.load();
        await component.begin('curricula', 'relations', curriculum);
        expect(component.relations()).toEqual(['h']);
        expect(component.subject('h')?.state).toBe('inactive');
        expect(component.activeSubjects().map(x => x.id)).toEqual(['s']);
        await component.relation('h', true);
        expect(api.relation).not.toHaveBeenCalled();
        api.get.and.returnValue(of(envelope({ ...curriculum, subjectIds: [], state: 'inactive', version: 2 })));
        component.record = { ...curriculum, state: 'inactive' };
        await component.relation('s', true);
        expect(api.relation).not.toHaveBeenCalled();
        await component.relation('h', false);
        expect(api.relation).toHaveBeenCalledOnceWith('c', 'h', false, 1);
        expect(component.state()).toBe('success');
    });
    it('AC-FR-006-01 / D046: unknown POST never infers success from an identical preexisting record; explicit retry preserves key', async () => {
        api.create.and.returnValues(failure(0), of(envelope(subject)));
        await component.begin('subjects', 'create');
        component.draft.name = subject.name;
        component.draft.description = subject.description;
        await component.submit(form());
        const key = api.create.calls.first().args[2];
        expect(component.state()).toBe('unknown');
        component.close();
        expect(component.pending()).not.toBeNull();
        component.resume();
        await component.submit(form());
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
        component.draft.name = 'Nova';
        await component.submit(form());
        api.all.and.returnValue(failure(403));
        await component.check();
        expect(component.state()).toBe('unknown');
        component.review();
        await component.submit(form());
        expect(api.create).toHaveBeenCalledTimes(1);
    });
    it('AC-FR-006-02/03 REGRESSION: confirmed relation followed by denied read remains unknown until consultation', async () => {
        await component.load();
        await component.begin('curricula', 'relations', curriculum);
        api.get.and.returnValue(failure(403));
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
        component.draft.name = 'Rascunho';
        await component.submit(form());
        expect(component.state()).toBe('conflict');
        api.get.and.returnValue(of(envelope({ ...subject, name: 'Outro gestor', version: 3 })));
        await component.check();
        expect(component.state()).toBe('verified');
        expect(api.patch).toHaveBeenCalledTimes(1);
        component.review();
        expect(component.record?.version).toBe(3);
        expect(component.draft.name).toBe('Rascunho');
        expect(component.state()).toBe('ready');
    });
    it('AC-FR-006-01 / D046: context expiration clears drafts and ignores delayed writes/reads', async () => {
        const delayed = new Stream<Envelope<RecordData>>();
        api.create.and.returnValue(delayed);
        await component.begin('subjects', 'create');
        component.draft.name = 'Sensível';
        const pending = component.submit(form());
        changes.next();
        delayed.next(envelope(subject));
        delayed.complete();
        await pending;
        expect(component.open()).toBeFalse();
        expect(component.pending()).toBeNull();
        expect(component.draft.name).toBe('');
        expect(component.subjects()).toEqual([]);
        expect(component.message()).toBe('');
    });
    it('AC-FR-006-01 / D046: explicit context control clears pending operation and draft', async () => { api.create.and.returnValue(failure(0)); await component.begin('subjects', 'create'); component.draft.name = 'Pendente'; await component.submit(form()); component.changeContext(); expect(component.pending()).toBeNull(); expect(component.open()).toBeFalse(); expect(component.draft.name).toBe(''); expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/login'], { replaceUrl: true }); });
    it('AC-FR-006-01 / D046: browser modal contains Tab, Escape closes and restores opener', async () => {
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        const opener = Array.from(fixture.nativeElement.querySelectorAll('button')).find((b) => (b as HTMLButtonElement).textContent?.trim() === 'Criar disciplina') as HTMLButtonElement;
        opener.focus();
        opener.click();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        const dialog = fixture.nativeElement.querySelector('[role=dialog]') as HTMLElement;
        expect(dialog).not.toBeNull();
        expect(document.activeElement).toBe(dialog.querySelector('input[name="name"]'));
        const buttons = dialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        const last = buttons[buttons.length - 1];
        last.focus();
        last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(buttons[0]);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[role=dialog]')).toBeNull();
        expect(document.activeElement).toBe(opener);
    });
});

// Integrates the rendered component, forms, router, session, interceptors and API service.
// Only the external HTTP API is simulated; browser keyboard defaults are not synthesized.
describe('FEAT-004 PRD/REGRESSION canonical HTTP and listing actions integration', () => {
  const origin = 'http://academic-api.test';
  const active: Subject = { ...subject, id: '11111111-1111-4111-8111-111111111111' };
  const inactive: Subject = { ...historical, id: '22222222-2222-4222-8222-222222222222' };
  const course: Curriculum = { ...curriculum, id: '33333333-3333-4333-8333-333333333333', subjectIds: [inactive.id] };
  let http: HttpTestingController, auth: AuthService;
  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [AcademicStructureComponent], providers: [
      provideRouter(routes), provideHttpClient(withInterceptors([apiErrorInterceptor, authInterceptor])),
      provideHttpClientTesting(), { provide: API_BASE_URL, useValue: origin },
    ] }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    auth.setSession({ accessToken: 'synthetic-token', expiresIn: 900, context: { organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'master' } });
  });
  afterEach(() => http.verify());
  async function stable(f: ComponentFixture<AcademicStructureComponent>) { await f.whenStable(); f.detectChanges(); }
  function flushLists(subjects = [active, inactive], curricula = [course]) {
    for (const [path, data] of [['subjects', subjects], ['curricula', curricula]] as const) {
      const req = http.expectOne(r => r.url === origin + '/api/v1/' + path);
      expect(req.request.method).toBe('GET');
      expect(req.request.headers.get('Authorization')).toBe('Bearer synthetic-token');
      expect(req.request.params.get('page[size]')).toBe('100');
      req.flush({ data, page: { next: null } });
    }
  }
  async function load(subjects = [active, inactive], curricula = [course]) {
    const f = TestBed.createComponent(AcademicStructureComponent); f.detectChanges();
    flushLists(subjects, curricula); await stable(f); return f;
  }
  function error(status: number, code: string) { return { error: { code, message: 'Recusa sintética', requestId: '44444444-4444-4444-8444-444444444444' } }; }
  function button(root: HTMLElement, text: string) { return [...root.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === text)!; }
  async function begin(f: ComponentFixture<AcademicStructureComponent>, kind: Kind, mode: 'edit' | 'relations' | 'deactivate', data: RecordData) {
    const pending = f.componentInstance.begin(kind, mode, data); f.detectChanges();
    const req = http.expectOne(origin + '/api/v1/' + kind + '/' + data.id);
    expect(req.request.method).toBe('GET'); req.flush(envelope(data));
    await pending; await stable(f);
  }
  it('AC-FR-006-01 listing-actions: several actions use one disclosure, one uses a neutral button, read-only roles have none', async () => {
    const f = await load();
    const rows: HTMLElement[] = [...f.nativeElement.querySelectorAll('.item')];
    expect(rows[0].querySelectorAll('.actions-trigger').length).toBe(1);
    expect(rows[0].querySelectorAll('.row > button').length).toBe(1);
    expect(rows[1].querySelectorAll('button').length).toBe(1);
    expect(rows[1].querySelector('button')?.textContent).toContain('Editar');
    expect(rows[1].querySelector('.primary')).toBeNull();
    expect(rows[2].querySelectorAll('.actions-trigger').length).toBe(1);
    expect(button(f.nativeElement, 'Criar disciplina').classList).toContain('primary');
    for (const role of ['teacher', 'student', 'worker'] as const) {
      auth.setSession({ accessToken: 'synthetic-token', expiresIn: 900, context: { organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role } });
      f.componentInstance.subjects.set([active]); f.componentInstance.curricula.set([course]); f.detectChanges();
      expect(f.nativeElement.querySelectorAll('.item button').length).toBe(0);
      expect(f.nativeElement.querySelector('.list-head .primary')).toBeNull();
      await f.componentInstance.begin('subjects', 'create');
      http.expectNone(r => r.method !== 'GET');
    }
  });
  it('AC-FR-006-01 listing-actions/D046: menu keyboard, partial edit and explicit close return focus to the trigger', async () => {
    const f = await load();
    const trigger = f.nativeElement.querySelector('.actions-trigger') as HTMLButtonElement;
    expect(trigger.getAttribute('aria-label')).toContain(active.name);
    expect(trigger.getAttribute('aria-label')).toContain(active.id);
    trigger.focus(); trigger.click(); await stable(f);
    const menu = f.nativeElement.querySelector('[popover]') as HTMLElement;
    expect(menu.matches(':popover-open')).toBeTrue();
    const options = [...menu.querySelectorAll<HTMLButtonElement>('button')];
    options[0].focus();
    options[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(options[1]);
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(menu.matches(':popover-open')).toBeFalse(); expect(document.activeElement).toBe(trigger);
    trigger.click(); options[0].click(); f.detectChanges();
    http.expectOne(origin + '/api/v1/subjects/' + active.id).flush(envelope(active)); await stable(f);
    const description = f.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    description.value = 'Revisada'; description.dispatchEvent(new Event('input')); f.detectChanges();
    button(f.nativeElement, 'Salvar alterações').click();
    const req = http.expectOne(origin + '/api/v1/subjects/' + active.id);
    expect(req.request.method).toBe('PATCH'); expect(req.request.headers.get('If-Match')).toBe('"1"');
    expect(req.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(req.request.body).toEqual({ description: 'Revisada' });
    const updated = { ...active, description: 'Revisada', version: 2 }; req.flush(envelope(updated));
    await stable(f); flushLists([updated, inactive]); await stable(f);
    expect(f.componentInstance.open()).toBeTrue(); expect(f.componentInstance.state()).toBe('success');
    button(f.nativeElement.querySelector('[role=dialog]'), 'Fechar').click(); await stable(f);
    expect(document.activeElement).toBe(trigger);
  });
  it('AC-FR-006-01 D046: deactivation requires a named confirmation, preserves history and keeps feedback open', async () => {
    const f = await load(); await begin(f, 'subjects', 'deactivate', active);
    const dialog: HTMLElement = f.nativeElement.querySelector('[role=dialog]');
    expect(dialog.textContent).toContain(active.name); expect(dialog.textContent).toContain(active.id);
    expect(document.activeElement?.textContent).toContain('Cancelar');
    button(dialog, 'Confirmar desativação').click();
    const req = http.expectOne(origin + '/api/v1/subjects/' + active.id);
    expect(req.request.method).toBe('DELETE'); expect(req.request.headers.get('If-Match')).toBe('"1"');
    req.flush(null, { status: 204, statusText: 'No Content' }); await stable(f);
    const updated = { ...active, state: 'inactive' as const, version: 2 };
    http.expectOne(origin + '/api/v1/subjects/' + active.id).flush(envelope(updated));
    await stable(f); flushLists([updated, inactive]); await stable(f);
    expect(f.componentInstance.state()).toBe('success'); expect(f.componentInstance.open()).toBeTrue();
    expect(f.componentInstance.curricula()[0].subjectIds).toEqual(course.subjectIds);
  });
  it('AC-FR-006-01/02 D034: paginated active selector and curriculum creation preserve IDs and modal feedback', async () => {
    const f = TestBed.createComponent(AcademicStructureComponent); f.detectChanges();
    http.expectOne(r => r.url.endsWith('/subjects')).flush({ data: [inactive], page: { next: 'opaque+/=' } });
    const next = http.expectOne(r => r.params.get('page[after]') === 'opaque+/=');
    next.flush({ data: [active], page: { next: null } });
    http.expectOne(r => r.url.endsWith('/curricula')).flush({ data: [], page: { next: null } }); await stable(f);
    button(f.nativeElement, 'Criar currículo').click(); await stable(f);
    expect(f.nativeElement.querySelectorAll('.options input').length).toBe(1);
    const name = f.nativeElement.querySelector('input[name=name]') as HTMLInputElement;
    name.value = 'Curso novo'; name.dispatchEvent(new Event('input'));
    (f.nativeElement.querySelector('.options input') as HTMLInputElement).click(); await stable(f);
    button(f.nativeElement.querySelector('[role=dialog]'), 'Criar').click();
    const req = http.expectOne(origin + '/api/v1/curricula'); expect(req.request.method).toBe('POST');
    expect(req.request.headers.get('Idempotency-Key')?.length).toBe(36);
    expect(req.request.body).toEqual({ name: 'Curso novo', yearsToComplete: 1, subjectIds: [active.id] });
    const created = { ...course, name: 'Curso novo', yearsToComplete: 1, subjectIds: [active.id] }; req.flush(envelope(created), { status: 201, statusText: 'Created' });
    await stable(f); flushLists([active, inactive], [created]); await stable(f);
    expect(f.componentInstance.state()).toBe('success'); expect(f.nativeElement.querySelector('[role=dialog]')).not.toBeNull();
    button(f.nativeElement.querySelector('[role=dialog]'), 'Criar').click(); http.expectNone(r => r.method === 'POST');
  });
  it('AC-FR-006-02/03 D034: remove an inactive historical edge and add only active references with fresh version', async () => {
    const f = await load(); await begin(f, 'curricula', 'relations', course);
    expect(f.nativeElement.querySelector('[role=dialog]').textContent).toContain('Inativa · relação preservada');
    const pending = f.componentInstance.relation(inactive.id, false);
    const req = http.expectOne(origin + '/api/v1/curricula/' + course.id + '/subjects/' + inactive.id);
    expect(req.request.method).toBe('DELETE'); expect(req.request.headers.get('If-Match')).toBe('"1"');
    req.flush(null, { status: 204, statusText: 'No Content' }); await stable(f);
    const removed = { ...course, subjectIds: [], version: 2 };
    http.expectOne(origin + '/api/v1/curricula/' + course.id).flush(envelope(removed)); await stable(f);
    flushLists([active, inactive], [removed]); await pending; await stable(f);
    f.componentInstance.close(); await stable(f); await begin(f, 'curricula', 'relations', removed);
    await f.componentInstance.relation(inactive.id, true); http.expectNone(r => r.method === 'PUT');
    const add = f.componentInstance.relation(active.id, true);
    const put = http.expectOne(origin + '/api/v1/curricula/' + course.id + '/subjects/' + active.id);
    expect(put.request.method).toBe('PUT'); expect(put.request.headers.get('If-Match')).toBe('"2"'); expect(put.request.body).toEqual({});
    put.flush(null, { status: 204, statusText: 'No Content' }); await stable(f);
    const added = { ...removed, subjectIds: [active.id], version: 3 };
    http.expectOne(origin + '/api/v1/curricula/' + course.id).flush(envelope(added)); await stable(f);
    flushLists([active, inactive], [added]); await add; await stable(f); expect(f.componentInstance.state()).toBe('success');
  });
  it('AC-FR-006-01 D046: unknown create requires consultation and explicit retry with its original key', async () => {
    const f = await load(); await f.componentInstance.begin('subjects', 'create');
    f.componentInstance.draft = { name: active.name, description: active.description, yearsToComplete: 1 };
    const pending = f.componentInstance.submit(document.createElement('form'));
    const first = http.expectOne(origin + '/api/v1/subjects'); const key = first.request.headers.get('Idempotency-Key');
    first.flush(error(500, 'INTERNAL_ERROR'), { status: 500, statusText: 'Internal Server Error' }); await pending;
    expect(f.componentInstance.state()).toBe('unknown');
    await f.componentInstance.submit(document.createElement('form')); http.expectNone(r => r.method === 'POST');
    const check = f.componentInstance.check();
    http.expectOne(r => r.url.endsWith('/subjects')).flush({ data: [active], page: { next: null } });
    await stable(f); flushLists(); await check;
    expect(f.componentInstance.state()).toBe('verified');
    f.componentInstance.review(); const retry = http.expectOne(origin + '/api/v1/subjects');
    expect(retry.request.headers.get('Idempotency-Key')).toBe(key); expect(retry.request.body).toEqual(first.request.body);
    retry.flush(envelope(active), { status: 201, statusText: 'Created' }); await stable(f); flushLists(); await stable(f);
    expect(f.componentInstance.state()).toBe('success');
  });
  it('AC-FR-006-01 D046: conflict queries current curriculum before explicit review and resubmits only changed fields', async () => {
    const f = await load(); await begin(f, 'curricula', 'edit', course); f.componentInstance.draft.name = 'Revisão';
    const pending = f.componentInstance.submit(document.createElement('form'));
    const req = http.expectOne(origin + '/api/v1/curricula/' + course.id);
    expect(req.request.body).toEqual({ name: 'Revisão' }); expect(req.request.headers.get('If-Match')).toBe('"1"');
    req.flush(error(409, 'VERSION_CONFLICT'), { status: 409, statusText: 'Conflict' }); await pending;
    expect(f.componentInstance.state()).toBe('conflict');
    const current = { ...course, version: 4 }; const check = f.componentInstance.check();
    http.expectOne(origin + '/api/v1/curricula/' + course.id).flush(envelope(current)); await stable(f);
    flushLists([active, inactive], [current]); await check; f.componentInstance.review();
    expect(f.componentInstance.draft.name).toBe('Revisão');
    const save = f.componentInstance.submit(document.createElement('form'));
    const retry = http.expectOne(origin + '/api/v1/curricula/' + course.id);
    expect(retry.request.headers.get('If-Match')).toBe('"4"'); expect(retry.request.body).toEqual({ name: 'Revisão' });
    retry.flush(error(422, 'DOMAIN_REJECTION'), { status: 422, statusText: 'Unprocessable Entity' }); await save;
    expect(f.componentInstance.state()).toBe('ready'); expect(f.componentInstance.draft.name).toBe('Revisão');
    expect(f.componentInstance.open()).toBeTrue();
  });
  it('AC-FR-006-01/03 D034: deactivating a curriculum preserves its historical edges and permits removal without reactivation', async () => {
    const f = await load(); await begin(f, 'curricula', 'deactivate', course);
    button(f.nativeElement.querySelector('[role=dialog]'), 'Confirmar desativação').click();
    const req = http.expectOne(origin + '/api/v1/curricula/' + course.id);
    expect(req.request.method).toBe('DELETE'); expect(req.request.headers.get('If-Match')).toBe('"1"');
    req.flush(null, { status: 204, statusText: 'No Content' }); await stable(f);
    const deactivated = { ...course, state: 'inactive' as const, version: 2 };
    http.expectOne(origin + '/api/v1/curricula/' + course.id).flush(envelope(deactivated)); await stable(f);
    flushLists([active, inactive], [deactivated]); await stable(f);
    expect(f.componentInstance.curricula()[0].subjectIds).toEqual([inactive.id]);
    f.componentInstance.close(); await stable(f); await begin(f, 'curricula', 'relations', deactivated);
    expect(f.nativeElement.querySelector('[role=dialog] select')).toBeNull();
    const removal = f.componentInstance.relation(inactive.id, false);
    const del = http.expectOne(origin + '/api/v1/curricula/' + course.id + '/subjects/' + inactive.id);
    expect(del.request.method).toBe('DELETE'); expect(del.request.headers.get('If-Match')).toBe('"2"');
    del.flush(null, { status: 204, statusText: 'No Content' }); await stable(f);
    const removed = { ...deactivated, subjectIds: [], version: 3 };
    http.expectOne(origin + '/api/v1/curricula/' + course.id).flush(envelope(removed)); await stable(f);
    flushLists([active, inactive], [removed]); await removal; await stable(f);
    expect(f.componentInstance.record?.state).toBe('inactive');
    expect(f.componentInstance.subjects()).toEqual([active, inactive]);
  });
  it('AC-FR-006-01 D046 REGRESSION: closing an initial read releases the next modal and ignores its late response or error', async () => {
    for (const fail of [false, true]) {
      const f = await load();
      const pending = f.componentInstance.begin('subjects', 'edit', active); f.detectChanges();
      const read = http.expectOne(origin + '/api/v1/subjects/' + active.id);
      f.componentInstance.close(); await stable(f);
      expect(f.componentInstance.modalLoading()).toBeFalse();
      await f.componentInstance.begin('curricula', 'create');
      f.componentInstance.draft.name = 'Novo rascunho'; await stable(f);
      if (fail) read.flush(error(404, 'NOT_FOUND'), { status: 404, statusText: 'Not Found' });
      else read.flush(envelope(active));
      await pending; await stable(f);
      expect(f.componentInstance.open()).toBeTrue();
      expect(f.componentInstance.kind).toBe('curricula');
      expect(f.componentInstance.mode).toBe('create');
      expect(f.componentInstance.record).toBeNull();
      expect(f.componentInstance.draft.name).toBe('Novo rascunho');
      expect(f.componentInstance.selected).toEqual([]);
      expect(f.componentInstance.message()).toBe('');
      expect(f.componentInstance.state()).toBe('ready');
      f.destroy();
    }
  });
  it('AC-FR-006-01 D046: expiration cancels a pending read, closes menus/modal and clears sensitive context', async () => {
    const f = await load();
    const trigger = f.nativeElement.querySelector('.actions-trigger') as HTMLButtonElement; trigger.click(); await stable(f);
    const pending = f.componentInstance.begin('subjects', 'edit', active);
    const read = http.expectOne(origin + '/api/v1/subjects/' + active.id);
    auth.expire(); await pending; await stable(f);
    expect(read.cancelled).toBeTrue(); expect(f.componentInstance.subjects()).toEqual([]);
    expect(f.componentInstance.open()).toBeFalse(); expect(f.componentInstance.draft.name).toBe('');
    expect(f.nativeElement.querySelector('[popover]:popover-open')).toBeNull();
  });
});
