import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, forkJoin } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { PeopleApi, Membership, Person } from '../users/data-access/people-api.service';
import {
  EventsApi,
  SchoolEvent,
  EventWrite,
  InvalidEventResponse,
  civilDate,
  weekday,
  today,
} from './events-api.service';
type Pending = {
  kind: 'create' | 'edit' | 'delete';
  record: SchoolEvent | null;
  input?: EventWrite | Partial<EventWrite>;
  key: string;
};
@Component({
  selector: 'app-events',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './events.component.html',
  styleUrl: './events.component.scss',
})
export class EventsComponent {
  readonly auth = inject(AuthService);
  private readonly api = inject(EventsApi);
  private readonly peopleApi = inject(PeopleApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly modal = viewChild<ElementRef<HTMLDialogElement>>('modal');
  readonly confirmation = viewChild<ElementRef<HTMLDialogElement>>('confirmation');
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly canCreate = computed(() => this.manager() || this.auth.context()?.role === 'teacher');
  readonly rows = signal<SchoolEvent[]>([]);
  readonly next = signal<string | null>(null);
  readonly message = signal('');
  readonly modalMessage = signal('');
  readonly state = signal('loading');
  readonly modalState = signal('ready');
  readonly identity = signal('');
  readonly people = signal<Person[]>([]);
  readonly busy = signal(false);
  readonly blocked = signal(false);
  readonly saved = signal(false);
  readonly replaying = signal(false);
  readonly selected = signal<SchoolEvent | null>(null);
  readonly detail = signal<SchoolEvent | null>(null);
  readonly removing = signal<SchoolEvent | null>(null);
  readonly editing = signal(false);
  dateFrom = '';
  dateTo = '';
  draft: EventWrite = this.emptyDraft();
  private key: string = crypto.randomUUID();
  private pending: Pending | null = null;
  private opener: HTMLElement | null = null;
  private deleteOpener: HTMLElement | null = null;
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
    const destroy = inject(DestroyRef);
    this.auth.contextChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      this.revision++;
      this.rows.set([]);
      this.people.set([]);
      this.identity.set('');
      this.next.set(null);
      this.detail.set(null);
      this.pending = null;
      this.replaying.set(false);
      this.blocked.set(false);
      this.busy.set(false);
      this.dateFrom = '';
      this.dateTo = '';
      this.closeEditor(false);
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
  creator(id: string) {
    return this.people().find((p) => p.id === id)?.name.fullName || id;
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
    return this.labels[weekday(this.draft.occurredOn)] || 'Data inválida';
  }
  changeDate() {
    this.draft.weekday = weekday(this.draft.occurredOn);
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
    return candidates.length === 1 ? candidates[0].personId : '';
  }
  async consult(cursor?: string, navigation = false) {
    if (this.busy()) return;
    if (!this.auth.context()) {
      this.state.set('expired');
      this.message.set('Sua sessão terminou. Entre novamente.');
      return;
    }
    if (
      (this.dateFrom && !civilDate(this.dateFrom)) ||
      (this.dateTo && !civilDate(this.dateTo)) ||
      (this.dateFrom && this.dateTo && this.dateFrom > this.dateTo)
    ) {
      this.state.set('invalid');
      this.message.set('Informe datas válidas; o início deve ser anterior ou igual ao fim.');
      return;
    }
    if (!navigation) {
      this.filters = {
        ...(this.dateFrom ? { dateFrom: this.dateFrom } : {}),
        ...(this.dateTo ? { dateTo: this.dateTo } : {}),
      };
      this.cursors = [undefined];
      this.page = 0;
    }
    const revision = ++this.revision,
      generation = this.auth.generation;
    this.rows.set([]);
    this.next.set(null);
    this.detail.set(null);
    this.state.set('loading');
    this.message.set('Carregando eventos…');
    try {
      const data = await firstValueFrom(
        forkJoin({
          page: this.api.list(this.filters, cursor),
          memberships: this.peopleApi.memberships(),
          people: this.peopleApi.people(),
        }),
      );
      if (!this.current(revision, generation)) return;
      this.identity.set(this.resolveIdentity(data.memberships));
      this.people.set(data.people);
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
  async showDetail(event: SchoolEvent) {
    if (this.busy()) return;
    const revision = this.revision,
      generation = this.auth.generation;
    try {
      const result = await firstValueFrom(this.api.get(event.id));
      if (this.current(revision, generation)) this.detail.set(result);
    } catch (error) {
      if (this.current(revision, generation)) this.failure(error, false);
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
    this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.modalMessage.set('');
    this.modalState.set('loading');
    this.saved.set(false);
    this.editing.set(true);
    this.selected.set(event);
    this.draft = event ? this.input(event) : this.emptyDraft();
    this.key = crypto.randomUUID();
    this.modal()?.nativeElement.showModal();
    if (event) {
      const revision = this.revision,
        generation = this.auth.generation;
      this.busy.set(true);
      try {
        const fresh = await firstValueFrom(this.api.get(event.id));
        if (!this.current(revision, generation)) return;
        if (!this.canEdit(fresh)) {
          this.closeEditor();
          this.message.set('Você não pode editar este evento.');
          return;
        }
        this.selected.set(fresh);
        this.draft = this.input(fresh);
        this.modalState.set('ready');
      } catch (error) {
        if (this.current(revision, generation)) this.failure(error, true);
      } finally {
        if (this.current(revision, generation)) this.busy.set(false);
      }
    } else this.modalState.set('ready');
    this.focusName();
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
  private focusName() {
    setTimeout(
      () => this.host.nativeElement.querySelector<HTMLInputElement>('#event-name')?.focus(),
    );
  }
  closeEditor(restore = true) {
    if (this.pending) this.blocked.set(true);
    this.modal()?.nativeElement.close();
    this.editing.set(false);
    this.selected.set(null);
    this.draft = this.emptyDraft();
    this.modalMessage.set('');
    this.saved.set(false);
    if (restore) this.returnFocus(this.opener);
    this.opener = null;
  }
  private returnFocus(target: HTMLElement | null) {
    setTimeout(() => {
      (target?.isConnected
        ? target
        : this.host.nativeElement.querySelector<HTMLElement>('#consult-events')
      )?.focus();
    });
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
    if (
      !this.draft.name.trim() ||
      this.draft.name.length > 160 ||
      !this.draft.type.trim() ||
      this.draft.type.length > 100 ||
      !this.draft.place.trim() ||
      this.draft.place.length > 300 ||
      !civilDate(this.draft.occurredOn) ||
      !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(this.draft.startTime) ||
      (!this.past() && this.draft.occurredOn < today())
    ) {
      this.modalMessage.set(
        'Preencha nome, tipo e local, uma data válida de hoje em diante e horário válido.',
      );
      this.modalState.set('invalid');
      return;
    }
    const selected = this.selected();
    const candidate: EventWrite = {
      ...this.draft,
      name: this.draft.name.trim(),
      type: this.draft.type.trim(),
      place: this.draft.place.trim(),
    };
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
      generation = this.auth.generation;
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
        this.closeConfirmation();
        this.message.set('Evento inativado. O histórico foi preservado.');
      } else if (result) this.selected.set(result);
      await this.refreshRows(revision, generation);
      if (this.current(revision, generation) && command.kind !== 'delete')
        setTimeout(
          () => this.host.nativeElement.querySelector<HTMLElement>('#event-modal-message')?.focus(),
        );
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
        this.failure(error, command.kind !== 'delete');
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
      generation = this.auth.generation;
    this.busy.set(true);
    try {
      if (command.kind === 'create') {
        // Natural name/date matches cannot prove whether this exact command committed.
        let cursor: string | undefined;
        do {
          const page = await firstValueFrom(this.api.list({}, cursor));
          if (!this.current(revision, generation)) return;
          cursor = page.page.next ?? undefined;
        } while (cursor);
        this.replaying.set(true);
        this.selected.set(null);
        this.draft = { ...command.input } as EventWrite;
        this.key = command.key;
        this.saved.set(false);
        this.editing.set(true);
        if (!this.modal()?.nativeElement.open) this.modal()?.nativeElement.showModal();
        this.modalMessage.set(
          'Consulta concluída. O resultado da criação ainda não foi confirmado. Salvar repete a mesma operação com a mesma chave, sem criar duplicidade.',
        );
      } else {
        const fresh = await firstValueFrom(this.api.get(command.record!.id));
        if (!this.current(revision, generation)) return;
        if (command.kind === 'delete') {
          this.removing.set(fresh);
          this.message.set(
            fresh.state === 'inactive'
              ? 'Consulta confirmou que o evento está inativo. O histórico foi preservado.'
              : 'Situação vigente consultada. Confira o evento antes de inativar novamente.',
          );
          this.closeConfirmation();
        } else {
          if (!this.canEdit(fresh)) {
            this.closeEditor();
            throw new HttpErrorResponse({ status: 403 });
          }
          this.selected.set(fresh);
          const intended = Object.fromEntries(
            Object.entries(command.input ?? {}).filter(
              ([key, value]) =>
                command.record![key as keyof EventWrite] !== value &&
                (fresh.occurredOn >= today() || ['name', 'type', 'place'].includes(key)),
            ),
          );
          this.draft = { ...this.input(fresh), ...intended };
          this.saved.set(false);
          this.editing.set(true);
          if (!this.modal()?.nativeElement.open) this.modal()?.nativeElement.showModal();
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
      if (this.current(revision, generation)) {
        this.modalMessage.set(
          'Não foi possível consultar a situação vigente. A escrita continua bloqueada.',
        );
        this.message.set(this.modalMessage());
        if (this.status(error) === 401 || this.status(error) === 403) this.failure(error, true);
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
    this.confirmation()?.nativeElement.showModal();
  }
  closeConfirmation(restore = true) {
    this.confirmation()?.nativeElement.close();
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
      this.closeEditor(false);
      this.closeConfirmation(false);
      this.rows.set([]);
      this.detail.set(null);
      this.identity.set('');
      this.people.set([]);
      this.pending = null;
      this.replaying.set(false);
      this.blocked.set(false);
      this.state.set(state);
      this.message.set(message);
    }
  }
}
