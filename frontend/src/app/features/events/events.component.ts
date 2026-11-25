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
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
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
  civilDate,
  weekday,
  today,
} from './events-api.service';
type EventState = PresentationState | 'result' | 'success' | 'invalid';

type Pending = {
  kind: 'create' | 'edit' | 'delete';
  record: SchoolEvent | null;
  input?: EventWrite | Partial<EventWrite>;
  key: string;
};
@Component({
  selector: 'app-events',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RecordModalComponent,
    RecordActionsComponent,
    StateBannerComponent,
    ContextBadgeComponent,
    RecordListComponent,
  ],
  templateUrl: './events.component.html',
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
  readonly replaying = signal(false);
  readonly selected = signal<SchoolEvent | null>(null);
  readonly detail = signal<SchoolEvent | null>(null);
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
  private key: string = crypto.randomUUID();
  private pending: Pending | null = null;
  private deleteOpener: HTMLElement | null = null;
  private detailOpener: HTMLElement | null = null;
  private detailRevision = 0;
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
      const locked = this.busy() || this.blocked() || this.saved() || this.replaying();
      const past = this.past();
      for (const [name, control] of Object.entries(this.form.controls)) {
        const disabled = locked || (past && ['occurredOn', 'weekday', 'startTime'].includes(name));
        if (disabled) control.disable({ emitEvent: false });
        else control.enable({ emitEvent: false });
      }
    });
    const destroy = inject(DestroyRef);
    this.auth.contextChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      this.revision++;
      this.rows.set([]);
      this.ownCreator.set(null);
      this.identity.set('');
      this.next.set(null);
      this.detail.set(null);
      this.pending = null;
      this.replaying.set(false);
      this.blocked.set(false);
      this.busy.set(false);
      this.filterForm.reset();
      this.closeEditor();
      this.closeConfirmation(false);
      this.state.set('expired');
      this.message.set('O contexto foi encerrado. Consulte novamente no contexto atual.');
    });
    destroy.onDestroy(() => {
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
  creator(event: SchoolEvent | null) {
    return (event?.creator ?? this.ownCreator())?.displayName || 'Nome indisponível';
  }
  availableActions(event: SchoolEvent): RecordAction[] {
    return [
      ...(this.canEdit(event)
        ? [{ id: 'edit', label: 'Editar', disabled: this.busy() || this.blocked() }]
        : []),
      ...(this.manager()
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
    if (
      this.busy() ||
      this.blocked() ||
      !this.availableActions(event).some((action) => action.id === mode)
    )
      return;
    if (mode === 'edit') void this.openEditor(event);
    else this.askDeactivate(event);
  }
  canEdit(event: SchoolEvent) {
    return (
      this.manager() ||
      (this.auth.context()?.role === 'teacher' &&
        !!this.identity() &&
        this.identity() === event.creatorId)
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
      this.state.set('invalid');
      this.message.set('Informe datas válidas; o início deve ser anterior ou igual ao fim.');
      return;
    }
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
  closeDetail() {
    this.detailRevision++;
    this.detail.set(null);
    this.returnFocus(this.detailOpener);
    this.detailOpener = null;
  }
  async showDetail(event: SchoolEvent) {
    if (this.busy()) return;
    const detailRevision = ++this.detailRevision;
    this.detailOpener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const revision = this.revision,
      generation = this.auth.generation;
    try {
      const result = await firstValueFrom(this.api.get(event.id));
      if (this.current(revision, generation) && detailRevision === this.detailRevision) {
        this.detail.set(result);
      }
    } catch (error) {
      if (this.current(revision, generation) && detailRevision === this.detailRevision)
        this.failure(error, false);
    }
  }
  async openEditor(event: SchoolEvent | null = null) {
    if (
      this.busy() ||
      this.blocked() ||
      this.pending ||
      (event ? !this.canEdit(event) : !this.canCreate()) ||
      !this.identity()
    )
      return;
    const editorRevision = ++this.editorRevision;
    this.modalMessage.set('');
    this.modalState.set('loading');
    this.saved.set(false);
    this.editing.set(true);
    this.selected.set(event);
    this.form.reset(event ? this.input(event) : this.emptyDraft());
    this.draft.captureBaseline(this.draftInput());
    this.key = crypto.randomUUID();
    if (event) {
      const revision = this.revision,
        generation = this.auth.generation;
      this.busy.set(true);
      try {
        const fresh = await firstValueFrom(this.api.get(event.id));
        if (!this.current(revision, generation) || editorRevision !== this.editorRevision) return;
        if (!this.canEdit(fresh)) {
          this.closeEditor();
          this.message.set('Você não pode editar este evento.');
          return;
        }
        this.selected.set(fresh);
        this.form.reset(this.input(fresh));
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
          this.busy.set(false);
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
  private hasDraftChanges(): boolean {
    return this.editing() && !this.saved() && this.draft.hasChanges(this.draftInput());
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

  requestEditorClose(): void {
    if (this.hasDraftChanges() && !window.confirm('Descartar alterações não salvas?')) return;
    this.closeEditor();
  }
  closeEditor() {
    this.editorRevision++;
    if (this.pending) this.blocked.set(true);
    else if (this.editing()) this.busy.set(false);
    this.editing.set(false);
    this.selected.set(null);
    this.form.reset(this.emptyDraft());
    this.draft.clear();
    this.modalMessage.set('');
    this.saved.set(false);
  }
  private returnFocus(target: HTMLElement | null) {
    afterNextRender(
      () => {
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
      (this.selected() ? !this.canEdit(this.selected()!) : !this.canCreate()) ||
      !this.identity()
    )
      return;
    if (this.replaying() && this.pending?.kind === 'create') {
      await this.write(this.pending);
      return;
    }
    this.changeDate();
    const draft = this.form.getRawValue();
    if (
      this.form.invalid ||
      !draft.name.trim() ||
      !draft.type.trim() ||
      !draft.place.trim() ||
      (!this.past() && draft.occurredOn < today())
    ) {
      this.form.markAllAsTouched();
      this.modalMessage.set(
        'Preencha nome, tipo e local, uma data válida de hoje em diante e horário válido.',
      );
      this.modalState.set('invalid');
      return;
    }
    const selected = this.selected();
    const candidate = this.draftInput();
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
    const command: Pending = {
      kind: selected ? 'edit' : 'create',
      record: selected,
      input,
      key: this.key,
    };
    await this.write(command);
  }
  private async write(command: Pending) {
    const revision = this.revision,
      generation = this.auth.generation,
      editor = this.editorRevision;
    this.busy.set(true);
    this.modalState.set('loading');
    this.modalMessage.set('Salvando evento…');
    this.pending = command;
    try {
      const result: SchoolEvent | void =
        command.kind === 'delete'
          ? await firstValueFrom(this.api.deactivate(command.record!))
          : command.kind === 'edit'
            ? await firstValueFrom(this.api.patch(command.record!, command.input!))
            : await firstValueFrom(this.api.create(command.input as EventWrite, command.key));
      if (!this.current(revision, generation)) return;
      if (
        command.kind !== 'delete' &&
        (!result ||
          result.creatorId !== (command.record?.creatorId ?? this.identity()) ||
          (command.record && result.id !== command.record.id))
      )
        throw new InvalidEventResponse();
      this.pending = null;
      this.replaying.set(false);
      this.blocked.set(false);
      this.saved.set(true);
      this.modalState.set('success');
      this.modalMessage.set('Evento salvo. Feche a modal para voltar à lista.');
      if (command.kind === 'delete') {
        this.message.set('Evento inativado. O histórico foi preservado.');
      } else if (result && this.editing() && editor === this.editorRevision) {
        this.selected.set(result);
        this.form.reset(this.input(result));
        this.draft.captureBaseline(this.draftInput());
      }
      await this.refreshRows(revision, generation);
      if (this.current(revision, generation) && command.kind === 'delete') {
        this.busy.set(false);
        this.closeConfirmation();
      }
      if (this.current(revision, generation) && command.kind !== 'delete')
        setTimeout(() => {
          if (this.editing() && editor === this.editorRevision)
            this.host.nativeElement.querySelector<HTMLElement>('#event-modal-feedback')?.focus();
        });
    } catch (error) {
      if (!this.current(revision, generation)) return;
      const status = this.status(error);
      if (
        status === 0 ||
        status >= 500 ||
        status === 409 ||
        error instanceof InvalidEventResponse
      ) {
        this.blocked.set(true);
        this.modalState.set(status === 409 ? 'conflict' : 'unknown');
        this.modalMessage.set(
          status === 409
            ? 'Conflito: consulte a situação vigente antes de editar novamente.'
            : 'Resultado desconhecido. Consulte antes de repetir; sucesso não foi confirmado.',
        );
        this.message.set(this.modalMessage());
      } else {
        this.pending = null;
        this.replaying.set(false);
        this.blocked.set(false);
        this.failure(error, command.kind !== 'delete' && this.editing());
        if (command.kind === 'delete') this.closeConfirmation();
      }
    } finally {
      if (this.current(revision, generation)) this.busy.set(false);
    }
  }
  private async refreshRows(revision: number, generation: number) {
    try {
      const page = await firstValueFrom(this.api.list(this.filters));
      if (!this.current(revision, generation)) return;
      this.rows.set(page.data);
      this.next.set(page.page.next);
      this.page = 0;
      this.cursors = [undefined];
      this.detail.set(null);
      this.state.set(page.data.length ? 'result' : 'empty');
    } catch {
      if (this.current(revision, generation)) {
        this.rows.set([]);
        this.next.set(null);
        this.message.set(
          'Operação confirmada. Não foi possível atualizar a lista; consulte novamente.',
        );
        this.state.set('error');
      }
    }
  }
  async recover() {
    if (this.busy() || !this.pending) return;
    const command = this.pending,
      revision = this.revision,
      generation = this.auth.generation,
      editor = this.editorRevision;
    this.busy.set(true);
    try {
      if (command.kind === 'create') {
        // Natural name/date matches cannot prove whether this exact command committed.
        let cursor: string | undefined;
        do {
          const page = await firstValueFrom(this.api.list({}, cursor));
          if (!this.current(revision, generation) || editor !== this.editorRevision) return;
          cursor = page.page.next ?? undefined;
        } while (cursor);
        this.replaying.set(true);
        this.selected.set(null);
        this.form.reset(this.emptyDraft());
        this.draft.captureBaseline(this.draftInput());
        this.form.reset(command.input as EventWrite);
        this.key = command.key;
        this.saved.set(false);
        this.editing.set(true);
        this.modalMessage.set(
          'Consulta concluída. O resultado da criação ainda não foi confirmado. Salvar repete a mesma operação com a mesma chave, sem criar duplicidade.',
        );
      } else {
        const fresh = await firstValueFrom(this.api.get(command.record!.id));
        if (!this.current(revision, generation) || editor !== this.editorRevision) return;
        if (command.kind === 'delete') {
          this.removing.set(fresh);
          this.message.set(
            fresh.state === 'inactive'
              ? 'Consulta confirmou que o evento está inativo. O histórico foi preservado.'
              : 'Situação vigente consultada. Confira o evento antes de inativar novamente.',
          );
          this.closeConfirmation();
        } else {
          if (!this.canEdit(fresh)) throw new HttpErrorResponse({ status: 403 });
          this.selected.set(fresh);
          const intended = Object.fromEntries(
            Object.entries(command.input ?? {}).filter(
              ([key, value]) =>
                command.record![key as keyof EventWrite] !== value &&
                (fresh.occurredOn >= today() || ['name', 'type', 'place'].includes(key)),
            ),
          );
          this.form.reset(this.input(fresh));
          this.draft.captureBaseline(this.draftInput());
          this.form.patchValue(intended);
          this.saved.set(false);
          this.editing.set(true);
          this.modalMessage.set(
            'Situação vigente consultada. Revise os dados atuais antes de salvar.',
          );
        }
      }
      if (command.kind !== 'create') this.pending = null;
      this.blocked.set(false);
      this.modalState.set('ready');
      await this.refreshRows(revision, generation);
    } catch (error) {
      if (this.current(revision, generation) && editor === this.editorRevision) {
        this.modalMessage.set(
          'Não foi possível consultar a situação vigente. A escrita continua bloqueada.',
        );
        this.message.set(this.modalMessage());
        const status = this.status(error);
        if (status === 401 || status === 403) this.failure(error, true);
        else if (status === 404 && command.record) {
          this.pending = null;
          this.replaying.set(false);
          this.blocked.set(false);
          this.closeEditor();
          this.closeConfirmation();
          this.failure(error, false);
        }
      }
    } finally {
      if (this.current(revision, generation)) this.busy.set(false);
    }
  }
  askDeactivate(event: SchoolEvent) {
    if (!this.manager() || this.blocked() || this.busy()) return;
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
    await this.write({ kind: 'delete', record: this.removing(), key: '' });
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
      this.closeEditor();
      this.closeConfirmation(false);
      this.rows.set([]);
      this.detail.set(null);
      this.identity.set('');
      this.ownCreator.set(null);
      this.pending = null;
      this.replaying.set(false);
      this.blocked.set(false);
      this.state.set(state);
      this.message.set(message);
    }
  }
}
