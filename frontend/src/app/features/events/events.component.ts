import {
  Component,
  OnInit,
  Injector,
  afterNextRender,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  signal,
  effect,
  ChangeDetectionStrategy,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { RecordModalComponent } from '../../shared/ui/record-modal/record-modal.component';
import { DraftCloseState } from '../../shared/ui/record-modal/draft-close.state';
import {
  RecordActionsComponent,
  RecordAction,
} from '../../shared/ui/record-actions/record-actions.component';
import {
  StateBannerComponent,
  PresentationState,
} from '../../shared/ui/state-banner/state-banner.component';
import { ContextBadgeComponent } from '../../shared/ui/context-badge/context-badge.component';
import { RecordListComponent } from '../../shared/ui/record-list/record-list.component';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, forkJoin } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { PeopleApi, Membership, DisplayReference } from '../users';
import {
  EventsApi,
  SchoolEvent,
  EventWrite,
  InvalidEventResponse,
  EventReceiptError,
  eventHttpError,
  civilDate,
  weekday,
  today,
} from './events-api.service';
import { EventsPeriodFilterComponent } from './events-period-filter.component';

type EventState = PresentationState | 'result' | 'success' | 'invalid';

type Command =
  | { kind: 'create'; record: null; input: EventWrite; key: string }
  | { kind: 'edit'; record: SchoolEvent; input: Partial<EventWrite> }
  | { kind: 'delete'; record: SchoolEvent };
type OperationOrigin = {
  generation: number;
  personId: string;
  organizationId: string;
  role: string;
};
type Pending = Command & {
  origin: OperationOrigin;
  editor: number;
  opener: HTMLElement | null;
  draftRevision: number;
  draft: EventWrite;
  submittedAt: number;
  refused?: boolean;
};
type ConfirmedCreation = { result: SchoolEvent; command: Pending; editor: number | null };
type ExistingCommand = Pending & { kind: 'edit' | 'delete' };
const receiptRetentionMs = 24 * 60 * 60 * 1000;
const receiptMessages: Record<EventReceiptError['reason'], string> = {
  unavailable: 'Recibo indisponível. O resultado da criação continua inconclusivo.',
  'key-conflict':
    'A consulta foi recusada: a chave identifica outro conteúdo. O resultado da criação continua inconclusivo.',
  authority: 'O acesso ao recibo foi recusado.',
  'invalid-request':
    'A consulta do recibo foi recusada por dados inválidos. A criação continua inconclusiva.',
  'invalid-response':
    'A resposta da consulta do recibo é inválida. A criação continua inconclusiva.',
  temporary: 'Não foi possível consultar o recibo. O resultado da criação continua inconclusivo.',
};
@Component({
  selector: 'app-events',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    RecordModalComponent,
    RecordActionsComponent,
    StateBannerComponent,
    ContextBadgeComponent,
    RecordListComponent,
    EventsPeriodFilterComponent,
  ],
  templateUrl: './events.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './events.component.scss',
})
export class EventsComponent implements OnInit {
  readonly auth = inject(AuthService);
  private readonly api = inject(EventsApi);
  private readonly peopleApi = inject(PeopleApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly canCreate = computed(() => this.manager() || this.auth.context()?.role === 'teacher');
  readonly rows = signal<SchoolEvent[]>([]);
  readonly next = signal<string | null>(null);
  readonly message = signal('');
  readonly modalMessage = signal('');
  readonly state = signal<EventState>('loading');
  readonly modalState = signal<EventState>('ready');
  readonly identity = signal('');
  readonly ownCreator = signal<DisplayReference | null>(null);
  readonly busy = signal(false);
  readonly blocked = signal(false);
  readonly saved = signal(false);
  readonly projectionPending = signal<ConfirmedCreation | null>(null);
  readonly editorLoading = signal(false);
  readonly recoveryLabel = computed(() => {
    const confirmed = this.projectionPending();
    if (confirmed && this.ownsOrigin(confirmed.command)) return 'Atualizar dados vigentes';
    if (!this.blocked() || !this.pending || !this.ownsOrigin(this.pending)) return '';
    return this.pending.kind === 'create' ? 'Consultar recibo' : 'Consultar situação vigente';
  });
  readonly restoreEditorOpener = signal(true);
  readonly selected = signal<SchoolEvent | null>(null);
  readonly detail = signal<SchoolEvent | null>(null);
  readonly detailLoading = signal(false);
  readonly inactiveTarget = signal<Pick<SchoolEvent, 'id' | 'name'> | null>(null);
  readonly periodError = signal('');
  readonly removing = signal<SchoolEvent | null>(null);
  readonly editing = signal(false);
  readonly filterForm = new FormGroup({
    dateFrom: new FormControl('', { nonNullable: true }),
    dateTo: new FormControl('', { nonNullable: true }),
  });
  readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(160)],
    }),
    occurredOn: new FormControl(today(), {
      nonNullable: true,
      validators: [
        Validators.required,
        (control) => (civilDate(control.value) ? null : { civilDate: true }),
      ],
    }),
    weekday: new FormControl(weekday(today()), { nonNullable: true }),
    startTime: new FormControl('10:00', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^([01][0-9]|2[0-3]):[0-5][0-9]$/)],
    }),
    type: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    place: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(300)],
    }),
  });
  readonly presentation = computed<PresentationState>(() => this.presentationFor(this.state()));
  saveInvalidDraft(): boolean {
    this.draftRevision();
    return this.modalState() === 'invalid' && !this.validDraft(this.draftInput());
  }
  readonly modalPresentation = computed<PresentationState>(() =>
    this.presentationFor(this.modalState()),
  );
  private presentationFor(state: EventState): PresentationState {
    return state === 'invalid'
      ? 'error'
      : state === 'result' || state === 'success'
        ? 'ready'
        : state;
  }
  private readonly draft = new DraftCloseState();
  private editorRevision = 0;
  private readonly draftRevision = signal(0);
  private editorDraftRevision = 0;
  private creationEditor = false;
  private restoreCreateFocus = false;
  private editOpener: HTMLElement | null = null;
  private restoreEditFocus = false;
  private key: string = crypto.randomUUID();
  private pending: Pending | null = null;
  private deleteOpener: HTMLElement | null = null;
  private detailOpener: HTMLElement | null = null;
  private detailRequest: { id: string } | null = null;
  private destroyed = false;
  private revision = 0;
  private cursors: (string | undefined)[] = [undefined];
  page = 0;
  private filters: { dateFrom?: string; dateTo?: string } = {};
  readonly labels: Record<string, string> = {
    sunday: 'domingo',
    monday: 'segunda-feira',
    tuesday: 'terça-feira',
    wednesday: 'quarta-feira',
    thursday: 'quinta-feira',
    friday: 'sexta-feira',
    saturday: 'sábado',
  };
  constructor() {
    effect(() => {
      const locked = this.editorLoading() || this.saved() || this.selected()?.state === 'inactive';
      const past = this.past();
      for (const [name, control] of Object.entries(this.form.controls)) {
        const disabled = locked || (past && ['occurredOn', 'weekday', 'startTime'].includes(name));
        if (disabled) control.disable({ emitEvent: false });
        else control.enable({ emitEvent: false });
      }
    });
    const destroy = inject(DestroyRef);
    this.form.valueChanges.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      this.draftRevision.update((revision) => revision + 1);
    });
    this.auth.contextChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      this.revision++;
      this.rows.set([]);
      this.ownCreator.set(null);
      this.identity.set('');
      this.next.set(null);
      this.detail.set(null);
      this.cancelDetailRequest();
      this.detailOpener = null;
      this.inactiveTarget.set(null);
      this.periodError.set('');
      this.pending = null;
      this.projectionPending.set(null);
      this.blocked.set(false);
      this.busy.set(false);
      this.filterForm.reset();
      this.closeEditor(false);
      this.closeConfirmation(false);
      this.state.set('expired');
      this.message.set('O contexto foi encerrado. Consulte novamente no contexto atual.');
    });
    destroy.onDestroy(() => {
      this.destroyed = true;
      this.revision++;
    });
  }
  ngOnInit() {
    void this.consult();
  }
  today() {
    return today();
  }
  private emptyDraft(): EventWrite {
    const date = today();
    return {
      name: '',
      occurredOn: date,
      weekday: weekday(date),
      startTime: '10:00',
      type: '',
      place: '',
    };
  }
  private current(revision: number, generation: number) {
    return revision === this.revision && generation === this.auth.generation;
  }
  editorTitle(): string {
    if (this.selected()?.state === 'inactive') return 'Evento inativo';
    return this.creationEditor ? 'Criar evento' : 'Editar evento';
  }
  editorVariant(): 'create' | 'edit' {
    return this.creationEditor ? 'create' : 'edit';
  }
  creator(event: SchoolEvent | null) {
    return (event?.creator ?? this.ownCreator())?.displayName || 'Nome indisponível';
  }
  eventState(event: SchoolEvent): string {
    if (event.state === 'active') return 'Ativo';
    return event.state === 'inactive' ? 'Inativo' : 'Pendente';
  }
  clearPeriodError(): void {
    this.periodError.set('');
  }
  availableActions(event: SchoolEvent): RecordAction[] {
    return [
      ...(this.canEdit(event) ? [{ id: 'edit', label: 'Editar', disabled: this.editing() }] : []),
      ...(this.manager() && event.state === 'active'
        ? [
            {
              id: 'deactivate',
              label: 'Inativar',
              tone: 'danger' as const,
              disabled: this.busy() || this.blocked(),
            },
          ]
        : []),
    ];
  }
  runAction(mode: string, event: SchoolEvent) {
    if (!this.availableActions(event).some((action) => action.id === mode && !action.disabled))
      return;
    if (mode === 'edit') void this.openEditor(event);
    else this.askDeactivate(event);
  }
  canEdit(event: SchoolEvent) {
    return (
      event.state === 'active' &&
      (this.manager() ||
        (this.auth.context()?.role === 'teacher' &&
          !!this.identity() &&
          this.identity() === event.creatorId))
    );
  }
  past() {
    return !!this.selected() && this.selected()!.occurredOn < today();
  }
  day() {
    return this.labels[weekday(this.form.controls.occurredOn.value)] || 'Data inválida';
  }
  changeDate() {
    this.form.controls.weekday.setValue(weekday(this.form.controls.occurredOn.value));
  }
  private ownEmail() {
    try {
      const value: unknown = JSON.parse(
        atob(this.auth.getToken()!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')),
      );
      return typeof value === 'object' &&
        value !== null &&
        'email' in value &&
        typeof value.email === 'string'
        ? value.email
        : '';
    } catch {
      return '';
    }
  }
  private resolveIdentity(memberships: Membership[]) {
    const email = this.ownEmail().toLowerCase();
    const role = this.auth.context()?.role;
    const candidates = memberships.filter(
      (m) => m.role === role && m.state === 'active' && m.email.toLowerCase() === email,
    );
    return candidates.length === 1 ? candidates[0] : null;
  }
  async consult(cursor?: string, navigation = false) {
    if (this.busy()) return;
    if (!this.auth.context()) {
      this.state.set('expired');
      this.message.set('Sua sessão terminou. Entre novamente.');
      return;
    }
    const { dateFrom, dateTo } = this.filterForm.getRawValue();
    if (
      (dateFrom && !civilDate(dateFrom)) ||
      (dateTo && !civilDate(dateTo)) ||
      (dateFrom && dateTo && dateFrom > dateTo)
    ) {
      this.periodError.set('Informe datas válidas; o início deve ser anterior ou igual ao fim.');
      this.focusRendered(dateFrom && !civilDate(dateFrom) ? '#event-date-from' : '#event-date-to');
      return;
    }
    this.clearPeriodError();
    if (!navigation) {
      this.filters = {
        ...(dateFrom ? { dateFrom: dateFrom } : {}),
        ...(dateTo ? { dateTo: dateTo } : {}),
      };
      this.cursors = [undefined];
      this.page = 0;
    }
    const revision = ++this.revision,
      generation = this.auth.generation;
    this.rows.set([]);
    this.identity.set('');
    this.ownCreator.set(null);
    this.next.set(null);
    this.detail.set(null);
    this.cancelDetailRequest();
    this.detailOpener = null;
    this.state.set('loading');
    this.message.set('Carregando eventos…');
    try {
      const data = await firstValueFrom(
        forkJoin({
          page: this.api.list(this.filters, cursor),
          memberships: this.peopleApi.memberships(),
        }),
      );
      if (!this.current(revision, generation)) return;
      const own = this.resolveIdentity(data.memberships);
      this.identity.set(own?.personId ?? '');
      this.ownCreator.set(own?.person?.id === own?.personId ? own?.person ?? null : null);
      this.rows.set(data.page.data);
      this.next.set(data.page.page.next);
      this.state.set(data.page.data.length ? 'result' : 'empty');
      this.message.set(
        data.page.data.length
          ? 'Eventos consultados no contexto atual.'
          : 'Nenhum evento encontrado.',
      );
    } catch (error) {
      if (this.current(revision, generation)) this.failure(error, false);
    }
  }
  async nextPage() {
    const cursor = this.next();
    if (!cursor || this.state() === 'loading') return;
    this.cursors.push(cursor);
    this.page++;
    await this.consult(cursor, true);
  }
  async previousPage() {
    if (!this.page || this.state() === 'loading') return;
    this.page--;
    this.cursors.pop();
    await this.consult(this.cursors[this.page], true);
  }
  private cancelDetailRequest() {
    this.detailRequest = null;
    this.detailLoading.set(false);
  }
  private cancelDetailFor(id: string) {
    if (this.detailRequest?.id === id) {
      this.cancelDetailRequest();
      this.detailOpener = null;
    }
  }
  closeDetail() {
    this.detail.set(null);
    this.cancelDetailRequest();
    this.returnFocus(this.detailOpener);
    this.detailOpener = null;
  }
  async showDetail(event: Pick<SchoolEvent, 'id'>) {
    if (this.busy()) return;
    this.detail.set(null);
    this.detailLoading.set(true);
    const request = { id: event.id };
    this.detailRequest = request;
    this.detailOpener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const revision = this.revision,
      generation = this.auth.generation;
    try {
      const result = await firstValueFrom(this.api.get(event.id));
      if (this.current(revision, generation) && this.detailRequest === request) {
        this.detail.set(result);
        this.focusRendered(
          '#event-detail-heading',
          () => this.detail() === result && !this.editing() && !this.removing(),
        );
      }
    } catch (error) {
      if (this.current(revision, generation) && this.detailRequest === request) {
        if (this.status(error) === 404 && this.inactiveTarget()?.id === event.id)
          this.inactiveTarget.set(null);
        this.failure(error, false);
      }
    } finally {
      if (this.detailRequest === request) this.cancelDetailRequest();
    }
  }
  async openEditor(event: SchoolEvent | null = null) {
    if (
      this.editing() ||
      (event ? !this.canEdit(event) : !this.canCreate() || this.busy() || this.blocked()) ||
      !this.identity()
    )
      return;
    const editorRevision = ++this.editorRevision;
    this.creationEditor = !event;
    this.editOpener =
      event && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.restoreEditorOpener.set(true);
    this.modalMessage.set('');
    this.modalState.set('loading');
    this.saved.set(false);
    this.editing.set(true);
    this.selected.set(event);
    this.form.reset(event ? this.input(event) : this.emptyDraft(), { emitEvent: false });
    this.draft.captureBaseline(this.draftInput());
    this.key = crypto.randomUUID();
    if (event) {
      const revision = this.revision,
        generation = this.auth.generation;
      this.editorLoading.set(true);
      try {
        const fresh = await firstValueFrom(this.api.get(event.id));
        if (!this.current(revision, generation) || editorRevision !== this.editorRevision) return;
        if (!this.canEdit(fresh)) {
          this.closeEditor();
          this.message.set('Você não pode editar este evento.');
          return;
        }
        this.selected.set(fresh);
        this.form.reset(this.input(fresh), { emitEvent: false });
        this.draft.captureBaseline(this.draftInput());
        this.modalState.set('ready');
      } catch (error) {
        if (this.current(revision, generation) && editorRevision === this.editorRevision) {
          if (this.status(error) === 404) {
            this.closeEditor();
            this.failure(error, false);
          } else {
            this.failure(error, true);
          }
        }
      } finally {
        if (this.current(revision, generation) && editorRevision === this.editorRevision)
          this.editorLoading.set(false);
      }
    } else this.modalState.set('ready');
  }
  private input(event: SchoolEvent): EventWrite {
    return {
      name: event.name,
      occurredOn: event.occurredOn,
      weekday: event.weekday,
      startTime: event.startTime,
      type: event.type,
      place: event.place,
    };
  }
  hasDraftChanges(): boolean {
    const editedAfterSubmission = this.draftRevision() !== this.editorDraftRevision;
    return this.editing() && this.draft.hasChanges(this.draftInput(), editedAfterSubmission);
  }

  private draftInput(): EventWrite {
    const draft = this.form.getRawValue();
    return {
      ...draft,
      name: draft.name.trim(),
      type: draft.type.trim(),
      place: draft.place.trim(),
      weekday: weekday(draft.occurredOn),
    };
  }

  closeEditor(restore = true) {
    this.editorRevision++;
    this.restoreCreateFocus = restore && this.creationEditor;
    this.restoreEditFocus = restore && !this.creationEditor && !!this.editOpener;
    if (!this.restoreEditFocus) this.editOpener = null;
    this.restoreEditorOpener.set(restore);
    this.creationEditor = false;
    if (this.pending) this.blocked.set(true);
    this.editorLoading.set(false);
    this.editing.set(false);
    this.selected.set(null);
    this.form.reset(this.emptyDraft(), { emitEvent: false });
    this.draft.clear();
    this.modalMessage.set('');
    this.saved.set(false);
  }
  editorClosed() {
    if (this.restoreCreateFocus) {
      this.restoreCreateFocus = false;
      this.focusRendered('#create-event:not(:disabled)');
    } else if (this.restoreEditFocus) {
      this.restoreEditFocus = false;
      this.returnFocus(this.editOpener);
      this.editOpener = null;
    }
  }
  private focusRendered(selector: string, stillRelevant = () => true): void {
    const generation = this.auth.generation;
    afterNextRender(
      () => {
        if (generation === this.auth.generation && stillRelevant())
          this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
      },
      { injector: this.injector },
    );
  }
  private returnFocus(target: HTMLElement | null) {
    const generation = this.auth.generation;
    afterNextRender(
      () => {
        if (this.destroyed || generation !== this.auth.generation || this.editing()) return;
        const candidate =
          target?.isConnected && !target.matches(':disabled')
            ? target
            : this.host.nativeElement.querySelector<HTMLElement>(
                '#consult-events:not(:disabled)',
              ) ?? this.host.nativeElement.querySelector<HTMLElement>('.top h2');
        candidate?.focus();
      },
      { injector: this.injector },
    );
  }
  async save() {
    if (
      this.busy() ||
      this.blocked() ||
      this.saved() ||
      this.editorLoading() ||
      this.projectionPending() ||
      (this.selected() ? !this.canEdit(this.selected()!) : !this.canCreate()) ||
      !this.identity()
    )
      return;
    this.changeDate();
    const candidate = this.draftInput();
    if (!this.validDraft(candidate)) {
      this.form.markAllAsTouched();
      this.modalMessage.set(
        'Preencha nome, tipo e local, uma data válida de hoje em diante e horário válido.',
      );
      this.modalState.set('invalid');
      return;
    }
    const selected = this.selected();
    const input: Partial<EventWrite> = selected
      ? Object.fromEntries(
          Object.entries(candidate).filter(
            ([key, value]) =>
              (!this.past() || ['name', 'type', 'place'].includes(key)) &&
              selected[key as keyof EventWrite] !== value,
          ),
        )
      : candidate;
    if (!Object.keys(input).length) {
      this.modalMessage.set('Nenhuma alteração para salvar.');
      return;
    }
    await this.write(
      selected
        ? { kind: 'edit', record: selected, input }
        : { kind: 'create', record: null, input: candidate, key: this.key },
    );
  }
  private validDraft(draft: EventWrite): boolean {
    return (
      this.form.valid &&
      !!draft.name &&
      !!draft.type &&
      !!draft.place &&
      (this.past() || draft.occurredOn >= today())
    );
  }

  private operationOrigin(): OperationOrigin | null {
    const context = this.auth.context();
    const personId = this.identity();
    return context && personId
      ? {
          generation: this.auth.generation,
          personId,
          organizationId: context.organizationId,
          role: context.role,
        }
      : null;
  }

  private ownsOrigin(command: Pending): boolean {
    const current = this.operationOrigin();
    return (
      !this.destroyed &&
      !!current &&
      current.generation === command.origin.generation &&
      current.personId === command.origin.personId &&
      current.organizationId === command.origin.organizationId &&
      current.role === command.origin.role
    );
  }

  private ownsEditor(command: Pending): boolean {
    return this.editing() && command.editor === this.editorRevision;
  }

  private operationFeedback(command: Pending, state: EventState, message: string) {
    if (command.kind !== 'delete' && this.ownsEditor(command)) {
      this.modalState.set(state);
      this.modalMessage.set(message);
    } else {
      this.message.set(message);
    }
  }

  private async write(input: Command) {
    const origin = this.operationOrigin();
    if (!origin) return;
    const revision = this.revision;
    const command: Pending = {
      ...structuredClone(input),
      origin,
      editor: this.editorRevision,
      opener: input.kind === 'edit' ? this.editOpener : null,
      draftRevision: this.draftRevision(),
      draft: this.draftInput(),
      submittedAt: Date.now(),
    };
    this.editorDraftRevision = command.draftRevision;
    this.busy.set(true);
    this.operationFeedback(
      command,
      'loading',
      command.kind === 'delete' ? 'Inativando evento…' : 'Salvando evento…',
    );
    this.pending = command;
    try {
      const result =
        command.kind === 'delete'
          ? await firstValueFrom(this.api.deactivate(command.record))
          : command.kind === 'edit'
            ? await firstValueFrom(this.api.patch(command.record, command.input))
            : await firstValueFrom(this.api.create(command.input, command.key));
      if (!this.ownsOrigin(command)) return;
      if (command.kind === 'create' && (!result || !this.isOriginalCreation(result, command)))
        throw new InvalidEventResponse();
      if (
        command.kind === 'edit' &&
        (!result ||
          result.creatorId !== command.record.creatorId ||
          result.id !== command.record.id ||
          result.state !== command.record.state ||
          result.version !== command.record.version + 1 ||
          !this.matchesEventFields(result, command.input))
      )
        throw new InvalidEventResponse();

      this.pending = null;
      this.blocked.set(false);
      if (command.record) this.cancelDetailFor(command.record.id);
      if (command.kind === 'delete') {
        const { id, name } = command.record;
        this.rows.update((rows) => rows.filter((row) => row.id !== id));
        if (this.detail()?.id === id) {
          this.detail.set(null);
          this.detailOpener = null;
        }
        this.inactiveTarget.set({ id, name });
        this.message.set('Evento inativado. O histórico foi preservado.');
      } else if (result) {
        if (command.kind === 'edit' && this.detail()?.id === result.id) this.detail.set(result);
        this.operationFeedback(
          command,
          'success',
          'Evento salvo. Feche a modal para voltar à lista.',
        );
        if (this.ownsEditor(command)) {
          this.useSavedBase(result, command);
          this.focusRendered('#event-modal-feedback', () => this.ownsEditor(command));
        }
      }
      await this.refreshRows(revision, origin.generation);
      if (this.ownsOrigin(command) && command.kind === 'delete') {
        this.deleteOpener = null;
        this.focusRendered('#inactive-event-detail', () => !this.editing());
      }
    } catch (error) {
      if (!this.ownsOrigin(command)) return;
      this.handleWriteFailure(command, error);
    } finally {
      if (this.ownsOrigin(command)) this.busy.set(false);
    }
  }

  private useSavedBase(
    saved: SchoolEvent,
    command: Pending,
    preserveDraft = this.draftRevision() !== command.draftRevision,
  ) {
    const base = this.input(saved);
    this.selected.set(saved);
    this.draft.captureBaseline(base);
    if (!preserveDraft) this.form.reset(base, { emitEvent: false });
    this.saved.set(!this.hasDraftChanges());
  }

  private handleWriteFailure(command: Pending, error: unknown) {
    const status = this.status(error);
    const code = eventHttpError(error)?.body.code;
    const keyConflict =
      command.kind === 'create' && status === 409 && code === 'IDEMPOTENCY_CONFLICT';
    const unreadableSuccess = status >= 200 && status < 300;
    if (status === 0 || unreadableSuccess || status >= 500 || (status === 409 && !keyConflict)) {
      command.refused = status === 409;
      this.blocked.set(true);
      const message = command.refused
        ? 'Envio recusado por conflito. Consulte a situação vigente.'
        : 'Resultado desconhecido. Consulte a operação antes de tentar novamente.';
      this.operationFeedback(command, command.refused ? 'conflict' : 'unknown', message);
      this.message.set(message);
      this.focusRecovery(command);
      return;
    }
    this.pending = null;
    this.blocked.set(false);
    if (status === 401 || (status === 403 && !command.record)) {
      this.failure(error, false);
    } else if (keyConflict) {
      if (this.ownsEditor(command)) this.key = crypto.randomUUID();
      this.operationFeedback(
        command,
        'denied',
        'Chave de criação em uso com outros dados. Revise o rascunho antes de um novo envio.',
      );
    } else if (command.record && (status === 403 || status === 404)) {
      this.removeTarget(command.record.id);
      this.state.set('denied');
      this.message.set('Ação não permitida ou recurso indisponível neste contexto.');
    } else if ((status === 400 || status === 422) && this.ownsEditor(command)) {
      const submitted = command.draft;
      this.operationFeedback(
        command,
        'invalid',
        `Dados inválidos no envio de “${submitted.name}” (${submitted.occurredOn}, ${submitted.startTime}). Confira os valores atuais antes de salvar.`,
      );
    } else {
      this.failure(error, this.ownsEditor(command));
    }
    if (command.kind === 'delete') this.closeConfirmation();
  }

  showModalRecovery(): boolean {
    const confirmed = this.projectionPending();
    return (
      !!this.recoveryLabel() &&
      (confirmed
        ? this.ownsCreationEditor(confirmed)
        : !!this.pending && this.pending.kind !== 'delete' && this.ownsEditor(this.pending))
    );
  }

  private focusRecovery(command: Pending): void {
    if (this.ownsEditor(command) && command.kind !== 'delete')
      this.focusRendered('#modal-consult', () => this.ownsEditor(command));
    else if (!this.editing())
      this.focusRendered('#event-operation-recovery', () => !this.editing());
  }

  private removeTarget(id: string): void {
    this.cancelDetailFor(id);
    this.rows.update((rows) => rows.filter((row) => row.id !== id));
    if (this.detail()?.id === id) this.detail.set(null);
    if (this.inactiveTarget()?.id === id) this.inactiveTarget.set(null);
    if (this.selected()?.id === id) this.closeEditor(false);
    if (this.removing()?.id === id) this.closeConfirmation(false);
  }

  private async refreshRows(revision: number, generation: number) {
    try {
      const page = await firstValueFrom(this.api.list(this.filters));
      if (!this.current(revision, generation)) return;
      this.rows.set(page.data);
      this.next.set(page.page.next);
      this.page = 0;
      this.cursors = [undefined];
      this.state.set(page.data.length ? 'result' : 'empty');
    } catch (error) {
      if (!this.current(revision, generation)) return;
      if ([401, 403].includes(this.status(error))) {
        this.failure(error, false);
        return;
      }
      this.rows.set([]);
      this.next.set(null);
      this.message.update(
        (message) => message + ' Não foi possível atualizar a lista; consulte novamente.',
      );
      this.state.set('error');
    }
  }
  async recover() {
    if (this.busy()) return;
    const confirmed = this.projectionPending();
    const command = confirmed?.command ?? this.pending;
    if (!command || !this.ownsOrigin(command)) return;
    this.busy.set(true);
    try {
      if (confirmed) await this.refreshCreatedEvent(confirmed);
      else if (command.kind === 'create') await this.recoverCreation(command);
      else await this.recoverExisting(command);
    } finally {
      if (this.ownsOrigin(command)) this.busy.set(false);
    }
  }

  private async recoverExisting(command: ExistingCommand): Promise<void> {
    const revision = this.revision;
    const outcome = command.refused
      ? 'O envio foi recusado por conflito.'
      : 'O resultado do envio original continua desconhecido.';
    try {
      const current = await firstValueFrom(this.api.get(command.record.id));
      if (!this.ownsOrigin(command)) return;
      this.cancelDetailFor(command.record.id);
      this.pending = null;
      this.blocked.set(false);

      if (current.state === 'inactive') {
        const { id, name } = current;
        this.inactiveTarget.set({ id, name });
      }

      if (command.kind === 'delete') {
        const action =
          current.state === 'active'
            ? 'Revise o registro e confirme novamente para inativar.'
            : 'O histórico foi preservado.';
        this.message.set(
          `Estado observado: evento ${this.eventState(
            current,
          ).toLowerCase()}. ${outcome} ${action}`,
        );
        await this.refreshRows(revision, command.origin.generation);
        if (!this.ownsOrigin(command)) return;
        this.detail.set(current);
        if (current.state === 'inactive' && !this.editing()) {
          this.deleteOpener = null;
          this.focusRendered('#inactive-event-detail', () => !this.editing());
        } else this.closeConfirmation();
        return;
      }

      const matches = this.matchesEventFields(current, command.input);
      const comparison = matches
        ? 'Os valores vigentes coincidem com os enviados.'
        : 'Os valores vigentes divergem dos enviados.';
      const editable = this.canEdit(current);
      const observed = `Estado observado: evento ${this.eventState(
        current,
      ).toLowerCase()}. ${comparison} ${outcome}`;
      const sameEditor = this.ownsEditor(command);
      const restore = sameEditor || (!this.editing() && editable);
      this.message.set(observed);
      if (restore) {
        this.useObservedBase(current, command, sameEditor);
        this.modalState.set('result');
        this.modalMessage.set(
          observed + (!matches && editable ? ' Revise o rascunho antes de enviar.' : ''),
        );
        const editor = this.editorRevision;
        this.focusRendered(
          '#event-modal-feedback',
          () => this.editing() && this.editorRevision === editor,
        );
      } else if (!this.editing()) {
        this.detail.set(current);
      }
      await this.refreshRows(revision, command.origin.generation);
    } catch (error) {
      if (!this.ownsOrigin(command)) return;
      const status = this.status(error);
      if (status === 401) {
        this.failure(error, false);
        return;
      }
      if (status === 403 || status === 404) {
        this.pending = null;
        this.blocked.set(false);
        this.removeTarget(command.record.id);
        this.state.set('denied');
        this.message.set('A leitura do evento ficou indisponível neste contexto.');
        if (!this.editing()) this.focusRendered('.top h2', () => !this.editing());
        return;
      }
      const message = 'Não foi possível consultar a situação vigente. ' + outcome;
      this.operationFeedback(command, command.refused ? 'conflict' : 'unknown', message);
      this.message.set(message);
      this.focusRecovery(command);
    }
  }

  private useObservedBase(
    current: SchoolEvent,
    command: Pending & { kind: 'edit' },
    sameEditor: boolean,
  ): void {
    const later =
      sameEditor && this.draftRevision() !== command.draftRevision
        ? Object.fromEntries(
            Object.entries(this.draftInput()).filter(
              ([field, value]) => command.draft[field as keyof EventWrite] !== value,
            ),
          )
        : {};
    const requested: Partial<EventWrite> = { ...command.input, ...later };
    const civilToday = today();
    const temporalLocked = current.occurredOn < civilToday;
    const requestedDateIsPast = !!requested.occurredOn && requested.occurredOn < civilToday;
    const permitted = this.canEdit(current)
      ? Object.fromEntries(
          Object.entries(requested).filter(([field, value]) => {
            if (current[field as keyof EventWrite] === value) return false;
            if (field === 'occurredOn' || field === 'weekday')
              return !temporalLocked && !requestedDateIsPast;
            if (field === 'startTime') return !temporalLocked;
            return true;
          }),
        )
      : {};
    if (!sameEditor) {
      this.editorRevision++;
      this.creationEditor = false;
      this.editOpener = command.opener;
      this.restoreEditorOpener.set(true);
      this.editing.set(true);
    }
    const currentInput = this.input(current);
    this.selected.set(current);
    this.draft.captureBaseline(currentInput);
    this.form.reset({ ...currentInput, ...permitted }, { emitEvent: false });
    this.saved.set(false);
  }

  private matchesEventFields(result: SchoolEvent, input: Partial<EventWrite>): boolean {
    return Object.entries(input).every(
      ([field, value]) => result[field as keyof EventWrite] === value,
    );
  }

  private isOriginalCreation(result: SchoolEvent, command: Pending & { kind: 'create' }) {
    return (
      result.creatorId === command.origin.personId &&
      result.state === 'active' &&
      result.version === 1 &&
      this.matchesEventFields(result, command.input)
    );
  }

  private async recoverCreation(command: Pending & { kind: 'create' }) {
    if (Date.now() - command.submittedAt >= receiptRetentionMs) {
      this.operationFeedback(
        command,
        'unknown',
        'O prazo de consulta do recibo terminou. O resultado da criação continua inconclusivo.',
      );
      return;
    }
    try {
      const result = await firstValueFrom(this.api.replayCreation(command.input, command.key));
      if (!this.ownsOrigin(command)) return;
      if (!this.isOriginalCreation(result, command))
        throw new EventReceiptError('invalid-response');

      this.pending = null;
      this.blocked.set(false);
      let editor = this.ownsEditor(command) ? this.editorRevision : null;
      if (!this.editing()) {
        editor = ++this.editorRevision;
        this.creationEditor = true;
        this.restoreEditorOpener.set(true);
        this.editorDraftRevision = this.draftRevision();
        this.editing.set(true);
        this.useSavedBase(result, command, false);
      } else if (editor !== null) {
        this.useSavedBase(result, command);
      }
      const confirmed = { result, command, editor };
      this.projectionPending.set(confirmed);
      this.creationFeedback(
        confirmed,
        'success',
        'Criação confirmada pelo recibo. Atualizando os dados vigentes…',
      );
      await this.refreshCreatedEvent(confirmed);
    } catch (error) {
      if (!this.ownsOrigin(command)) return;
      const reason = error instanceof EventReceiptError ? error.reason : 'temporary';
      if (reason === 'authority') {
        this.pending = null;
        this.blocked.set(false);
        if (this.ownsEditor(command)) this.closeEditor(false);
        this.failure(new HttpErrorResponse({ status: 403 }), false);
        return;
      }
      this.operationFeedback(
        command,
        reason === 'key-conflict' ? 'conflict' : 'unknown',
        receiptMessages[reason],
      );
      this.message.set(receiptMessages[reason]);
    }
  }

  private ownsCreationEditor(confirmed: ConfirmedCreation): boolean {
    return (
      this.editing() &&
      confirmed.editor === this.editorRevision &&
      this.selected()?.id === confirmed.result.id
    );
  }

  private creationFeedback(confirmed: ConfirmedCreation, state: EventState, message: string) {
    this.message.set(message);
    if (this.ownsCreationEditor(confirmed)) {
      this.modalState.set(state);
      this.modalMessage.set(message);
    }
  }

  private async refreshCreatedEvent(confirmed: ConfirmedCreation) {
    const { command, result } = confirmed;
    const revision = this.revision;
    try {
      const current = await firstValueFrom(this.api.get(result.id));
      if (!this.ownsOrigin(command)) return;
      this.projectionPending.set(null);
      if (this.ownsCreationEditor(confirmed)) {
        this.useSavedBase(current, command, this.draftRevision() !== this.editorDraftRevision);
        this.focusRendered('#event-modal-feedback', () => this.ownsCreationEditor(confirmed));
      }
      this.creationFeedback(
        confirmed,
        'success',
        'Criação confirmada pelo recibo. Dados vigentes atualizados.',
      );
      await this.refreshRows(revision, command.origin.generation);
    } catch (error) {
      if (!this.ownsOrigin(command)) return;
      const status = this.status(error);
      if (status === 401 || status === 403 || status === 404) {
        this.projectionPending.set(null);
        this.removeTarget(result.id);
        if (status === 401) this.failure(error, false);
        else this.message.set('A leitura do evento ficou indisponível neste contexto.');
      } else {
        if (this.ownsCreationEditor(confirmed)) {
          this.draft.markBaselinePending();
          this.saved.set(false);
        }
        this.creationFeedback(
          confirmed,
          'partial',
          'Criação confirmada pelo recibo. A atualização dos dados vigentes está pendente.',
        );
      }
    }
  }

  askDeactivate(event: SchoolEvent) {
    if (event.state !== 'active' || !this.manager() || this.blocked() || this.busy()) return;
    this.deleteOpener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.removing.set(event);
  }
  closeConfirmation(restore = true) {
    this.removing.set(null);
    if (restore) this.returnFocus(this.deleteOpener);
    this.deleteOpener = null;
  }
  async deactivate() {
    if (!this.manager() || !this.removing() || this.busy() || this.blocked()) return;
    const record = this.removing();
    if (!record || !this.operationOrigin()) return;
    this.removing.set(null);
    await this.write({ kind: 'delete', record });
  }
  private status(error: unknown) {
    return error instanceof ApiError
      ? error.envelope.statusCode
      : error instanceof HttpErrorResponse
        ? error.status
        : 0;
  }
  private failure(error: unknown, inModal: boolean) {
    const status = this.status(error);
    const state =
      status === 401
        ? 'expired'
        : status === 403 || status === 404
          ? 'denied'
          : status === 409
            ? 'conflict'
            : status === 400 || status === 422
              ? 'invalid'
              : 'error';
    const message =
      state === 'expired'
        ? 'Sua sessão terminou. Entre novamente.'
        : state === 'denied'
          ? 'Ação não permitida ou recurso indisponível neste contexto.'
          : state === 'invalid'
            ? 'Dados inválidos. Confira os campos e a data vigente.'
            : state === 'conflict'
              ? 'Os dados mudaram. Consulte novamente.'
              : 'Não foi possível concluir. Tente consultar novamente.';
    if (inModal) {
      this.modalState.set(state);
      this.modalMessage.set(message);
    } else {
      this.state.set(state);
      this.message.set(message);
    }
    if (status === 401 || status === 403) {
      this.closeEditor(false);
      this.closeConfirmation(false);
      this.busy.set(false);
      this.rows.set([]);
      this.next.set(null);
      this.detail.set(null);
      this.cancelDetailRequest();
      this.detailOpener = null;
      this.inactiveTarget.set(null);
      this.identity.set('');
      this.ownCreator.set(null);
      this.pending = null;
      this.projectionPending.set(null);
      this.blocked.set(false);
      this.state.set(state);
      this.message.set(message);
    }
  }
}
