import { HttpClient, provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { ThemeService } from '../../core/services/theme.service';
import { ThemeToggleComponent } from './theme-toggle/theme-toggle.component';
import { ContextBadgeComponent } from './context-badge/context-badge.component';
import { ListFilterComponent } from './list-filter/list-filter.component';
import { RecordActionsComponent, RecordAction } from './record-actions/record-actions.component';
import { RecordListComponent } from './record-list/record-list.component';
import {
  ModalCloseOrigin,
  ModalVariant,
  RecordModalComponent,
} from './record-modal/record-modal.component';
import {
  NoticeTone,
  PresentationState,
  StateBannerComponent,
} from './state-banner/state-banner.component';

@Component({
  selector: 'app-foundation-consumer',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    ContextBadgeComponent,
    ListFilterComponent,
    RecordActionsComponent,
    RecordListComponent,
    RecordModalComponent,
    StateBannerComponent,
    ThemeToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <app-theme-toggle descriptionId="foundation-theme-description" />
    <button matButton="filled" type="button">Salvar</button>
    <mat-form-field appearance="outline">
      <mat-label>Nome completo</mat-label>
      <input matInput [formControl]="name" />
      <mat-hint>Use o nome de cadastro.</mat-hint>
    </mat-form-field>
    <app-context-badge organization="Escola sintética" role="master" />
    <app-list-filter
      [disabled]="filterDisabled()"
      [busy]="filterBusy()"
      (filterSubmitted)="submitted = filter.value"
      (clearRequested)="filter.setValue('')"
    >
      <label>
        Nome
        <input
          [formControl]="filter"
          [attr.aria-invalid]="filterInvalid() || null"
          [readOnly]="filterReadonly()"
        />
      </label>
    </app-list-filter>
    <app-record-list label="Registros sintéticos" [state]="listState()">
      <h2 listHeader>Registros</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">Nome</th>
            <th scope="col">Ações</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Ana Martins</td>
            <td>
              <app-record-actions
                identity="ana"
                recordLabel="Ana Martins"
                [actions]="actions()"
                (actionSelected)="selected = $event"
              />
            </td>
          </tr>
        </tbody>
      </table>
      <span listState>
        @switch (listState()) {
          @case ('loading') {
            Carregando registros.
          }
          @case ('empty') {
            Sem registros disponíveis.
          }
          @case ('error') {
            A consulta falhou.
          }
          @case ('denied') {
            A consulta foi recusada.
          }
          @case ('expired') {
            A consulta expirou.
          }
        }
      </span>
      <button listPagination type="button" (click)="page = page + 1">Próxima página</button>
    </app-record-list>
    <button class="opener" type="button" (click)="open.set(true)">Editar Ana</button>
    <app-record-modal
      #modal
      identity="ana-edit"
      title="Editar registro"
      context="Escola sintética · Ana Martins"
      [opened]="open()"
      [variant]="variant()"
      [state]="state()"
      [tone]="tone()"
      [message]="message()"
      recoveryLabel="Consultar registro"
      (recoveryRequested)="recoveries = recoveries + 1"
      (closeRequested)="requestClose($event)"
      (closed)="closedCount = closedCount + 1; draft.setValue('')"
    >
      <p modalSteps>Etapa 1 de 2</p>
      <form class="form-grid" (submit)="$event.preventDefault()">
        <label>Nome <input data-modal-initial-focus [formControl]="draft" /></label>
        <label>Identidade <input value="ana" readonly /></label>
      </form>
      <button modalActions data-modal-cancel type="button" (click)="modal.requestClose()">
        Cancelar
      </button>
      <button
        modalActions
        type="button"
        (click)="message.set('Registro salvo.'); state.set('ready'); tone.set('success')"
      >
        Salvar
      </button>
    </app-record-modal>
    <app-state-banner
      [state]="state()"
      [message]="message()"
      recoveryLabel="Consultar novamente"
      (recoveryRequested)="recoveries = recoveries + 1"
    />
  `,
})
class FoundationConsumer {
  readonly name = new FormControl('', { nonNullable: true });
  readonly filter = new FormControl('', { nonNullable: true });
  readonly draft = new FormControl('Ana Martins', { nonNullable: true });
  readonly filterDisabled = signal(false);
  readonly filterBusy = signal(false);
  readonly filterInvalid = signal(false);
  readonly filterReadonly = signal(false);
  readonly actions = signal<readonly RecordAction[]>([
    { id: 'view', label: 'Consultar' },
    { id: 'edit', label: 'Editar', disabled: true },
    { id: 'delete', label: 'Remover', tone: 'danger' },
  ]);
  readonly open = signal(false);
  readonly variant = signal<ModalVariant>('edit');
  readonly state = signal<PresentationState>('ready');
  readonly message = signal('');
  readonly tone = signal<NoticeTone | undefined>(undefined);
  readonly listState = signal<'ready' | 'loading' | 'empty' | 'error' | 'denied' | 'expired'>(
    'ready',
  );
  submitted = '';
  selected = '';
  page = 0;
  recoveries = 0;
  closedCount = 0;
  closeOrigin: ModalCloseOrigin | null = null;
  requestClose(origin: ModalCloseOrigin): void {
    this.closeOrigin = origin;
    this.open.set(false);
  }
}

describe('PRD — F0 real presentation components composed by a typed consumer', () => {
  let fixture: ComponentFixture<FoundationConsumer>;
  let host: FoundationConsumer;
  let previousDocumentTheme: string | null;
  let systemMedia: EventTarget & { matches: boolean };
  const query = <T extends HTMLElement = HTMLElement>(selector: string): T =>
    fixture.nativeElement.querySelector(selector) as T;
  const all = <T extends HTMLElement = HTMLElement>(selector: string): T[] =>
    Array.from(fixture.nativeElement.querySelectorAll(selector));
  async function stable(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
  }
  async function openModal(variant: ModalVariant = 'edit'): Promise<HTMLDialogElement> {
    host.variant.set(variant);
    await stable();
    const opener = query<HTMLButtonElement>('.opener');
    opener.focus();
    opener.click();
    await stable();
    return query<HTMLDialogElement>('dialog');
  }
  beforeEach(async () => {
    previousDocumentTheme = document.documentElement.getAttribute('data-theme');
    systemMedia = Object.assign(new EventTarget(), { matches: false });
    const matchMedia = window.matchMedia.bind(window);
    spyOn(window, 'matchMedia').and.callFake((query) =>
      query === '(prefers-color-scheme: dark)'
        ? (systemMedia as MediaQueryList)
        : matchMedia(query),
    );
    await TestBed.configureTestingModule({ imports: [FoundationConsumer] }).compileComponents();
    fixture = TestBed.createComponent(FoundationConsumer);
    host = fixture.componentInstance;
    await stable();
  });
  afterEach(() => {
    fixture.destroy();
    if (previousDocumentTheme === null) document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', previousDocumentTheme);
  });

  it('projects context, semantic records, pagination and typed filter controls', async () => {
    expect(query('app-context-badge').textContent).toContain('Escola sintética · master');
    expect(query('app-record-list th').textContent).toBe('Nome');
    const input = query<HTMLInputElement>('app-list-filter input');
    input.value = 'Ana';
    input.dispatchEvent(new Event('input'));
    await stable();
    query<HTMLFormElement>('app-list-filter form').dispatchEvent(
      new Event('submit', { cancelable: true }),
    );
    expect(host.submitted).toBe('Ana');
    all<HTMLButtonElement>('app-list-filter button')[1].click();
    expect(host.filter.value).toBe('');
    query<HTMLButtonElement>('[listPagination]').click();
    expect(host.page).toBe(1);
  });
  it('reflects projected field state and stops filtering while busy', async () => {
    const input = query<HTMLInputElement>('app-list-filter input');
    host.filterInvalid.set(true);
    await stable();
    const error = getComputedStyle(input).getPropertyValue('--color-error').trim();
    const sample = document.createElement('span');
    sample.style.color = error;
    fixture.nativeElement.append(sample);
    expect(getComputedStyle(input).borderTopColor).toBe(getComputedStyle(sample).color);
    sample.remove();

    host.filterInvalid.set(false);
    host.filterReadonly.set(true);
    await stable();
    expect(getComputedStyle(input).borderTopStyle).toBe('dashed');
    host.filterReadonly.set(false);
    host.filterBusy.set(true);
    await stable();
    const form = query<HTMLFormElement>('app-list-filter form');
    expect(form.getAttribute('aria-busy')).toBe('true');
    expect(input.matches(':disabled')).toBeTrue();
    host.filter.setValue('Não enviar');
    form.requestSubmit();
    query<HTMLButtonElement>('app-list-filter button[type=button]').click();
    expect(host.submitted).toBe('');
    expect(host.filter.value).toBe('Não enviar');
  });
  it('projects consumer selection and prevents a pending action from being invoked', async () => {
    host.actions.set([{ id: 'toggle', label: 'Fixar', pressed: false }]);
    await stable();
    const direct = query<HTMLButtonElement>('app-record-actions button');
    expect(direct.getAttribute('aria-pressed')).toBe('false');

    host.actions.set([{ id: 'toggle', label: 'Fixar', pressed: true, pending: true }]);
    await stable();
    expect(direct.getAttribute('aria-pressed')).toBe('true');
    expect(direct.getAttribute('aria-busy')).toBe('true');
    expect(direct.disabled).toBeTrue();
    direct.click();
    expect(host.selected).toBe('');

    host.actions.set([
      { id: 'toggle', label: 'Fixar', pressed: true },
      { id: 'blocked', label: 'Aguardando', pending: true },
    ]);
    await stable();
    query<HTMLButtonElement>('.action-trigger').click();
    const selected = query('[role=menuitemcheckbox]');
    expect(selected.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(selected);
    expect(query<HTMLButtonElement>('[role=menuitem]').disabled).toBeTrue();
    expect(query('.record-scroll').tabIndex).toBe(0);
  });
  it('uses native modal layer, accessible title/context and initial field focus', async () => {
    const dialog = await openModal();
    expect(dialog.open).toBeTrue();
    expect(dialog.matches(':modal')).toBeTrue();
    expect(dialog.getAttribute('aria-labelledby')).toBe('ana-edit-title');
    expect(dialog.getAttribute('aria-describedby')).toBe('ana-edit-context');
    expect(document.activeElement).toBe(query('[data-modal-initial-focus]'));
    expect(query('[modalSteps]').textContent).toBe('Etapa 1 de 2');
  });
  it('shares the effective theme between the control, document and native dialog', async () => {
    const themeKey = 'schoolproject.theme';
    const originalSetItem = Storage.prototype.setItem;
    const previousPreference = localStorage.getItem(themeKey);
    const theme = TestBed.inject(ThemeService);
    const button = query<HTMLButtonElement>('app-theme-toggle button');
    const description = query('#foundation-theme-description');
    const changeSystem = (dark: boolean) => {
      systemMedia.matches = dark;
      systemMedia.dispatchEvent(new MediaQueryListEvent('change', { matches: dark }));
    };

    try {
      theme.setPreference(null);
      await stable();
      expect(button.textContent).toContain('Modo claro');
      expect(button.getAttribute('aria-describedby')).toBe(description.id);
      expect(description.textContent).toContain('Alternar para o modo escuro');
      expect(getComputedStyle(button).borderTopColor).toBe('rgb(104, 117, 143)');
      const primaryAction = query('button[matButton="filled"]');
      const materialInput = query<HTMLInputElement>('input[matInput]');
      expect(getComputedStyle(primaryAction).backgroundColor).toBe('rgb(41, 70, 165)');
      expect(getComputedStyle(materialInput).colorScheme).toBe('light');
      const hint = document.getElementById(materialInput.getAttribute('aria-describedby') ?? '');
      expect(hint?.textContent).toContain('Use o nome de cadastro.');
      materialInput.value = 'Ana Martins';
      materialInput.dispatchEvent(new Event('input'));
      expect(host.name.value).toBe('Ana Martins');
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);

      changeSystem(true);
      await stable();
      expect(document.documentElement.dataset['theme']).toBe('dark');
      expect(button.textContent).toContain('Modo escuro');
      expect(description.textContent).toContain('Alternar para o modo claro');
      getComputedStyle(button).getPropertyValue('border-top-color');
      getComputedStyle(primaryAction).getPropertyValue('background-color');
      const transitions = [...button.getAnimations(), ...primaryAction.getAnimations()];
      await Promise.all(transitions.map((transition) => transition.finished));
      expect(getComputedStyle(button).borderTopColor).toBe('rgb(148, 161, 191)');
      expect(getComputedStyle(primaryAction).backgroundColor).toBe('rgb(182, 198, 255)');
      expect(getComputedStyle(materialInput).colorScheme).toBe('dark');
      expect(materialInput.value).toBe('Ana Martins');

      button.focus();
      button.click();
      expect(document.documentElement.dataset['theme']).toBe('light');
      changeSystem(false);
      changeSystem(true);
      await stable();
      expect(theme.theme()).toBe('light');
      expect(button.textContent).toContain('Modo claro');
      expect(document.activeElement).toBe(button);
      expect(localStorage.getItem(themeKey)).toBe('light');

      const dialog = await openModal();
      expect(getComputedStyle(dialog).colorScheme).toBe('light');
      spyOn(Storage.prototype, 'setItem').and.throwError('Storage unavailable');
      expect(() => theme.setPreference('dark')).not.toThrow();
      expect(document.documentElement.dataset['theme']).toBe('dark');
      expect(getComputedStyle(dialog).colorScheme).toBe('dark');
      expect(document.activeElement).toBe(query('[data-modal-initial-focus]'));
    } finally {
      if (previousPreference === null) localStorage.removeItem(themeKey);
      else Reflect.apply(originalSetItem, localStorage, [themeKey, previousPreference]);
    }
  });

  it('renders approved control boundaries and primary text in both themes', async () => {
    const previousTheme = document.documentElement.getAttribute('data-theme');
    await openModal();
    try {
      for (const [theme, controlBorder, divider, primary, onPrimary] of [
        [
          'light',
          'rgb(104, 117, 143)',
          'rgb(212, 219, 233)',
          'rgb(41, 70, 165)',
          'rgb(255, 255, 255)',
        ],
        [
          'dark',
          'rgb(148, 161, 191)',
          'rgb(64, 80, 108)',
          'rgb(182, 198, 255)',
          'rgb(21, 36, 81)',
        ],
      ]) {
        document.documentElement.setAttribute('data-theme', theme);
        const filterInput = query<HTMLInputElement>('app-list-filter input');
        const submit = getComputedStyle(query('app-list-filter button[type=submit]'));
        expect(getComputedStyle(filterInput).borderTopColor).toBe(controlBorder);
        expect(getComputedStyle(query('.close-button')).borderTopColor).toBe(controlBorder);
        const trigger = query('.action-trigger');
        getComputedStyle(trigger).getPropertyValue('border-top-color');
        await Promise.all(trigger.getAnimations().map((transition) => transition.finished));
        expect(getComputedStyle(trigger).borderTopColor).toBe(controlBorder);
        expect(getComputedStyle(query('dialog input[readonly]')).borderTopColor).toBe(divider);
        expect(submit.backgroundColor).toBe(primary);
        expect(submit.borderTopColor).toBe(primary);
        expect(submit.color).toBe(onPrimary);
        host.filterDisabled.set(true);
        await stable();
        expect(getComputedStyle(filterInput).borderTopColor).toBe(divider);
        host.filterDisabled.set(false);
        await stable();
      }
    } finally {
      if (previousTheme === null) document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme', previousTheme);
    }
  });
  it('retains modal/draft after success, error and unknown; emits recovery without changing business state', async () => {
    const dialog = await openModal();
    all<HTMLButtonElement>('[modalActions]')[1].click();
    await stable();
    expect(dialog.open).toBeTrue();
    expect(host.draft.value).toBe('Ana Martins');
    expect(query('dialog app-state-banner').textContent).toContain('Registro salvo.');
    expect(query('dialog .notice').getAttribute('data-tone')).toBe('success');
    host.tone.set(undefined);
    host.state.set('error');
    host.message.set('Falha ao salvar.');
    await stable();
    expect(dialog.open).toBeTrue();
    expect(query('dialog [role=alert]').textContent).toContain('Falha ao salvar.');
    host.state.set('unknown');
    host.message.set('Resultado desconhecido. Consulte antes de repetir.');
    await stable();
    query<HTMLButtonElement>('dialog app-state-banner button').click();
    expect(host.recoveries).toBe(1);
    expect(dialog.open).toBeTrue();
    expect(host.draft.value).toBe('Ana Martins');
  });
  it('requests Escape close, emits actual closure once and returns focus with consumer cleanup', async () => {
    const dialog = await openModal();
    const event = new Event('cancel', { cancelable: true });
    const closed = new Promise<void>((resolve) =>
      dialog.addEventListener('close', () => resolve(), { once: true }),
    );
    dialog.dispatchEvent(event);
    await stable();
    await closed;
    await stable();
    expect(event.defaultPrevented).toBeTrue();
    expect(host.closeOrigin).toBe('escape');
    expect(dialog.open).toBeFalse();
    expect(host.closedCount).toBe(1);
    expect(document.activeElement).toBe(query('.opener'));
    expect(host.draft.value).toBe('');
  });
  it('does not dismiss on backdrop and permits explicit closure during loading', async () => {
    const dialog = await openModal();
    dialog.click();
    await stable();
    expect(dialog.open).toBeTrue();
    host.state.set('loading');
    await stable();
    query<HTMLButtonElement>('.close-button').click();
    await stable();
    expect(host.closeOrigin).toBe('button');
    expect(dialog.open).toBeFalse();
    expect(document.activeElement).toBe(query('.opener'));
  });
  it('focuses Cancelar in confirmation and preserves create/edit/wizard variants', async () => {
    const dialog = await openModal('confirmation');
    expect(document.activeElement).toBe(query('[data-modal-cancel]'));
    const style = getComputedStyle(dialog);
    expect(parseFloat(style.width)).toBeCloseTo(Math.min(36 * 16, window.innerWidth - 32), 0);
    expect(style.paddingTop).toBe('24px');
    expect(style.borderTopLeftRadius).toBe('14px');
    for (const variant of ['wizard', 'edit', 'create'] as const) {
      host.variant.set(variant);
      await stable();
      expect(dialog.dataset['variant']).toBe(variant);
      expect(dialog.open).toBeTrue();
    }
  });
  it('keeps the action menu anchored when its list scrolls', async () => {
    const trigger = query<HTMLButtonElement>('.action-trigger');
    const rect = spyOn(trigger, 'getBoundingClientRect').and.returnValue(
      new DOMRect(200, 50, 44, 44),
    );
    trigger.click();
    await stable();
    const menu = query<HTMLDivElement>('[role=menu]');
    const before = parseFloat(menu.style.top);
    rect.and.returnValue(new DOMRect(200, 90, 44, 44));
    query('.record-scroll').dispatchEvent(new Event('scroll'));
    expect(menu.matches(':popover-open')).toBeTrue();
    expect(parseFloat(menu.style.top) - before).toBe(40);
  });
  it('renders zero, one direct, or several grouped already-authorized actions', async () => {
    host.actions.set([]);
    await stable();
    expect(query('app-record-actions button')).toBeNull();
    host.actions.set([{ id: 'view', label: 'Consultar' }]);
    await stable();
    const direct = query<HTMLButtonElement>('app-record-actions button');
    expect(direct.getAttribute('matButton')).toBe('outlined');
    expect(direct.textContent?.trim()).toBe('Consultar');
    expect(direct.getAttribute('aria-label')).toBe('Consultar: Ana Martins');
    expect(query('[aria-haspopup=menu]')).toBeNull();
    direct.click();
    expect(host.selected).toBe('view');
    host.actions.set([
      { id: 'view', label: 'Consultar' },
      { id: 'delete', label: 'Remover', tone: 'danger' },
    ]);
    await stable();
    const trigger = query('[aria-haspopup=menu]');
    expect(trigger.getAttribute('matButton')).toBe('outlined');
    expect(trigger.getAttribute('aria-label')).toBe('Ações de Ana Martins');
  });
  it('opens a top-layer menu, skips disabled actions and supports arrows/Home/End/Escape with focus return', async () => {
    const trigger = query<HTMLButtonElement>('.action-trigger');
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    );
    await stable();
    const menu = query<HTMLDivElement>('[role=menu]');
    const buttons = all<HTMLButtonElement>('[role=menuitem]');
    expect(menu.matches(':popover-open')).toBeTrue();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(buttons[0]);
    for (const [key, index] of [
      ['ArrowDown', 2],
      ['Home', 0],
      ['End', 2],
    ] as const) {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(buttons[index]);
    }
    menu.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await stable();
    expect(menu.matches(':popover-open')).toBeFalse();
    expect(document.activeElement).toBe(trigger);
  });
  it('emits selected action identity and closes before consumer coordination', async () => {
    query<HTMLButtonElement>('.action-trigger').click();
    await stable();
    all<HTMLButtonElement>('[role=menuitem]')[2].click();
    await stable();
    expect(host.selected).toBe('delete');
    expect(query('[role=menu]').matches(':popover-open')).toBeFalse();
    expect(document.activeElement).toBe(query('.action-trigger'));
  });
  it('announces loading independently of the busy region and shows only the resolved list state', async () => {
    const status = query('app-record-list [role=status]');
    const results = query('app-record-list section');
    expect(status.textContent?.trim()).toBe('');
    expect(results.contains(status)).toBeFalse();
    for (const [state, message] of [
      ['loading', 'Carregando registros.'],
      ['empty', 'Sem registros disponíveis.'],
      ['loading', 'Carregando registros.'],
      ['ready', ''],
      ['error', 'A consulta falhou.'],
      ['denied', 'A consulta foi recusada.'],
      ['expired', 'A consulta expirou.'],
    ] as const) {
      host.listState.set(state);
      await stable();
      expect(query('app-record-list [role=status]')).toBe(status);
      expect(query('app-record-list table') !== null).toBe(state === 'ready');
      expect(status.getAttribute('data-state')).toBe(state);
      expect(status.textContent?.trim()).toBe(message);
      expect(results.getAttribute('aria-busy')).toBe(String(state === 'loading'));
    }
  });
  it('presents approved states with text/live roles while leaving modal policy to the consumer', async () => {
    await openModal();
    for (const state of [
      'ready',
      'loading',
      'empty',
      'error',
      'denied',
      'conflict',
      'unknown',
      'partial',
      'expired',
    ] as const) {
      host.state.set(state);
      host.message.set(`Estado: ${state}`);
      await stable();
      const banner = query('dialog .notice');
      expect(banner.textContent).toContain(`Estado: ${state}`);
      expect(banner.getAttribute('role')).toBe(
        ['error', 'denied', 'expired'].includes(state) ? 'alert' : 'status',
      );
      expect(query<HTMLDialogElement>('dialog').open).toBeTrue();
    }
  });
  describe('EDGE CASES — presentation boundaries', () => {
    it('does not steal focus when an already-closed modal is destroyed', async () => {
      const dialog = await openModal();
      const closed = new Promise<void>((resolve) =>
        dialog.addEventListener('close', () => resolve(), { once: true }),
      );
      query<HTMLButtonElement>('.close-button').click();
      await stable();
      await closed;
      const unrelated = document.createElement('button');
      document.body.append(unrelated);
      unrelated.focus();
      try {
        fixture.destroy();
        expect(document.activeElement).toBe(unrelated);
      } finally {
        unrelated.remove();
      }
    });

    it('does not submit disabled filters or emit disabled actions', async () => {
      host.filterDisabled.set(true);
      await stable();
      expect(query<HTMLFieldSetElement>('fieldset').disabled).toBeTrue();
      host.filter.setValue('não enviar');
      query<HTMLFormElement>('app-list-filter form').dispatchEvent(
        new Event('submit', { cancelable: true }),
      );
      expect(host.submitted).toBe('');
      host.actions.set([{ id: 'blocked', label: 'Indisponível', disabled: true }]);
      await stable();
      query<HTMLButtonElement>('app-record-actions button').click();
      expect(host.selected).toBe('');
    });
    it('closes the menu on Tab without trapping focus or choosing an action', async () => {
      query<HTMLButtonElement>('.action-trigger').click();
      await stable();
      const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      query('[role=menu]').dispatchEvent(event);
      await stable();
      expect(event.defaultPrevented).toBeFalse();
      expect(query('[role=menu]').matches(':popover-open')).toBeFalse();
      expect(host.selected).toBe('');
    });
    it('removes the open menu when authorized actions disappear and reflects native dismissal', async () => {
      const trigger = query<HTMLButtonElement>('.action-trigger');
      trigger.click();
      await stable();
      const menu = query<HTMLDivElement>('[role=menu]');
      menu.hidePopover();
      await stable();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      trigger.click();
      await stable();
      host.actions.set([]);
      await stable();
      expect(query('[role=menu]')).toBeNull();
      expect(host.selected).toBe('');
    });
  });
});


const receiptScenarios = [
  {
    writeUrl: '/api/v1/people/registrations',
    receiptUrl: '/api/v1/people/registrations/replay',
    key: 'synthetic-registration-receipt',
    unavailableCode: 'NOT_FOUND',
    request: {
      mode: 'partial',
      role: 'teacher',
      credential: { email: 'docente@example.test' },
      person: {
        name: { firstName: 'Docente', lastName: 'Exemplo' },
        address: {
          street: 'Rua Sintética',
          avenue: 'Bloco A',
          city: 'São Paulo',
          zip: '01001000',
          number: 10,
          state: 'SP',
        },
        birthday: '1990-01-01',
      },
    },
  },
  {
    writeUrl: '/api/v1/events',
    receiptUrl: '/api/v1/events/creation-receipts',
    key: 'synthetic-event-receipt',
    unavailableCode: 'EVENT_REPLAY_UNAVAILABLE',
    request: {
      name: 'Evento sintético',
      occurredOn: '2035-01-01',
      weekday: 'monday',
      startTime: '09:00',
      type: 'Encontro',
      place: 'Escola sintética',
    },
  },
] as const;

@Component({
  selector: 'app-receipt-consumer',
  imports: [RecordActionsComponent, StateBannerComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <app-record-actions
      identity="synthetic-command"
      recordLabel="Registro sintético"
      [actions]="[{ id: 'send', label: 'Salvar', disabled: state() !== 'ready' }]"
      (actionSelected)="write()"
    />
    <app-state-banner
      [state]="state()"
      [message]="message()"
      [tone]="tone()"
      [recoveryLabel]="authorized() && state() === 'unknown' ? 'Consultar recibo' : ''"
      [recoveryDisabled]="lookingUp()"
      (recoveryRequested)="recover()"
    />
  `,
})
class ReceiptConsumer {
  private readonly http = inject(HttpClient);
  readonly state = signal<PresentationState>('ready');
  readonly tone = signal<NoticeTone | undefined>(undefined);
  readonly message = signal('');
  readonly authorized = signal(true);
  readonly lookingUp = signal(false);
  scenario!: (typeof receiptScenarios)[number];

  write(): void {
    this.state.set('loading');
    this.post(this.scenario.writeUrl).subscribe({
      next: () => {
        this.state.set('ready');
        this.tone.set('success');
        this.message.set('Escrita confirmada.');
      },
      error: () => {
        this.state.set('unknown');
        this.message.set('O resultado da escrita ainda é desconhecido.');
      },
    });
  }

  recover(): void {
    if (!this.authorized() || this.lookingUp()) return;
    this.lookingUp.set(true);
    this.post(this.scenario.receiptUrl).subscribe({
      next: () => {
        this.lookingUp.set(false);
        this.state.set('ready');
        this.tone.set('success');
        this.message.set('Escrita confirmada pelo recibo.');
      },
      error: () => {
        this.lookingUp.set(false);
        this.message.set('Recibo indisponível. O resultado continua desconhecido.');
      },
    });
  }

  private post(url: string) {
    return this.http.post(url, this.scenario.request, {
      headers: { 'Idempotency-Key': this.scenario.key },
    });
  }
}

describe('FEAT-017 — presentation of a consumer-authorized receipt action', () => {
  for (const scenario of receiptScenarios) {
    it(`keeps the write blocked when the receipt lookup for ${scenario.writeUrl} is unavailable`, () => {
      TestBed.configureTestingModule({
        imports: [ReceiptConsumer],
        providers: [provideHttpClient(withXhr()), provideHttpClientTesting()],
      });
      const fixture = TestBed.createComponent(ReceiptConsumer);
      const host = fixture.componentInstance;
      const http = TestBed.inject(HttpTestingController);
      host.scenario = scenario;
      fixture.detectChanges();

      const root: HTMLElement = fixture.nativeElement;
      const write = root.querySelector<HTMLButtonElement>('app-record-actions button')!;
      const receipt = () => root.querySelector<HTMLButtonElement>('app-state-banner button');
      write.click();
      fixture.detectChanges();
      expect(write.disabled).toBeTrue();
      const original = http.expectOne({ url: scenario.writeUrl, method: 'POST' });
      expect(original.request.headers.get('Idempotency-Key')).toBe(scenario.key);
      expect(original.request.body).toEqual(scenario.request);
      original.error(new ProgressEvent('error'));

      host.tone.set('success'); // A stale presentation hint cannot confirm the current write.
      fixture.detectChanges();
      const notice = root.querySelector<HTMLElement>('app-state-banner .notice')!;
      expect(notice.dataset['state']).toBe('unknown');
      expect(notice.dataset['tone']).toBe('warning');
      http.expectNone(() => true);
      const recover = receipt()!;
      recover.click();
      fixture.detectChanges();
      expect(recover.disabled).toBeTrue();
      recover.click();
      const lookup = http.expectOne({ url: scenario.receiptUrl, method: 'POST' });
      expect(lookup.request.headers.get('Idempotency-Key')).toBe(scenario.key);
      expect(lookup.request.body).toEqual(scenario.request);
      lookup.flush(
        {
          error: {
            code: scenario.unavailableCode,
            message: 'Recibo indisponível.',
            requestId: '00000000-0000-4000-8000-000000000003',
          },
        },
        { status: 404, statusText: 'Not Found', headers: { 'Cache-Control': 'no-store' } },
      );
      fixture.detectChanges();
      expect(notice.textContent).toContain('Recibo indisponível');
      expect(notice.dataset['state']).toBe('unknown');
      expect(notice.dataset['tone']).toBe('warning');
      expect(write.disabled).toBeTrue();
      write.click();
      http.expectNone(() => true);

      host.authorized.set(false);
      fixture.detectChanges();
      expect(receipt()).toBeNull();
      expect(write.disabled).toBeTrue();
      http.verify();
    });
  }
});
