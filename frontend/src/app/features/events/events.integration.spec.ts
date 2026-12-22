import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  TestRequest,
} from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { EventsComponent } from './events.component';
import { weekday } from './events-api.service';
import { AuthService } from '../../core/services/auth.service';
import {
  clearBrowserSessionFixture,
  synchronousSessionLocks,
} from '../../core/services/session-lock.testing';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { baseUrlInterceptor } from '../../core/interceptors/base-url.interceptor';
import { routes } from '../../app.routes';
import { Role } from '../../domain/users/role.type';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ownId = id(90);
const event = (n = 1, creatorId = ownId, displayName: string | null = 'Ana Martins') => ({
  id: id(n),
  creatorId,
  creator: { id: creatorId, displayName },
  name: `Mostra ${n}`,
  occurredOn: '2099-12-01',
  weekday: weekday('2099-12-01'),
  startTime: '10:00',
  type: 'Encontro',
  place: 'Sala A',
  version: 1,
  state: 'active',
});
const page = (data = [event()], next: string | null = null) => ({ data, page: { next } });
const envelope = (data = event()) => ({ data, meta: { version: data.version } });

describe('FEAT-009 integration: real component, services, session and HTTP', () => {
  let http: HttpTestingController, auth: AuthService, token: string;
  let sessionEmail: string, sessionPerson: string;
  beforeEach(async () => {
    clearBrowserSessionFixture('');
    await TestBed.configureTestingModule({
      imports: [EventsComponent],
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
    role: Role = 'master',
    organizationId = id(99),
    email = 'own@events.test',
    personId = ownId,
  ) {
    sessionEmail = email;
    sessionPerson = personId;
    token = 'synthetic.' + btoa(JSON.stringify({ email })) + '.signature';
    auth.setSession({ accessToken: token, expiresIn: 900, context: { organizationId, role } });
  }
  async function stable(f: ComponentFixture<EventsComponent>) {
    await f.whenStable();
    await new Promise<void>((resolve) => setTimeout(resolve));
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
  }
  function request(method = 'GET', path = '/api/v1/events'): TestRequest {
    const r = http.expectOne((q) => q.url === path && q.method === method);
    expect(r.request.headers.get('Authorization')).toBe('Bearer ' + token);
    expect(r.request.withCredentials).toBeFalse();
    return r;
  }
  function memberships() {
    const r = request('GET', '/api/v1/memberships');
    expect(r.request.params.keys()).toEqual(['page[size]']);
    expect(r.request.params.get('page[size]')).toBe('100');
    r.flush({
      data: [
        {
          id: id(91),
          personId: sessionPerson,
          person: { id: sessionPerson, displayName: 'Ana Martins' },
          email: sessionEmail,
          role: auth.context()!.role,
          state: 'active',
          version: 1,
          effectiveAt: '2026-10-01T03:00:00.000Z',
          endedAt: null,
        },
      ],
      page: { next: null },
    });
  }
  async function create(data = [event()], next: string | null = null) {
    const f = TestBed.createComponent(EventsComponent);
    f.detectChanges();
    const r = request();
    expect(r.request.params.keys()).toEqual(['page[size]']);
    expect(r.request.params.get('page[size]')).toBe('25');
    memberships();
    r.flush(page(data, next));
    const directory = http.match((q) => q.url === '/api/v1/people');
    directory.forEach((r) => r.flush({ data: [], page: { next: null } }));
    await stable(f);
    return { f, directory };
  }
  function button(f: ComponentFixture<EventsComponent>, label: string) {
    return [...(f.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === label,
    )!;
  }
  // REGRESSION FR-015: consume the authorized creator projection instead of joining a directory.
  it('AC-FR-015-03/04/05 all roles read names/nulls/homonyms as text without people requests', async () => {
    for (const role of ['master', 'administrator', 'teacher', 'student', 'worker'] as const) {
      session(role);
      const long = '<script> & D’Ávila ' + 'Nome'.repeat(45);
      const { f, directory } = await create([
        event(1),
        event(2, id(92)),
        event(3, id(93), null),
        event(4, id(94), long),
      ]);
      expect(directory).toHaveSize(0);
      const root = f.nativeElement as HTMLElement;
      expect(root.textContent).toContain('Ana Martins');
      expect(root.textContent).toContain('Nome indisponível');
      expect(root.textContent).toContain(long);
      expect(root.querySelector('script')).toBeNull();
      expect(root.textContent).toContain(id(92));
      f.destroy();
    }
  });
  it('AC-FR-015-01/04 rejects mismatched/missing/private creator fields', async () => {
    for (const creator of [
      undefined,
      { id: id(92), displayName: 'Outra pessoa' },
      { id: ownId },
      { id: ownId, displayName: '' },
      { id: ownId, displayName: 'Ana', email: 'private@test' },
    ]) {
      const { f } = await create([{ ...event(), creator } as ReturnType<typeof event>]);
      expect(f.componentInstance.rows()).toEqual([]);
      expect(f.componentInstance.state()).not.toBe('empty');
      expect(f.componentInstance.state()).not.toBe('result');
      f.destroy();
    }
  });
  it('AC-FR-013-02 groups only management actions and keeps event-name details available to readers', async () => {
    const { f } = await create();
    expect(f.nativeElement.querySelector('[aria-haspopup="menu"]')).not.toBeNull();
    expect(button(f, 'Editar')?.closest('[popover]')).not.toBeNull();
    expect(f.nativeElement.querySelectorAll('[role=menuitem]')).toHaveSize(2);
    expect(button(f, 'Ver detalhes')).toBeUndefined();
    f.destroy();
    session('student');
    const { f: reader } = await create();
    expect(reader.nativeElement.querySelector('[aria-haspopup="menu"]')).toBeNull();
    const title = button(reader, 'Mostra 1');
    expect(title.getAttribute('aria-label')).toBe('Ver detalhes de Mostra 1 · ' + id(1));
    title.focus();
    title.click();
    const detail = request('GET', '/api/v1/events/' + id(1));
    expect(detail.request.params.keys()).toEqual([]);
    expect(detail.request.body).toBeNull();
    detail.flush(envelope());
    await stable(reader);
    expect(
      reader.nativeElement.querySelector('[aria-label="Detalhes do evento"]').textContent,
    ).toContain('Ana Martins');
    button(reader, 'Fechar detalhes').click();
    await stable(reader);
    expect(reader.componentInstance.detail()).toBeNull();
    expect(document.activeElement).toBe(title);
    reader.destroy();
  });
  function fill(f: ComponentFixture<EventsComponent>, name: string, value: string) {
    const input = (f.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      `[name="${name}"]`,
    )!;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function save(f: ComponentFixture<EventsComponent>) {
    f.nativeElement
      .querySelector('#event-form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    f.detectChanges();
  }
  function failure(r: TestRequest, status: number) {
    r.flush(
      { error: { code: 'EVENT_REQUEST_FAILED', message: 'Pedido recusado.', requestId: id(501) } },
      { status, statusText: 'Error' },
    );
  }
  async function refresh(f: ComponentFixture<EventsComponent>, data = [event()]) {
    request().flush(page(data));
    await stable(f);
  }
  async function edit(f: ComponentFixture<EventsComponent>, record = event()) {
    const opening = f.componentInstance.openEditor(record);
    request('GET', '/api/v1/events/' + record.id).flush(envelope(record));
    await opening;
    await stable(f);
  }
  // PRD: real HTTP requests and mocks follow each canonical operation, no internal service spies.
  it('AC-FR-013-01/02/03 creates with exact DTO/key, retains success and projects refreshed creator in the modal', async () => {
    const { f } = await create();
    const c = f.componentInstance;
    const opener = button(f, 'Criar evento');
    expect(opener.getAttribute('matButton')).toBe('filled');
    opener.focus();
    opener.click();
    await stable(f);
    expect(f.nativeElement.querySelector('#event-modal').open).toBeTrue();
    expect(f.nativeElement.querySelector('[name=creator]').value).toBe('Ana Martins');
    expect(f.nativeElement.querySelector('[name=creator]').readOnly).toBeTrue();
    for (const [name, value] of Object.entries({
      name: 'Nova mostra',
      occurredOn: '2099-12-01',
      startTime: '00:01',
      type: 'Cultural',
      place: 'Auditório',
    }))
      fill(f, name, value);
    await stable(f);
    const submit = button(f, 'Salvar evento');
    expect(submit.getAttribute('matButton')).toBe('filled');
    expect(submit.form?.id).toBe('event-form');
    submit.click();
    f.detectChanges();
    const r = request('POST');
    const original = r.request.body;
    expect(r.request.headers.get('Idempotency-Key')!.length).toBeGreaterThanOrEqual(16);
    expect(r.request.body).toEqual({
      name: 'Nova mostra',
      occurredOn: '2099-12-01',
      weekday: weekday('2099-12-01'),
      startTime: '00:01',
      type: 'Cultural',
      place: 'Auditório',
    });
    expect(Object.keys(original).sort()).toEqual([
      'name',
      'occurredOn',
      'place',
      'startTime',
      'type',
      'weekday',
    ]);
    expect(c.saved()).toBeFalse();
    const result = {
      ...event(2),
      ...original,
      creator: { id: ownId, displayName: 'Ana atualizada' },
    };
    r.flush(envelope(result), { status: 201, statusText: 'Created' });
    await stable(f);
    await refresh(f, [result]);
    expect(c.saved()).toBeTrue();
    expect(f.nativeElement.querySelector('#event-modal').open).toBeTrue();
    expect(f.nativeElement.querySelector('[name=creator]').value).toBe('Ana atualizada');
    expect(f.nativeElement.querySelector('#save-event').disabled).toBeTrue();
    f.nativeElement.querySelector('#event-modal .close-button').click();
    await stable(f);
    expect(document.activeElement).toBe(opener);
    f.destroy();
  });
  it('AC-FR-013-02 D-045 teacher actions follow stable creator identity even for homonyms and other roles never edit', async () => {
    session('teacher');
    const other = event(2, id(92));
    const { f } = await create([event(), other]);
    const c = f.componentInstance;
    const rows = f.nativeElement.querySelectorAll('tbody tr');
    expect(rows[0].querySelector('[aria-haspopup="menu"]')).toBeNull();
    const editOwn = rows[0].querySelector('td:last-child button') as HTMLButtonElement;
    expect(editOwn.textContent?.trim()).toBe('Editar');
    expect(editOwn.getAttribute('aria-label')).toContain('Mostra 1');
    editOwn.focus();
    editOwn.click();
    request('GET', '/api/v1/events/' + id(1)).flush(envelope());
    await stable(f);
    expect(f.nativeElement.querySelector('#event-modal').open).toBeTrue();
    f.nativeElement.querySelector('#event-modal .close-button').click();
    await stable(f);
    expect(document.activeElement).toBe(editOwn);
    expect(rows[1].querySelector('[aria-haspopup="menu"]')).toBeNull();
    expect(rows[1].querySelector('td:last-child button')).toBeNull();
    expect(rows[1].querySelector('.event-name')?.textContent?.trim()).toBe('Mostra 2');
    expect(rows[0].textContent).not.toContain('Inativar');
    await c.openEditor(other);
    expect(f.nativeElement.querySelector('#event-modal').open).toBeFalse();
    http.expectNone('/api/v1/events/' + other.id);
    c.askDeactivate(event());
    expect(f.nativeElement.querySelector('#confirm-inactivate').open).toBeFalse();
    f.destroy();
    for (const role of ['student', 'worker'] as const) {
      session(role);
      const { f: reader } = await create();
      expect(reader.nativeElement.querySelector('#create-event')).toBeNull();
      expect(reader.componentInstance.canEdit(event())).toBeFalse();
      expect(reader.nativeElement.querySelector('tbody td:last-child button')).toBeNull();
      expect(button(reader, 'Mostra 1')).toBeDefined();
      reader.destroy();
    }
  });
  it('AC-FR-013-01/03 D-044 past edits lock temporal fields and PATCH sends only changed text with If-Match', async () => {
    const old = { ...event(), occurredOn: '2020-01-01', weekday: 'wednesday' };
    const { f } = await create([old]);
    await edit(f, old);
    expect(f.nativeElement.querySelector('[name=occurredOn]').disabled).toBeTrue();
    expect(f.nativeElement.querySelector('[name=startTime]').disabled).toBeTrue();
    fill(f, 'name', 'Correção textual');
    await stable(f);
    save(f);
    const r = request('PATCH', '/api/v1/events/' + old.id);
    expect(r.request.headers.get('If-Match')).toBe('"1"');
    expect(r.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
    expect(r.request.body).toEqual({ name: 'Correção textual' });
    const updated = { ...old, name: 'Correção textual', version: 2 };
    r.flush(envelope(updated));
    await stable(f);
    await refresh(f, [updated]);
    expect(f.componentInstance.selected()).toEqual(updated);
    expect(f.nativeElement.querySelector('#event-modal').open).toBeTrue();
    f.destroy();
  });
  it('AC-FR-013-02 manager inactivation confirms record, starts focus at Cancel and sends versioned DELETE', async () => {
    for (const role of ['master', 'administrator'] as const) {
      session(role);
      const { f } = await create();
      const trigger = (f.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
        '[aria-haspopup="menu"]',
      )!;
      trigger.focus();
      trigger.click();
      await stable(f);
      button(f, 'Inativar').click();
      await stable(f);
      const modal = f.nativeElement.querySelector('#confirm-inactivate');
      expect(modal.open).toBeTrue();
      expect(modal.textContent).toContain('Mostra 1');
      expect(document.activeElement).toBe(f.nativeElement.querySelector('#cancel-inactivate'));
      const confirmation = f.nativeElement.querySelector('#confirm-delete') as HTMLButtonElement;
      expect(confirmation.getAttribute('matButton')).toBe('filled');
      confirmation.click();
      const r = request('DELETE', '/api/v1/events/' + id(1));
      await stable(f);
      expect(modal.open).toBeFalse();
      expect(f.componentInstance.message()).toContain('Inativando evento');
      expect(r.request.headers.get('If-Match')).toBe('"1"');
      expect(r.request.body).toBeNull();
      r.flush(null, { status: 204, statusText: 'No Content' });
      await stable(f);
      await refresh(f, []);
      expect(modal.open).toBeFalse();
      expect(f.componentInstance.state()).toBe('empty');
      expect(document.activeElement).toBe(f.nativeElement.querySelector('#inactive-event-detail'));
      expect(f.componentInstance.message()).toContain('Evento inativado');
      f.nativeElement.querySelector('#inactive-event-detail').click();
      const inactive = { ...event(), state: 'inactive', version: 2 };
      request('GET', '/api/v1/events/' + id(1)).flush(envelope(inactive));
      await stable(f);
      expect(f.componentInstance.detail()).toEqual(inactive);
      f.destroy();
    }
  });
  it('FEAT-022 AC-001 refreshes the open detail after PATCH and moves focus to authorized detail after DELETE', async () => {
    const { f } = await create();
    const editUrl = '/api/v1/events/' + id(1);
    f.nativeElement.querySelector('.event-name').click();
    request('GET', editUrl).flush(envelope());
    await stable(f);
    const detail = f.nativeElement.querySelector(
      '[aria-label="Detalhes do evento"]',
    ) as HTMLElement;
    const actions = detail.querySelector('[aria-haspopup="menu"]') as HTMLButtonElement;
    function choose(label: string) {
      actions.focus();
      actions.click();
      const menu = document.getElementById(actions.getAttribute('aria-controls')!)!;
      for (const item of menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')) {
        if (item.textContent?.trim() === label) item.click();
      }
    }
    choose('Editar');
    request('GET', editUrl).flush(envelope());
    await stable(f);
    fill(f, 'name', 'Mostra revisada');
    await stable(f);
    save(f);
    const updated = { ...event(), name: 'Mostra revisada', version: 2 };
    request('PATCH', editUrl).flush(envelope(updated));
    await stable(f);
    const listAfterEdit = request();
    expect(f.componentInstance.detail()).toEqual(updated);
    expect(detail.querySelector('h3')?.textContent).toContain(updated.name);
    listAfterEdit.flush(page([updated]));
    await stable(f);

    const editor = f.nativeElement.querySelector('#event-modal') as HTMLDialogElement;
    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    await stable(f);
    expect(document.activeElement).toBe(actions);
    choose('Inativar');
    await stable(f);
    expect(f.nativeElement.querySelector('#confirm-inactivate').textContent).toContain(
      updated.name,
    );
    f.nativeElement.querySelector('#confirm-delete').click();
    const deletion = request('DELETE', editUrl);
    expect(deletion.request.headers.get('If-Match')).toBe('"2"');
    deletion.flush(null, { status: 204, statusText: 'No Content' });
    await stable(f);
    const listAfterDelete = request();
    expect(f.componentInstance.detail()).toBeNull();
    expect(f.nativeElement.querySelector('[aria-label="Detalhes do evento"]')).toBeNull();
    expect(f.componentInstance.rows()).toEqual([]);
    listAfterDelete.flush(page([]));
    await stable(f);

    const inactiveDetail = f.nativeElement.querySelector(
      '#inactive-event-detail',
    ) as HTMLButtonElement;
    expect(document.activeElement).toBe(inactiveDetail);
    inactiveDetail.click();
    request('GET', editUrl).flush(envelope({ ...updated, version: 3, state: 'inactive' }));
    await stable(f);
    const reopened = f.nativeElement.querySelector(
      '[aria-label="Detalhes do evento"]',
    ) as HTMLElement;
    expect(reopened.textContent).toContain('Inativo');
    expect(reopened.querySelector('app-record-actions')).toBeNull();
    expect(document.activeElement).toBe(reopened.querySelector('h3'));
  });

  it('FEAT-022 AC-001 leaves the detail of a different event open after another event is edited or inactivated', async () => {
    const baseline = event();
    const other = event(2);
    const { f } = await create([baseline, other]);
    f.nativeElement.querySelector('.event-name').click();
    request('GET', '/api/v1/events/' + baseline.id).flush(envelope(baseline));
    await stable(f);
    await edit(f, other);
    fill(f, 'name', 'Outro evento editado');
    await stable(f);
    save(f);
    const revised = { ...other, name: 'Outro evento editado', version: 2 };
    request('PATCH', '/api/v1/events/' + other.id).flush(envelope(revised));
    await stable(f);
    await refresh(f, [baseline, revised]);
    f.componentInstance.closeEditor();
    await stable(f);
    expect(f.componentInstance.detail()).toEqual(baseline);

    f.componentInstance.askDeactivate(revised);
    await stable(f);
    f.nativeElement.querySelector('#confirm-delete').click();
    request('DELETE', '/api/v1/events/' + other.id).flush(null, {
      status: 204,
      statusText: 'No Content',
    });
    await stable(f);
    await refresh(f, [baseline]);
    expect(f.componentInstance.detail()).toEqual(baseline);
    expect(f.componentInstance.inactiveTarget()?.id).toBe(other.id);
  });

  it('FEAT-022 AC-001 ignores a pending detail for an inactivated target and preserves a different target', async () => {
    const first = event();
    const other = event(2);
    for (const target of [first, other]) {
      const { f } = await create([first, other]);
      const component = f.componentInstance;
      const opening = component.showDetail(target);
      const delayed = request('GET', '/api/v1/events/' + target.id);
      component.askDeactivate(first);
      await stable(f);
      f.nativeElement.querySelector('#confirm-delete').click();
      request('DELETE', '/api/v1/events/' + first.id).flush(null, {
        status: 204,
        statusText: 'No Content',
      });
      await stable(f);
      await refresh(f, [other]);

      delayed.flush(envelope(target));
      await opening;
      await stable(f);

      if (target.id === first.id) {
        expect(component.detail()).toBeNull();
        expect(document.activeElement).toBe(
          f.nativeElement.querySelector('#inactive-event-detail'),
        );
      } else {
        expect(component.detail()).toEqual(other);
      }
      expect(component.detailLoading()).toBeFalse();
      f.destroy();
    }
  });

  it('FEAT-022 AC-003 treats a PATCH response without the committed edit as inconclusive', async () => {
    const original = event();
    const update = { ...original, name: 'Mostra revisada', version: 2 };
    const responses = [
      { ...update, version: 1 },
      { ...original, version: 2 },
      { ...update, state: 'inactive' },
    ];
    const url = '/api/v1/events/' + original.id;
    for (const response of responses) {
      const { f } = await create();
      await edit(f);
      fill(f, 'name', update.name);
      await stable(f);
      save(f);
      request('PATCH', url).flush(envelope(response));
      await stable(f);
      const eager = http.match((q) => q.method === 'GET' && q.url === '/api/v1/events');
      eager.forEach((q) => q.flush(page([original])));
      await stable(f);
      expect(eager).toHaveSize(0);
      expect(f.componentInstance.modalMessage()).toContain('Resultado desconhecido');
      expect(f.componentInstance.saved()).toBeFalse();
      expect(f.componentInstance.blocked()).toBeTrue();
      if (f.componentInstance.blocked()) {
        const recovery = f.componentInstance.recover();
        request('GET', url).flush(envelope(update));
        await stable(f);
        await refresh(f, [update]);
        await recovery;
        expect(f.componentInstance.modalMessage()).toContain('Estado observado');
        expect(f.componentInstance.modalMessage()).not.toContain('Evento salvo.');
      }
      http.expectNone((q) => q.method === 'PATCH');
      f.destroy();
    }
  });

  it('AC-FR-015-05 paginates 26 events with inclusive filters and preserves exact creator pairs beyond page one', async () => {
    const records = Array.from({ length: 26 }, (_, n) => event(n + 1, id(90 + n), 'Homônimo'));
    const { f } = await create(records.slice(0, 25), 'opaque +/=');
    fill(f, 'dateFrom', '2099-12-01');
    fill(f, 'dateTo', '2099-12-01');
    await stable(f);
    button(f, 'Consultar eventos').click();
    f.detectChanges();
    memberships();
    const first = request();
    expect(first.request.params.get('dateFrom')).toBe('2099-12-01');
    expect(first.request.params.get('dateTo')).toBe('2099-12-01');
    first.flush(page(records.slice(0, 25), 'opaque +/='));
    await stable(f);
    const seen = f.componentInstance.rows().map((x) => x.id);
    button(f, 'Próxima').click();
    f.detectChanges();
    memberships();
    const second = request();
    expect(second.request.params.get('page[after]')).toBe('opaque +/=');
    expect(second.request.params.get('page[size]')).toBe('25');
    expect(second.request.params.get('dateFrom')).toBe('2099-12-01');
    second.flush(page([records[25]]));
    await stable(f);
    expect(f.componentInstance.rows()).toEqual([records[25]]);
    expect(new Set([...seen, ...f.componentInstance.rows().map((x) => x.id)]).size).toBe(26);
    expect(f.nativeElement.textContent).toContain(records[25].creatorId);
    expect(button(f, 'Próxima').disabled).toBeTrue();
    button(f, 'Anterior').click();
    f.detectChanges();
    memberships();
    const back = request();
    expect(back.request.params.get('page[after]')).toBeNull();
    back.flush(page(records.slice(0, 25), 'opaque +/='));
    await stable(f);
    expect(f.componentInstance.page).toBe(0);
    http.expectNone('/api/v1/people');
    f.destroy();
  });
  it('AC-003 announces an invalid period, focuses its end and consults after correction', async () => {
    const { f } = await create();
    const root = f.nativeElement as HTMLElement;
    const from = root.querySelector<HTMLInputElement>('#event-date-from')!;
    const to = root.querySelector<HTMLInputElement>('#event-date-to')!;
    const consult = button(f, 'Consultar eventos');
    expect(consult.getAttribute('matButton')).toBe('filled');

    expect(from.labels?.[0].textContent?.trim()).toBe('De');
    expect(to.labels?.[0].textContent?.trim()).toBe('Até');
    fill(f, 'dateFrom', '2099-12-03');
    fill(f, 'dateTo', '2099-12-01');
    consult.click();
    await stable(f);

    const error = root.querySelector('#event-period-error')!;
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toContain('o início deve ser anterior ou igual ao fim');
    expect(document.activeElement).toBe(to);
    for (const field of [from, to]) {
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')).toBe(error.id);
    }
    http.expectNone(req => req.url === '/api/v1/events');

    fill(f, 'dateTo', '2099-12-05');
    f.detectChanges();
    expect(root.querySelector('#event-period-error')).toBeNull();
    for (const field of [from, to]) {
      expect(field.hasAttribute('aria-invalid')).toBeFalse();
      expect(field.hasAttribute('aria-describedby')).toBeFalse();
    }
    consult.click();
    f.detectChanges();
    expect(consult.disabled).toBeTrue();
    memberships();
    const filtered = request();
    expect(filtered.request.params.get('dateFrom')).toBe('2099-12-03');
    expect(filtered.request.params.get('dateTo')).toBe('2099-12-05');
    filtered.flush(page([]));
    await stable(f);

    expect(consult.disabled).toBeFalse();
    expect(root.textContent).toContain('Nenhum evento');
    f.destroy();
  });

  it('AC-FR-013-03 distinguishes empty, refusal, conflict, invalid and server errors over real transport', async () => {
    const { f } = await create([]);
    expect(f.componentInstance.state()).toBe('empty');
    for (const [status, state] of [
      [400, 'invalid'],
      [422, 'invalid'],
      [403, 'denied'],
      [404, 'denied'],
      [409, 'conflict'],
      [500, 'error'],
    ] as const) {
      const loading = f.componentInstance.consult();
      memberships();
      failure(request(), status);
      await loading;
      await stable(f);
      expect(f.componentInstance.state()).toBe(state);
      expect(f.componentInstance.rows()).toEqual([]);
    }
    const loading = f.componentInstance.consult();
    memberships();
    request().flush(page([{ ...event(), id: 'invalid' }]));
    await loading;
    await stable(f);
    expect(f.componentInstance.state()).toBe('error');
    expect(f.componentInstance.rows()).toEqual([]);
    f.destroy();
  });
  // EDGE CASES: response confirmation and retries retain the operation's key/version and user intent.
  it('FEAT-022 AC-002 recovers the original creation after local discard through the receipt route', async () => {
    const { f } = await create();
    const opener = f.nativeElement.querySelector('#create-event') as HTMLElement;
    opener.focus();
    opener.click();
    await stable(f);
    fill(f, 'name', 'Mostra duplicada');
    fill(f, 'occurredOn', '2099-12-01');
    fill(f, 'type', 'Cultural');
    fill(f, 'place', 'Pátio');
    await stable(f);
    save(f);
    const post = request('POST');
    const body = post.request.body,
      key = post.request.headers.get('Idempotency-Key');
    post.error(new ProgressEvent('error'));
    await stable(f);
    expect(f.componentInstance.blocked()).toBeTrue();
    expect(f.componentInstance.modalState()).toBe('unknown');
    f.nativeElement.querySelector('#event-modal .close-button').click();
    await stable(f);
    button(f, 'Descartar edição').click();
    await stable(f);
    expect(f.componentInstance.editing()).toBeFalse();
    expect(f.componentInstance.form.controls.name.value).toBe('');

    const recovering = f.componentInstance.recover();
    const receipt = request('POST', '/api/v1/events/creation-receipts');
    expect(receipt.request.body).toEqual(body);
    expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
    const result = { ...event(30), ...body };
    receipt.flush(envelope(result));
    await stable(f);
    const current = { ...result, place: 'Local vigente', version: 2 };
    request('GET', '/api/v1/events/' + result.id).flush(envelope(current));
    await stable(f);
    await refresh(f, [current]);
    await recovering;
    expect(f.componentInstance.saved()).toBeTrue();
    expect(f.componentInstance.form.controls.place.value).toBe('Local vigente');
    expect(f.nativeElement.querySelector('#event-modal').open).toBeTrue();
    f.nativeElement.querySelector('#event-modal .close-button').click();
    await stable(f);
    expect(document.activeElement).toBe(opener);
    http.expectNone({ method: 'POST', url: '/api/v1/events' });
  });

  it('FEAT-022 AC-002 distinguishes conclusive create conflict from inconclusive receipt conflict', async () => {
    const { f } = await create();
    await f.componentInstance.openEditor();
    await stable(f);
    fill(f, 'name', 'Mostra nova');
    fill(f, 'type', 'Cultural');
    fill(f, 'place', 'Pátio');
    await stable(f);
    save(f);
    const original = request('POST');
    const key = original.request.headers.get('Idempotency-Key');
    original.flush(
      { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Outro conteúdo.' } },
      { status: 409, statusText: 'Conflict' },
    );
    await stable(f);
    expect(f.componentInstance.blocked()).toBeFalse();
    expect(f.componentInstance.modalState()).toBe('denied');
    expect(f.componentInstance.modalMessage()).toContain('Revise o rascunho');
    expect(f.componentInstance.recoveryLabel()).toBe('');

    fill(f, 'place', 'Pátio revisto');
    await stable(f);
    save(f);
    const next = request('POST');
    const nextKey = next.request.headers.get('Idempotency-Key');
    expect(nextKey).not.toBe(key);
    next.error(new ProgressEvent('error'));
    await stable(f);
    const recovering = f.componentInstance.recover();
    const receipt = request('POST', '/api/v1/events/creation-receipts');
    expect(receipt.request.headers.get('Idempotency-Key')).toBe(nextKey);
    receipt.flush(
      { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Outro conteúdo.' } },
      { status: 409, statusText: 'Conflict' },
    );
    await recovering;
    await stable(f);
    expect(f.componentInstance.blocked()).toBeTrue();
    expect(f.componentInstance.modalMessage()).toContain(
      'resultado da criação continua inconclusivo',
    );
    expect(f.nativeElement.querySelector('#save-event').disabled).toBeTrue();
    http.expectNone({ method: 'POST', url: '/api/v1/events' });
  });

  it('FEAT-022 AC-002 rejects current versions or inactive states as creation receipts', async () => {
    const { f } = await create();
    await f.componentInstance.openEditor();
    await stable(f);
    fill(f, 'name', 'Envio original');
    fill(f, 'type', 'Cultural');
    fill(f, 'place', 'Pátio');
    await stable(f);
    save(f);
    const post = request('POST');
    const original = { ...event(30), ...post.request.body };
    post.error(new ProgressEvent('error'));
    await stable(f);

    for (const change of [
      { version: 2 },
      { state: 'inactive' },
      { state: 'inactive', version: 2 },
    ]) {
      const recovery = f.componentInstance.recover();
      request('POST', '/api/v1/events/creation-receipts').flush(
        envelope({ ...original, ...change }),
      );
      await recovery;
      await stable(f);
      expect(f.componentInstance.modalMessage()).toContain(
        'resposta da consulta do recibo é inválida',
      );
      expect(f.componentInstance.blocked()).toBeTrue();
      expect(f.componentInstance.projectionPending()).toBeNull();
      expect(f.componentInstance.saved()).toBeFalse();
      http.expectNone({ method: 'GET', url: '/api/v1/events/' + original.id });
      http.expectNone({ method: 'POST', url: '/api/v1/events' });
    }
  });

  it('FEAT-022 AC-002 keeps post-submission edits when the current projection is pending or changes', async () => {
    const { f } = await create();
    await f.componentInstance.openEditor();
    await stable(f);
    fill(f, 'name', 'Mostra que será enviada');
    fill(f, 'type', 'Cultural');
    fill(f, 'place', 'Pátio');
    await stable(f);
    save(f);
    const post = request('POST');
    const result = { ...event(30), ...post.request.body };
    fill(f, 'name', 'Rascunho após envio');
    fill(f, 'name', result.name);
    post.error(new ProgressEvent('error'));
    await stable(f);
    const recovering = f.componentInstance.recover();
    request('POST', '/api/v1/events/creation-receipts').flush(envelope(result));
    await stable(f);
    failure(request('GET', '/api/v1/events/' + result.id), 500);
    await recovering;
    await stable(f);
    expect(f.componentInstance.recoveryLabel()).toBe('Atualizar dados vigentes');
    expect(f.componentInstance.modalMessage()).toContain(
      'atualização dos dados vigentes está pendente',
    );
    expect(f.componentInstance.hasDraftChanges()).toBeTrue();

    f.nativeElement.querySelector('#event-modal .close-button').click();
    await stable(f);
    button(f, 'Continuar editando').click();
    await stable(f);
    expect(f.componentInstance.form.controls.name.value).toBe(result.name);
    expect(f.componentInstance.editing()).toBeTrue();

    const reading = f.componentInstance.recover();
    const current = { ...result, name: 'Nova projeção autorizada', version: 2 };
    request('GET', '/api/v1/events/' + result.id).flush(envelope(current));
    await stable(f);
    await refresh(f, [current]);
    await reading;
    expect(f.componentInstance.selected()?.name).toBe(current.name);
    expect(f.componentInstance.form.controls.name.value).toBe(result.name);
    expect(f.componentInstance.hasDraftChanges()).toBeTrue();
    http.expectNone((req) => req.method === 'POST');
  });

  it('FEAT-022 AC-002 late validation feedback names the submitted values and validates the live draft', async () => {
    const { f } = await create();
    await f.componentInstance.openEditor();
    await stable(f);
    fill(f, 'name', 'Nome enviado no pedido');
    fill(f, 'type', 'Cultural');
    fill(f, 'place', 'Pátio');
    await stable(f);
    save(f);
    const post = request('POST');
    fill(f, 'name', '');
    failure(post, 422);
    await stable(f);
    expect(f.componentInstance.modalMessage()).toContain('Nome enviado no pedido');
    expect(f.componentInstance.form.controls.name.value).toBe('');
    expect(f.nativeElement.querySelector('#save-event').disabled).toBeTrue();
    fill(f, 'name', 'Rascunho validado');
    await stable(f);
    expect(f.nativeElement.querySelector('#save-event').disabled).toBeFalse();
    http.expectNone({ method: 'POST', url: '/api/v1/events' });
  });

  it('FEAT-022 AC-002 discards receipt data if current access to the created target is lost', async () => {
    const { f } = await create();
    await f.componentInstance.openEditor();
    await stable(f);
    fill(f, 'name', 'Mostra de acesso revogado');
    fill(f, 'type', 'Cultural');
    fill(f, 'place', 'Pátio');
    await stable(f);
    save(f);
    const post = request('POST');
    const result = { ...event(30), ...post.request.body };
    post.error(new ProgressEvent('error'));
    await stable(f);
    const recovering = f.componentInstance.recover();
    request('POST', '/api/v1/events/creation-receipts').flush(envelope(result));
    await stable(f);
    failure(request('GET', '/api/v1/events/' + result.id), 404);
    await recovering;
    await stable(f);
    expect(f.componentInstance.selected()).toBeNull();
    expect(f.componentInstance.projectionPending()).toBeNull();
    expect(f.nativeElement.querySelector('#event-modal').open).toBeFalse();
    expect(f.nativeElement.textContent).not.toContain('Mostra de acesso revogado');
  });
  it('AC-R12-001-04: equivalent event text closes without a discard prompt', async () => {
    const { f } = await create();
    await edit(f);
    fill(f, 'name', '  ' + event().name + '  ');
    await stable(f);
    f.nativeElement.querySelector('#event-modal .close-button').click();
    await stable(f);
    expect(f.componentInstance.editing()).toBeFalse();
    expect(f.nativeElement.querySelector('#event-modal dialog[open]')).toBeNull();
    http.expectNone((req) => req.method !== 'GET');
  });

  it('AC-R12-002-01: contextual loss clears an event draft after native cancel', async () => {
    const { f } = await create();
    await edit(f);
    fill(f, 'name', 'Rascunho anterior');
    await stable(f);
    const editor = f.nativeElement.querySelector('#event-modal') as HTMLDialogElement;
    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    await stable(f);
    expect(editor.open).toBeTrue();
    button(f, 'Continuar editando').click();
    await stable(f);
    expect(editor.open).toBeTrue();
    expect(f.componentInstance.form.controls.name.value).toBe('Rascunho anterior');
    session('teacher', id(199));
    await stable(f);
    expect(editor.open).toBeFalse();
    expect(f.componentInstance.form.controls.name.value).toBe('');
    expect(f.componentInstance.selected()).toBeNull();
    http.expectNone((req) => req.method !== 'GET');
  });

  it('AC-R12-002-01: a recovery detail outside the active scope removes the stale edit', async () => {
    const { f } = await create();
    await edit(f);
    fill(f, 'name', 'Rascunho sem acesso');
    await stable(f);
    save(f);
    const path = '/api/v1/events/' + id(1);
    failure(request('PATCH', path), 409);
    await stable(f);
    const recovery = f.componentInstance.recover();
    failure(request('GET', path), 404);
    await recovery;
    await stable(f);
    expect(f.componentInstance.editing()).toBeFalse();
    expect(f.componentInstance.blocked()).toBeFalse();
    expect(f.componentInstance.selected()).toBeNull();
    expect(f.componentInstance.form.controls.name.value).toBe('');
    expect(f.componentInstance.state()).toBe('denied');
    http.expectNone((req) => req.method !== 'GET');
  });

  it('D-044 conflict consults current version before a new PATCH and retains only original text intent', async () => {
    const { f } = await create();
    await edit(f);
    fill(f, 'name', 'Nome local');
    await stable(f);
    save(f);
    failure(request('PATCH', '/api/v1/events/' + id(1)), 409);
    await stable(f);
    expect(f.componentInstance.blocked()).toBeTrue();
    expect(f.componentInstance.modalState()).toBe('conflict');
    const recovering = f.componentInstance.recover();
    const current = { ...event(), place: 'Sala concorrente', version: 2 };
    request('GET', '/api/v1/events/' + id(1)).flush(envelope(current));
    await stable(f);
    await refresh(f, [current]);
    await recovering;
    await stable(f);
    expect(f.componentInstance.form.getRawValue().place).toBe('Sala concorrente');
    expect(f.componentInstance.form.getRawValue().name).toBe('Nome local');
    save(f);
    const retry = request('PATCH', '/api/v1/events/' + id(1));
    expect(retry.request.headers.get('If-Match')).toBe('"2"');
    expect(retry.request.body).toEqual({ name: 'Nome local' });
    const result = { ...current, name: 'Nome local', version: 3 };
    retry.flush(envelope(result));
    await stable(f);
    await refresh(f, [result]);
    f.destroy();
  });
  it('FEAT-022 AC-002 retains the known edit refusal when an inactive event now has matching or different values', async () => {
    for (const matches of [true, false]) {
      const { f } = await create();
      await edit(f);
      fill(f, 'name', 'Alteração enviada');
      await stable(f);
      save(f);
      const url = '/api/v1/events/' + id(1);
      failure(request('PATCH', url), 409);
      await stable(f);

      const recovery = f.componentInstance.recover();
      const current = {
        ...event(),
        state: 'inactive',
        version: 2,
        name: matches ? 'Alteração enviada' : 'Alteração de outra origem',
      };
      request('GET', url).flush(envelope(current));
      await stable(f);
      await refresh(f, []);
      await recovery;
      expect(f.componentInstance.modalMessage()).toContain(matches ? 'coincidem' : 'divergem');
      expect(f.componentInstance.modalMessage()).toContain('envio foi recusado por conflito');
      expect(f.componentInstance.modalMessage()).toContain('Estado observado: evento inativo');
      expect(f.componentInstance.selected()).toEqual(current);
      expect(f.componentInstance.form.controls.name.value).toBe(current.name);
      expect(f.nativeElement.querySelector('#save-event').disabled).toBeTrue();
      http.expectNone({ method: 'PATCH', url });
      f.destroy();
    }
  });

  it('FEAT-022 AC-003 returns to the original edit trigger after reopening recovery from the page', async () => {
    const { f } = await create();
    const trigger = f.nativeElement.querySelector('tbody [aria-haspopup="menu"]') as HTMLElement;
    trigger.focus();
    await edit(f);
    fill(f, 'name', 'Nome enviado');
    await stable(f);
    save(f);
    const url = '/api/v1/events/' + id(1);
    failure(request('PATCH', url), 409);
    await stable(f);
    f.nativeElement.querySelector('#event-modal .close-button').click();
    await stable(f);
    button(f, 'Descartar edição').click();
    await stable(f);
    f.nativeElement.querySelector('#event-operation-recovery').click();
    const current = { ...event(), name: 'Nome enviado', version: 2 };
    request('GET', url).flush(envelope(current));
    await stable(f);
    await refresh(f, [current]);
    const editor = f.nativeElement.querySelector('#event-modal') as HTMLDialogElement;
    expect(editor.open).toBeTrue();
    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    await stable(f);
    expect(editor.open).toBeFalse();
    expect(document.activeElement).toBe(trigger);
  });

  for (const kind of ['create', 'edit', 'delete'] as const) {
    it(`FEAT-022 AC-003 cancels pending ${kind} across school, role, person, logout and expiry`, async () => {
      for (const change of ['school', 'role', 'person', 'logout', 'expiry'] as const) {
        session();
        const { f } = await create([event()]);
        const c = f.componentInstance;
        if (kind === 'delete') {
          c.askDeactivate(event());
          await stable(f);
          f.nativeElement.querySelector('#confirm-delete').click();
        } else {
          if (kind === 'edit') await edit(f);
          else {
            await c.openEditor();
            await stable(f);
            fill(f, 'type', 'Cultural');
            fill(f, 'place', 'Pátio');
          }
          fill(f, 'name', 'Mudança de uma origem anterior');
          await stable(f);
          save(f);
        }
        const path = '/api/v1/events' + (kind === 'create' ? '' : '/' + id(1));
        const previous = request(
          kind === 'create' ? 'POST' : kind === 'edit' ? 'PATCH' : 'DELETE',
          path,
        );
        if (change === 'school') session('master', id(199));
        else if (change === 'role') session('teacher');
        else if (change === 'person') session('master', id(99), 'outra@events.test', id(190));
        else if (change === 'expiry') auth.expire();
        else {
          auth.logout().subscribe();
          http
            .expectOne({ method: 'DELETE', url: '/api/v1/auth/sessions/current' })
            .flush(null, { status: 204, statusText: 'No Content' });
        }

        await stable(f);
        expect(previous.cancelled).withContext(change).toBeTrue();
        expect(c.selected()).toBeNull();
        expect(c.detail()).toBeNull();
        expect(c.rows()).toEqual([]);
        expect(c.modalMessage()).toBe('');
        expect(c.recoveryLabel()).toBe('');
        expect(c.inactiveTarget()).toBeNull();
        expect(c.form.controls.name.value).toBe('');
        expect(f.nativeElement.querySelector('#event-modal').open).toBeFalse();
        expect(f.nativeElement.querySelector('#confirm-inactivate').open).toBeFalse();
        if (auth.context()) {
          const reading = c.consult();
          request().flush(page([event(40, sessionPerson, 'Pessoa do novo recorte')]));
          memberships();
          await reading;
          await stable(f);
          const nextFocus = f.nativeElement.querySelector('#consult-events') as HTMLElement;
          nextFocus.focus();
          expect(() => previous.flush(envelope(event()))).toThrowError(/cancelled/);
          await stable(f);
          expect(document.activeElement).toBe(nextFocus);
          expect(c.rows().map((row) => row.id)).toEqual([id(40)]);
          expect(c.recoveryLabel()).toBe('');
        }
        http.expectNone({ method: 'POST', url: '/api/v1/events/creation-receipts' });
        f.destroy();
      }
    });
  }

  it('FEAT-022 AC-003 late refusal or confirmation for an earlier editor preserves a different active editor', async () => {
    const pathA = '/api/v1/events/' + id(1);
    const pathB = '/api/v1/events/' + id(2);
    for (const outcome of ['success', 'invalid', 'denied', 'conflict'] as const) {
      const { f } = await create([event(), event(2)]);
      await edit(f);
      fill(f, 'name', 'Rascunho da primeira edição');
      await stable(f);
      save(f);
      const earlier = request('PATCH', pathA);
      f.nativeElement.querySelector('#event-modal .close-button').click();
      await stable(f);
      button(f, 'Descartar edição').click();
      await stable(f);
      const opening = f.componentInstance.openEditor(event(2));
      request('GET', pathB).flush(envelope(event(2)));
      await opening;
      await stable(f);
      fill(f, 'name', 'Rascunho do outro evento');
      await stable(f);
      const newName = f.nativeElement.querySelector('#event-name') as HTMLElement;
      newName.focus();
      const feedback = f.componentInstance.modalMessage();

      if (outcome === 'success') {
        earlier.flush(envelope({ ...event(), name: 'Rascunho da primeira edição', version: 2 }));
        await stable(f);
        await refresh(f, [event(), event(2)]);
      } else {
        failure(earlier, { invalid: 422, denied: 403, conflict: 409 }[outcome]);
      }
      await stable(f);
      expect(f.componentInstance.selected()?.id).toBe(id(2));
      expect(f.componentInstance.form.controls.name.value).toBe('Rascunho do outro evento');
      expect(f.componentInstance.modalMessage()).toBe(feedback);
      expect(f.componentInstance.hasDraftChanges()).toBeTrue();
      expect(document.activeElement).toBe(newName);
      expect(f.nativeElement.querySelector('#modal-consult')).toBeNull();
      f.destroy();
    }
  });

  it('D-046 validation failure keeps the draft while an invalid success remains unknown rather than successful', async () => {
    const { f } = await create();
    await edit(f);
    fill(f, 'name', 'Preservar');
    await stable(f);
    save(f);
    failure(request('PATCH', '/api/v1/events/' + id(1)), 422);
    await stable(f);
    expect(f.componentInstance.form.getRawValue().name).toBe('Preservar');
    expect(f.componentInstance.blocked()).toBeFalse();
    expect(f.componentInstance.modalState()).toBe('invalid');
    expect(f.nativeElement.querySelector('#event-modal').open).toBeTrue();
    save(f);
    request('PATCH', '/api/v1/events/' + id(1)).flush({
      data: { ...event(), creator: null },
      meta: { version: 1 },
    });
    await stable(f);
    expect(f.componentInstance.modalState()).toBe('unknown');
    expect(f.componentInstance.saved()).toBeFalse();
    expect(f.componentInstance.blocked()).toBeTrue();
    f.destroy();
  });
  it('D-046 menus support focus navigation, Escape, edit and explicit modal close back to the trigger', async () => {
    const { f } = await create();
    const trigger = (f.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[aria-haspopup="menu"]',
    )!;
    expect(trigger.getAttribute('aria-label')).toContain('Mostra 1');
    trigger.focus();
    trigger.click();
    await stable(f);
    const menu = (f.nativeElement as HTMLElement).querySelector<HTMLElement>('[popover]')!;
    expect(menu.matches(':popover-open')).toBeTrue();
    expect(document.activeElement!.textContent?.trim()).toBe('Editar');
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement!.textContent?.trim()).toBe('Inativar');
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(document.activeElement!.textContent?.trim()).toBe('Editar');
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await stable(f);
    expect(menu.matches(':popover-open')).toBeFalse();
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    await stable(f);
    button(f, 'Editar').click();
    request('GET', '/api/v1/events/' + id(1)).flush(envelope());
    await stable(f);
    expect(menu.matches(':popover-open')).toBeFalse();
    expect(f.nativeElement.querySelector('#event-modal').open).toBeTrue();
    f.nativeElement
      .querySelector('#event-modal')
      .dispatchEvent(new Event('cancel', { cancelable: true }));
    await stable(f);
    expect(document.activeElement).toBe(trigger);
    f.destroy();
  });
  it('AC-FR-015-05 cancels pending list/detail requests and clears forms, menu, identity and labels on context change', async () => {
    const { f } = await create();
    const trigger = (f.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[aria-haspopup="menu"]',
    )!;
    trigger.click();
    await stable(f);
    const loading = f.componentInstance.showDetail(event());
    const old = request('GET', '/api/v1/events/' + id(1));
    session('teacher', id(199));
    await loading;
    await stable(f);
    expect(old.cancelled).toBeTrue();
    expect(f.componentInstance.rows()).toEqual([]);
    expect(f.componentInstance.detail()).toBeNull();
    expect(f.componentInstance.identity()).toBe('');
    expect(f.componentInstance.ownCreator()).toBeNull();
    expect(f.nativeElement.querySelector('[popover]:popover-open')).toBeNull();
    expect(f.nativeElement.textContent).not.toContain('Ana Martins');
    const consult = f.componentInstance.consult();
    const list = request();
    const member = request('GET', '/api/v1/memberships');
    auth.expire();
    await consult;
    await stable(f);
    expect(list.cancelled).toBeTrue();
    expect(member.cancelled).toBeTrue();
    expect(f.componentInstance.state()).toBe('expired');
    f.destroy();
  });
  it('AC-FR-013-03 expired session follows real refresh failure and clears prior event data', async () => {
    const { f } = await create();
    const loading = f.componentInstance.consult();
    memberships();
    failure(request(), 401);
    const refreshRequest = http.expectOne('/api/v1/auth/sessions/refresh');
    expect(refreshRequest.request.method).toBe('POST');
    expect(refreshRequest.request.withCredentials).toBeTrue();
    failure(refreshRequest, 401);
    await loading;
    await stable(f);
    expect(auth.context()).toBeNull();
    expect(f.componentInstance.rows()).toEqual([]);
    expect(f.componentInstance.identity()).toBe('');
    expect(f.componentInstance.state()).toBe('expired');
    f.destroy();
  });
  it('AC-FR-013-01/02 integrates real lazy route, guard and Events menu for all five roles', async () => {
    const harness = await RouterTestingHarness.create();
    for (const role of ['master', 'administrator', 'teacher', 'student', 'worker'] as const) {
      session(role);
      await harness.navigateByUrl('/eventos');
      harness.detectChanges();
      memberships();
      request().flush(page());
      await harness.fixture.whenStable();
      harness.detectChanges();
      const root = harness.routeNativeElement!;
      expect(root.querySelector('[href="/eventos"]')).not.toBeNull();
      expect(root.textContent).toContain('Eventos institucionais');
      expect(root.querySelector('#create-event') !== null).toBe(
        ['master', 'administrator', 'teacher'].includes(role),
      );
      expect(root.querySelector('[href="/profile"]')).not.toBeNull();
      http.expectNone('/api/v1/academic-view');
      http.expectNone('/api/v1/people');
      // Recreate the lazy view for the next session rather than relying on component reuse.
      await harness.navigateByUrl('/register');
    }
  });
  it('AC-FR-013-03 rejects malformed resource identities, lifecycle, field limits and pagination metadata', async () => {
    const { f } = await create();
    for (const data of [
      { ...event(), creatorId: 'bad-id', creator: { id: 'bad-id', displayName: 'Ana' } },
      { ...event(), state: 'unknown' },
      { ...event(), name: 'N'.repeat(161) },
      { ...event(), type: 'T'.repeat(101) },
      { ...event(), place: 'P'.repeat(301) },
      { ...event(), version: 0 },
      { ...event(), weekday: 'monday' },
      { ...event(), occurredOn: '2099-02-30' },
      { ...event(), startTime: '25:00' },
    ]) {
      const loading = f.componentInstance.consult();
      memberships();
      request().flush(page([data]));
      await loading;
      await stable(f);
      expect(f.componentInstance.rows()).toEqual([]);
      expect(f.componentInstance.state()).toBe('error');
    }
    const loading = f.componentInstance.consult();
    memberships();
    request().flush(page([event()], 'c'.repeat(513)));
    await loading;
    await stable(f);
    expect(f.componentInstance.rows()).toEqual([]);
    expect(f.componentInstance.state()).toBe('error');
    f.destroy();
  });
  // REGRESSION: closing a dialog does not cancel a write; a confirmed refusal resolves its pending state.
  it('D-046 confirmed refusals after closing a pending create/edit/delete release writes and show page feedback', async () => {
    for (const kind of ['create', 'edit', 'delete'] as const) {
      for (const status of [400, 404, 422]) {
        const { f } = await create();
        if (kind === 'edit') {
          await edit(f);
          fill(f, 'name', 'Correção recusada');
          await stable(f);
        } else if (kind === 'create') {
          await f.componentInstance.openEditor();
          await stable(f);
          fill(f, 'name', 'Recusa confirmada');
          fill(f, 'type', 'Cultural');
          fill(f, 'place', 'Pátio');
          await stable(f);
        } else {
          f.componentInstance.askDeactivate(event());
          await stable(f);
        }
        if (kind === 'delete') f.nativeElement.querySelector('#confirm-delete').click();
        else save(f);
        const pending = request(
          kind === 'create' ? 'POST' : kind === 'edit' ? 'PATCH' : 'DELETE',
          kind === 'create' ? '/api/v1/events' : '/api/v1/events/' + id(1),
        );
        if (kind !== 'delete') {
          f.nativeElement.querySelector('#event-modal .close-button').click();
          await stable(f);
          button(f, 'Descartar edição').click();
        }
        await stable(f);
        failure(pending, status);
        await stable(f);
        expect(f.componentInstance.blocked()).toBeFalse();
        expect(f.componentInstance.busy()).toBeFalse();
        expect(f.componentInstance.state()).toBe(status === 404 ? 'denied' : 'invalid');
        expect(f.componentInstance.message()).toContain(
          status === 404 ? 'Ação não permitida' : 'Dados inválidos',
        );
        expect(f.nativeElement.querySelector('#event-modal').open).toBeFalse();
        expect(f.nativeElement.querySelector('#confirm-inactivate').open).toBeFalse();
        await f.componentInstance.openEditor();
        await stable(f);
        expect(f.nativeElement.querySelector('#event-modal').open).toBeTrue();
        http.expectNone('/api/v1/events');
        f.destroy();
      }
    }
  });
  it('D-046 DELETE 202/200 remains unknown until a GET confirms inactive or permits a new explicit decision', async () => {
    for (const status of [202, 200]) {
      const { f } = await create();
      f.componentInstance.askDeactivate(event());
      await stable(f);
      f.nativeElement.querySelector('#confirm-delete').click();
      request('DELETE', '/api/v1/events/' + id(1)).flush(status === 200 ? {} : null, {
        status,
        statusText: status === 202 ? 'Accepted' : 'OK',
      });
      await stable(f);
      // Drain only an erroneous eager refresh during red; it is itself a failed assertion.
      const eager = http.match((q) => q.method === 'GET' && q.url === '/api/v1/events');
      eager.forEach((r) => r.flush(page([])));
      await stable(f);
      expect(eager).toHaveSize(0);
      expect(f.componentInstance.saved()).toBeFalse();
      expect(f.componentInstance.blocked()).toBeTrue();
      expect(f.componentInstance.message()).toContain('Resultado desconhecido');
      if (!f.componentInstance.blocked()) {
        f.destroy();
        continue;
      }
      const recovery = f.componentInstance.recover();
      const current = { ...event(), state: status === 202 ? 'inactive' : 'active', version: 2 };
      request('GET', '/api/v1/events/' + id(1)).flush(envelope(current));
      await stable(f);
      await refresh(f, status === 202 ? [] : [current]);
      await recovery;
      await stable(f);
      expect(f.componentInstance.blocked()).toBeFalse();
      expect(f.componentInstance.message()).toContain(
        status === 202 ? 'Estado observado: evento inativo' : 'Estado observado: evento ativo',
      );
      expect(f.componentInstance.message()).toContain(
        'O resultado do envio original continua desconhecido',
      );
      expect(f.nativeElement.querySelector('#confirm-inactivate').open).toBeFalse();
      if (status === 200) {
        f.componentInstance.askDeactivate(current);
        await stable(f);
        expect(f.nativeElement.querySelector('#confirm-inactivate').open).toBeTrue();
      }
      http.expectNone((q) => q.method === 'DELETE');
      f.destroy();
    }
  });
});
