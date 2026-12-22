import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, Type, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { baseUrlInterceptor } from '../../core/interceptors/base-url.interceptor';
import { AuthService } from '../../core/services/auth.service';
import { clearBrowserSessionFixture, synchronousSessionLocks } from '../../core/services/session-lock.testing';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { AcademicRecordsComponent } from '../../features/academic-records/academic-records.component';
import { AcademicStructureComponent } from '../../features/academic-structure/academic-structure.component';
import { SchoolEvent, weekday } from '../../features/events/events-api.service';
import { EventsComponent } from '../../features/events/events.component';
import { LessonsComponent } from '../../features/lessons/lessons.component';
import { SchedulesComponent } from '../../features/schedules/schedules.component';
import { PeopleComponent } from '../../features/users/pages/people/people.component';
import { RecordModalComponent } from './record-modal/record-modal.component';

@Component({
  imports: [RecordModalComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <main #destination tabindex="-1">
      <h1>Destino</h1>
      <button id="destination-action" type="button">Consultar destino</button>
    </main>
    <button id="source-opener" type="button" (click)="opened.set(true)">Editar origem</button>
    <app-record-modal
      identity="cleanup-editor"
      title="Editar origem"
      [opened]="opened()"
      [draftChanged]="!!draft()"
      [fallbackFocus]="destination"
      [restoreOpenerFocus]="authorized()"
      [state]="authorized() ? 'unknown' : 'ready'"
      [message]="authorized() ? 'Resultado da origem pendente.' : ''"
      [recoveryLabel]="authorized() ? 'Consultar resultado' : ''"
      (closeRequested)="discardLocal()"
    >
      <input aria-label="Rascunho" data-modal-initial-focus [value]="draft()" />
    </app-record-modal>
    @if (authorized()) {
      <button id="retained-recovery" type="button">Recuperar operação original</button>
    }
  `,
})
class CleanupHost {
  readonly authorized = signal(true);
  readonly opened = signal(false);
  readonly draft = signal('Edição local da origem');

  constructor() {
    inject(AuthService).contextChanged.pipe(takeUntilDestroyed()).subscribe(() => this.invalidate());
  }

  discardLocal(): void {
    this.opened.set(false);
    this.draft.set('');
  }

  invalidate(): void {
    this.authorized.set(false);
    this.discardLocal();
  }
}

describe('FEAT-010/F03 — proteção compartilhada nos consumidores existentes', () => {
  const origin = 'http://draft-consumers.test';
  const schoolId = '91111111-1111-4111-8111-111111111111';
  const personId = '92222222-2222-4222-8222-222222222222';
  const membershipId = '93333333-3333-4333-8333-333333333333';
  const email = 'manager@example.test';
  const accessToken = 'synthetic.' + btoa(JSON.stringify({ email })) + '.signature';
  const membership = {
    id: membershipId,
    personId,
    person: { id: personId, displayName: 'Gestor de teste' },
    email,
    role: 'master',
    state: 'active',
    effectiveAt: '2026-11-01T00:00:00Z',
    endedAt: null,
    version: 1,
  };
  let http: HttpTestingController;
  let auth: AuthService;

  beforeEach(async () => {
    clearBrowserSessionFixture(origin);
    await TestBed.configureTestingModule({
      imports: [
        AcademicRecordsComponent,
        CleanupHost,
        AcademicStructureComponent,
        EventsComponent,
        LessonsComponent,
        SchedulesComponent,
        PeopleComponent,
      ],
      providers: [
        provideRouter([{ path: 'login', component: CleanupHost }]),
        provideHttpClient(
          withXhr(),
          withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor]),
        ),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: origin },
        synchronousSessionLocks,
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    auth.setSession({ accessToken, expiresIn: 900, context: { organizationId: schoolId, role: 'master' } });
  });

  afterEach(() => clearBrowserSessionFixture(origin));
  afterEach(() => http.verify());

  function flushReads(events: readonly SchoolEvent[] = []): void {
    for (const request of http.match((req) => req.method === 'GET')) {
      expect(request.request.headers.get('Authorization')).toBe('Bearer ' + accessToken);
      const url = request.request.url;
      const data = url.endsWith('/memberships') ? [membership] : url.endsWith('/events') ? events : [];
      request.flush({ data, page: { next: null } });
    }
  }

  async function render<T>(fixture: ComponentFixture<T>): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function mount<T>(
    component: Type<T>,
    events?: readonly SchoolEvent[],
  ): Promise<ComponentFixture<T>> {
    const fixture = TestBed.createComponent(component);
    fixture.detectChanges();
    flushReads(events);
    await render(fixture);
    return fixture;
  }

  function button(root: HTMLElement, label: string): HTMLButtonElement {
    return [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent?.trim() === label,
    )!;
  }

  async function exerciseEditor<T>(
    component: Type<T>,
    launcher: string,
    modalId: string,
    field: (page: T) => { read: () => string; update: (value: string) => void },
    value = 'Rascunho sintético',
  ): Promise<void> {
    const fixture = await mount(component);
    const root = fixture.nativeElement as HTMLElement;
    const trigger = button(root, launcher);
    trigger.focus();
    trigger.click();
    fixture.detectChanges();
    flushReads();
    await render(fixture);

    const editor = root.querySelector<HTMLDialogElement>(modalId)!;
    const draft = field(fixture.componentInstance);
    const baseline = draft.read();
    draft.update(value);
    fixture.detectChanges();

    const close = editor.querySelector<HTMLButtonElement>('.close-button')!;
    (button(editor, 'Cancelar') ?? close).click();
    const confirmation = editor.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(confirmation.open).toBeTrue();
    button(confirmation, 'Continuar editando').click();
    expect(editor.open).toBeTrue();
    expect(draft.read()).toBe(value);

    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    button(confirmation, 'Descartar edição').click();
    await render(fixture);
    expect(editor.open).toBeFalse();
    expect(draft.read()).toBe(baseline);
    expect(document.activeElement).toBe(trigger);

    trigger.click();
    fixture.detectChanges();
    flushReads();
    await render(fixture);
    draft.update(value);
    fixture.detectChanges();
    const reopened = root.querySelector<HTMLDialogElement>(modalId)!;
    reopened.querySelector<HTMLButtonElement>('.close-button')!.click();
    expect(reopened.querySelector('dialog[open]')).not.toBeNull();
    auth.clearToken();
    await render(fixture);
    expect(root.querySelector('dialog[open]')).toBeNull();
    expect(draft.read()).toBe(baseline);
    http.expectNone((request) => request.method !== 'GET');
  }

  describe('FEAT-017 AC-003', () => {
    async function openDiscard(): Promise<ComponentFixture<CleanupHost>> {
      const fixture = await mount(CleanupHost);
      const root = fixture.nativeElement as HTMLElement;
      const opener = root.querySelector<HTMLButtonElement>('#source-opener')!;
      opener.focus();
      opener.click();
      await render(fixture);
      button(root.querySelector('#cleanup-editor')!, 'Fechar').click();
      expect(root.querySelector('app-discard-confirmation dialog[open]')).not.toBeNull();
      return fixture;
    }

    for (const event of ['troca', 'saída', 'expiração', 'revogação']) {
      it(`prioriza a limpeza por ${event} e retoma o foco no destino`, async () => {
        const fixture = await openDiscard();
        const root = fixture.nativeElement as HTMLElement;
        const opener = root.querySelector<HTMLButtonElement>('#source-opener')!;
        const restored = jasmine.createSpy('foco da origem');
        opener.addEventListener('focus', restored);
        root.querySelector<HTMLDialogElement>('#cleanup-editor')!
          .addEventListener('focusin', restored);

        switch (event) {
          case 'troca':
            auth.beginContextTransition().subscribe();
            break;
          case 'saída':
            auth.logout().subscribe();
            http.expectOne({ method: 'DELETE', url: origin + '/api/v1/auth/sessions/current' })
              .flush(null, { status: 204, statusText: 'No Content' });
            break;
          case 'expiração':
            auth.expire();
            break;
          case 'revogação':
            fixture.componentInstance.invalidate();
            break;
        }
        await render(fixture);
        expect(root.querySelector('dialog[open]')).toBeNull();
        expect(root.querySelector('#retained-recovery')).toBeNull();
        expect(root.querySelector('app-state-banner button')).toBeNull();
        expect(root.querySelector('input')?.value).toBe('');
        const destination = root.querySelector('main');
        expect(document.activeElement).toBe(destination);
        expect(destination?.querySelector('button')).toBe(root.querySelector<HTMLButtonElement>('#destination-action'));
        expect(restored).not.toHaveBeenCalled();
        http.expectNone(() => true);
      });
    }

    it('descarta a edição local e preserva a recuperação ainda autorizada', async () => {
      const fixture = await openDiscard();
      const root = fixture.nativeElement as HTMLElement;
      button(root, 'Descartar edição').click();
      await render(fixture);
      expect(root.querySelector('dialog[open]')).toBeNull();
      expect(root.querySelector('#retained-recovery')).not.toBeNull();
      expect(document.activeElement).toBe(root.querySelector('#source-opener'));
      http.expectNone(() => true);
    });
  });

  it('AC-R12-001-01/02/03 — Estrutura protege o formulário de disciplina', async () => {
    await exerciseEditor(AcademicStructureComponent, 'Criar disciplina', '#academic-editor', (page) => ({
      read: () => page.subjectForm.controls.name.value,
      update: (value) => page.subjectForm.controls.name.setValue(value),
    }));
  });

  it('AC-R12-001-01/02/03 — Aulas protege o formulário de aula', async () => {
    await exerciseEditor(LessonsComponent, 'Criar aula', '#lesson-editor', (page) => ({
      read: () => page.form.controls.name.value,
      update: (value) => page.form.controls.name.setValue(value),
    }));
  });

  it('AC-R12-001-01/02/03 — Grades protege a seleção do formulário de criação', async () => {
    await exerciseEditor(
      SchedulesComponent,
      'Criar grade',
      '#schedule-editor',
      (page) => ({
        read: () => page.form.controls.curriculumId.value,
        update: (value) => page.form.controls.curriculumId.setValue(value),
      }),
      '94444444-4444-4444-8444-444444444444',
    );
  });

  it('AC-R12-001-01/02/03 — Rotina protege o formulário de avaliação', async () => {
    await exerciseEditor(AcademicRecordsComponent, 'Criar avaliação', '#academic-record-modal', (page) => ({
      read: () => page.model.evaluationForm.controls.type.value,
      update: (value) => page.model.evaluationForm.controls.type.setValue(value),
    }));
  });

  for (const [scheme, surface, divider] of [
    ['light', 'rgb(255, 255, 255)', 'rgb(212, 219, 233)'],
    ['dark', 'rgb(26, 34, 51)', 'rgb(64, 80, 108)'],
  ] as const) {
    it(`FEAT-024/F02 — abre menu e editor da lista real de Eventos no tema ${scheme}`, async () => {
      const eventDate = '2099-12-01';
      const record: SchoolEvent = {
        id: '95555555-5555-4555-8555-555555555555',
        creatorId: personId,
        creator: { id: personId, displayName: 'Gestor de teste' },
        name: 'Mostra sintética',
        occurredOn: eventDate,
        weekday: weekday(eventDate),
        startTime: '10:00',
        type: 'Encontro',
        place: 'Sala A',
        state: 'active',
        version: 1,
      };
      const documentRoot = document.documentElement;
      const previousTheme = documentRoot.getAttribute('data-theme');
      documentRoot.setAttribute('data-theme', scheme);
      try {
        const fixture = await mount(EventsComponent, [record]);
        const root = fixture.nativeElement as HTMLElement;
        const menuTrigger = root.querySelector<HTMLButtonElement>(
          'app-record-list [aria-haspopup="menu"]',
        )!;
        const menu = document.getElementById(menuTrigger.getAttribute('aria-controls')!)!;
        menuTrigger.focus();
        menuTrigger.click();
        await render(fixture);

        expect(menuTrigger.getAttribute('matButton')).toBe('outlined');
        expect(menu.matches(':popover-open')).toBeTrue();
        expect(getComputedStyle(menu).backgroundColor).toBe(surface);
        expect(getComputedStyle(menu).borderTopColor).toBe(divider);
        const edit = button(menu, 'Editar');
        expect(document.activeElement).toBe(edit);
        edit.click();
        http.expectOne(origin + '/api/v1/events/' + record.id).flush({
          data: record,
          meta: { version: record.version },
        });
        await render(fixture);

        const editor = root.querySelector<HTMLDialogElement>('#event-modal')!;
        expect(menu.matches(':popover-open')).toBeFalse();
        expect(editor.open).toBeTrue();
        expect(getComputedStyle(editor).colorScheme).toBe(scheme);
        expect(getComputedStyle(editor).backgroundColor).toBe(surface);
        expect(editor.contains(document.activeElement)).toBeTrue();
        const name = fixture.componentInstance.form.controls.name;
        name.setValue('Novo rascunho sintético');
        await render(fixture);

        editor.dispatchEvent(new Event('cancel', { cancelable: true }));
        await render(fixture);
        const confirmation = editor.querySelector<HTMLDialogElement>('dialog[open]')!;
        expect(confirmation.open).toBeTrue();
        expect(document.activeElement).toBe(button(confirmation, 'Continuar editando'));
        confirmation.dispatchEvent(new Event('cancel', { cancelable: true }));
        await render(fixture);
        expect(confirmation.open).toBeFalse();
        expect(name.value).toBe('Novo rascunho sintético');

        auth.clearToken();
        await render(fixture);
        expect(editor.open).toBeFalse();
        expect(name.value).toBe('');
        http.expectNone((request) => request.method !== 'GET');
      } finally {
        if (previousTheme === null) documentRoot.removeAttribute('data-theme');
        else documentRoot.setAttribute('data-theme', previousTheme);
      }
    });
  }

  it('AC-R12-001-01/02/03 — Eventos usa o diálogo compartilhado e restaura o foco', async () => {
    const fixture = await mount(EventsComponent);
    const root = fixture.nativeElement as HTMLElement;
    const trigger = button(root, 'Criar evento');
    trigger.focus();
    trigger.click();
    await render(fixture);

    const editor = root.querySelector<HTMLDialogElement>('#event-modal')!;
    const confirmation = root
      .querySelector('#event-modal-discard-title')!
      .closest('dialog')!;
    const name = fixture.componentInstance.form.controls.name;
    name.setValue('Mostra sintética');
    fixture.detectChanges();
    const cancel = button(editor, 'Cancelar');
    cancel.focus();
    cancel.click();
    await render(fixture);

    expect(confirmation.open).toBeTrue();
    expect(document.activeElement).toBe(button(confirmation, 'Continuar editando'));
    confirmation.dispatchEvent(new Event('cancel', { cancelable: true }));
    await render(fixture);
    expect(confirmation.open).toBeFalse();
    expect(editor.open).toBeTrue();
    expect(name.value).toBe('Mostra sintética');
    expect(document.activeElement).toBe(cancel);

    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    await render(fixture);
    expect(confirmation.open).toBeTrue();
    button(confirmation, 'Descartar edição').click();
    await render(fixture);
    expect(confirmation.open).toBeFalse();
    expect(editor.open).toBeFalse();
    expect(name.value).toBe('');
    expect(document.activeElement).toBe(trigger);

    trigger.click();
    await render(fixture);
    name.setValue('Outro rascunho sintético');
    fixture.detectChanges();
    button(editor, 'Cancelar').click();
    await render(fixture);
    expect(confirmation.open).toBeTrue();
    auth.clearToken();
    await render(fixture);
    expect(confirmation.open).toBeFalse();
    expect(editor.open).toBeFalse();
    expect(name.value).toBe('');
    http.expectNone((request) => request.method !== 'GET');
  });

  it('AC-R12-001-02/03 — Pessoas preserva a etapa e limpa o wizard ao perder o contexto', async () => {
    const fixture = await mount(PeopleComponent);
    const root = fixture.nativeElement as HTMLElement;
    button(root, 'Adicionar').click();
    const people = fixture.componentInstance;
    people.patchDraft({ mode: 'partial', firstName: 'Rascunho sintético' });
    people.step.set(3);
    fixture.detectChanges();
    const editor = root.querySelector<HTMLDialogElement>('#people-editor')!;
    editor.dispatchEvent(new Event('cancel', { cancelable: true }));
    await render(fixture);
    const confirmation = root.querySelector<HTMLDialogElement>('app-discard-confirmation dialog')!;
    expect(confirmation.open).toBeTrue();
    button(confirmation, 'Continuar editando').click();
    await render(fixture);
    expect(confirmation.open).toBeFalse();
    expect(editor.open).toBeTrue();
    expect(people.open()).toBeTrue();
    expect(people.step()).toBe(3);
    expect(people.draft.firstName).toBe('Rascunho sintético');

    auth.clearToken();
    await render(fixture);
    expect(people.open()).toBeFalse();
    expect(people.draft.firstName).toBe('');
    http.expectNone((request) => request.method !== 'GET');
  });
});
