import { MatButtonModule } from '@angular/material/button';
import { Location } from '@angular/common';
import {
  Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, inject, signal,
  ChangeDetectionStrategy,
} from '@angular/core';
import { ActivatedRoute, ParamMap } from '@angular/router';
import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import { AcademicConclusionHistoryComponent } from './academic-conclusion-history.component';
import { ContextBadgeComponent } from '../../shared/ui/context-badge/context-badge.component';
import {
  PresentationState,
  StateBannerComponent,
} from '../../shared/ui/state-banner/state-banner.component';
import { RecordListComponent } from '../../shared/ui/record-list/record-list.component';
import { RecordModalComponent } from '../../shared/ui/record-modal/record-modal.component';
import { DraftCloseState } from '../../shared/ui/record-modal/draft-close.state';
import { AcademicCommand, AcademicOperationReceipts } from '../../core/services/academic-operation-receipts.service';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, Subscription, firstValueFrom, forkJoin, of, shareReplay, takeUntil } from 'rxjs';
import type { AcademicResult } from '../../shared/academic-result';
import { AuthService } from '../../core/services/auth.service';
import { GradesConsultationOriginService } from '../../core/services/grades-consultation-origin.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import {
  AcademicPeriod,
  AcademicFulfillment,
  ConclusionEvent,
  ConclusionState,
  ConclusionWrite,
  FulfillmentStatus,
  ManagementFulfillment,
  isConclusionEvent,
  AcademicRow,
  AcademicViewApi,
  InvalidAcademicResponse,
  JourneyChoice,
  ObligationLabel,
  civilDate,
} from './academic-view-api.service';

const civilDateValidator: ValidatorFn = (control) =>
  typeof control.value === 'string' && civilDate(control.value) ? null : { civilDate: true };
const orderedPeriod: ValidatorFn = (control) => {
  const from: unknown = control.get('dateFrom')?.value;
  const to: unknown = control.get('dateTo')?.value;
  return typeof from === 'string' && typeof to === 'string' && from > to
    ? { periodOrder: true }
    : null;
};

type State =
  | 'ready'
  | 'loading'
  | 'result'
  | 'empty'
  | 'invalid'
  | 'denied'
  | 'expired'
  | 'conflict'
  | 'error'
  | 'unknown';
type ReadNotice = { state: PresentationState; message: string };
const noNotice: ReadNotice = { state: 'ready', message: '' };

type ObligationEntry = { journeyId: string; obligationId: string };
const canonicalId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function readObligationEntry(params: ParamMap): ObligationEntry | 'invalid' | null {
  const journeys = params.getAll('journeyId');
  const obligations = params.getAll('obligationId');
  if (!journeys.length && !obligations.length) return null;
  if (journeys.length !== 1 || obligations.length !== 1 ||
      !canonicalId.test(journeys[0]) || !canonicalId.test(obligations[0])) return 'invalid';
  return { journeyId: journeys[0], obligationId: obligations[0] };
}

function statusCode(error: unknown): number {
  return error instanceof ApiError
      ? error.envelope.statusCode
      : error instanceof HttpErrorResponse
        ? error.status
        : 0;
}

function queryNotice(error: unknown): ReadNotice {
  const status = statusCode(error);
  if (status === 401) return { state: 'expired', message: 'Sua sessão terminou.' };
  if (status === 403 || status === 404)
    return { state: 'denied', message: 'Consulta indisponível no contexto atual.' };
  if (status === 409)
    return { state: 'conflict', message: 'Os dados mudaram. Inicie uma nova consulta.' };
  if (error instanceof InvalidAcademicResponse)
    return { state: 'unknown', message: 'A resposta acadêmica não pôde ser confirmada.' };
  return { state: 'error', message: 'Não foi possível consultar. Tente novamente.' };
}

@Component({
  selector: 'app-academic-view',
  standalone: true,
  imports: [
    MatButtonModule,
    ReactiveFormsModule,
    ContextBadgeComponent,
    StateBannerComponent,
    RecordListComponent,
    RecordModalComponent,
    AcademicConclusionHistoryComponent,
  ],
  templateUrl: './academic-view.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './academic-view.component.scss',
})
export class AcademicViewComponent {
  private readonly api = inject(AcademicViewApi);
  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly destroy = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly location = inject(Location);
  private readonly consultationOrigins = inject(GradesConsultationOriginService);
  private gradesConsultationId: string | null = null;
  private readonly injector = inject(Injector);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly obligationEntry = signal<ObligationEntry | 'invalid' | null>(null);
  readonly entryNotice = signal(noNotice);
  readonly selectedObligation = computed(() => {
    const entry = this.obligationEntry();
    return entry && entry !== 'invalid' ? this.obligations().get(entry.obligationId) ?? null : null;
  });
  readonly displayedPeriods = computed(() => {
    const periods = this.fulfillment()?.periods ?? [];
    const entry = this.obligationEntry();
    if (!entry || entry === 'invalid') return periods;
    return periods
      .map((period) => ({ ...period, obligations: period.obligations.filter(({ obligationId }) => obligationId === entry.obligationId) }))
      .filter((period) => period.obligations.length > 0);
  });
  private entryRead?: Subscription;
  private entryRevision = 0;
  readonly auth = inject(AuthService);
  readonly allowed = computed(() =>
    ['master', 'administrator', 'teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly rows = signal<AcademicRow[]>([]);
  readonly next = signal<string | null>(null);
  readonly state = signal<State>('ready');
  readonly message = signal('Informe o início e o fim do período para consultar.');
  readonly form = new FormGroup(
    {
      dateFrom: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, civilDateValidator],
      }),
      dateTo: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, civilDateValidator],
      }),
    },
    { validators: orderedPeriod },
  );
  readonly presentation = computed<PresentationState>(() => {
    const state = this.state();
    return state === 'result' ? 'ready' : state === 'invalid' ? 'error' : state;
  });
  readonly journeys = signal<JourneyChoice[]>([]);
  readonly journeysNext = signal<string | null>(null);
  readonly journeysNotice = signal(noNotice);
  readonly selectedJourney = signal('');
  readonly results = signal<AcademicResult[]>([]);
  readonly resultsNext = signal<string | null>(null);
  readonly resultsNotice = signal(noNotice);
  private readonly obligations = signal<ReadonlyMap<string, ObligationLabel>>(new Map());
  readonly sourceLabel: Record<AcademicResult['sourceKind'], string> = {
    local: 'Participação local',
    full_recognition: 'Reconhecimento integral',
    partial_entry: 'Nota de ingresso parcial',
  };
  readonly resultLabel: Record<AcademicResult['status'], string> = {
    pending: 'Pendente',
    approved: 'Aprovado',
    failed: 'Reprovado',
  };
  readonly manager = computed(() => {
    const role = this.auth.context()?.role;
    return role === 'master' || role === 'administrator';
  });
  readonly fulfillment = signal<AcademicFulfillment | null>(null);
  readonly fulfillmentNotice = signal(noNotice);
  private readonly fulfillmentObligations = signal<ReadonlyMap<string, ObligationLabel> | null>(null);
  readonly fulfillmentLabels: Record<FulfillmentStatus, string> = {
    pending: 'Pendente', fulfilled: 'Cumprida', unfulfilled: 'Não cumprida',
  };
  readonly conclusionLabels: Record<ConclusionState, string> = {
    not_recorded: 'Sem conclusão registrada', valid: 'Válida',
    invalid: 'Inválida', pending_verification: 'Pendente de conferência',
  };
  readonly decisionOpen = signal(false);
  readonly decisionSnapshot = signal<ManagementFulfillment | null>(null);
  readonly decisionNotice = signal(noNotice);
  readonly decisionFeedback = signal('');
  readonly decisionPending = signal<{ command: AcademicCommand; body: ConclusionWrite } | null>(null);
  readonly confirmedDecisionMessage = signal('');
  readonly decisionConfirmed = signal(false);
  readonly decisionForm = new FormGroup({
    state: new FormControl<ConclusionWrite['state'] | ''>('', {
      nonNullable: true, validators: [Validators.required],
    }),
    reason: new FormControl('', {
      nonNullable: true, validators: [Validators.required, Validators.pattern(/\S/), Validators.maxLength(500)],
    }),
  });
  private readonly decisionFields = toSignal(this.decisionForm.valueChanges, {
    initialValue: this.decisionForm.getRawValue(),
  });
  private readonly decisionDraft = new DraftCloseState();
  readonly conclusionHistory = signal<ConclusionEvent[]>([]);
  readonly conclusionNext = signal<string | null>(null);
  readonly conclusionNotice = signal(noNotice);
  private fulfillmentRead?: Subscription;
  private fulfillmentRevision = 0;
  private historyRead?: Subscription;

  private journeyRead?: Subscription;
  private resultRead?: Subscription;
  private journeyRevision = 0;
  private resultRevision = 0;
  private request?: Subscription;
  private revision = 0;
  private period: AcademicPeriod | null = null;
  constructor() {
    const destroy = inject(DestroyRef);
    this.auth.contextChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      this.reset();
      this.resetJourneys();
      this.form.reset(undefined, { emitEvent: false });
      this.state.set('expired');
      this.message.set('O contexto foi encerrado. Entre novamente ou consulte no contexto atual.');
      const entry = this.obligationEntry();
      this.entryRead?.unsubscribe();
      if (this.gradesConsultationId) {
        this.entryRevision++;
        this.obligationEntry.set(null);
        this.entryNotice.set(noNotice);
      } else if (entry) {
        const revision = ++this.entryRevision;
        queueMicrotask(() => {
          if (!destroy.destroyed && revision === this.entryRevision) this.openObligationEntry(entry);
        });
      }
    });
    this.route.queryParamMap.pipe(takeUntilDestroyed(destroy)).subscribe((params) => {
      const state = this.location.getState();
      const originId = state && typeof state === 'object' && 'gradesConsultationId' in state
        ? state.gradesConsultationId
        : null;
      this.gradesConsultationId = typeof originId === 'string' ? originId : null;
      this.openObligationEntry(readObligationEntry(params));
    });
    this.form.valueChanges.pipe(takeUntilDestroyed(destroy)).subscribe(() => this.changeDates());
    destroy.onDestroy(() => {
      this.reset();
      this.resetJourneys();
      this.entryRead?.unsubscribe();
    });
  }

  private openObligationEntry(entry: ObligationEntry | 'invalid' | null) {
    const revision = ++this.entryRevision;
    this.entryRead?.unsubscribe();
    this.resetJourneys();
    this.obligationEntry.set(entry);
    this.entryNotice.set(noNotice);
    if (!entry) return;
    const generation = this.auth.generation;
    const current = () => revision === this.entryRevision && generation === this.auth.generation;
    afterNextRender(() => {
      if (current()) this.element.nativeElement.querySelector<HTMLElement>('[data-academic-view-title]')?.focus();
    }, { injector: this.injector });
    if (entry === 'invalid' || !this.allowed() ||
        (this.gradesConsultationId !== null && !this.consultationOrigins.matches(this.gradesConsultationId, entry))) {
      this.denyObligationEntry();
      return;
    }
    this.entryNotice.set({ state: 'loading', message: 'Consultando a obrigação do percurso…' });
    this.entryRead = this.api.obligationLabels(entry.journeyId).subscribe({
      next: (labels) => {
        if (!current()) return;
        if (!labels.some(({ id }) => id === entry.obligationId)) {
          this.denyObligationEntry();
          return;
        }
        const authorizedLabels = of(labels);
        this.obligations.set(new Map(labels.map((row) => [row.id, row])));
        this.entryNotice.set(noNotice);
        this.selectedJourney.set(entry.journeyId);
        this.loadResults(undefined, authorizedLabels);
        this.loadFulfillment(false, authorizedLabels);
      },
      error: (error: unknown) => {
        if (current()) this.denyObligationEntry(error);
      },
    });
  }

  retryObligationEntry() {
    this.openObligationEntry(this.obligationEntry());
  }

  private denyObligationEntry(error?: unknown) {
    this.resetJourneys();
    const notice = error ? queryNotice(error) : { state: 'denied' as const, message: '' };
    if (this.gradesConsultationId && ['denied', 'expired'].includes(notice.state)) {
      this.consultationOrigins.forget(this.gradesConsultationId);
    }
    this.entryNotice.set(notice.state === 'denied'
      ? { state: 'denied', message: 'Obrigação indisponível no contexto atual.' }
      : notice);
  }

  changeDates() {
    this.reset();
    this.state.set('ready');
    this.message.set('Período alterado. Consulte novamente para atualizar o recorte.');
  }
  consult() {
    this.reset();
    if (!this.allowed()) {
      this.state.set(this.auth.context() ? 'denied' : 'expired');
      this.message.set(
        this.auth.context()
          ? 'Consulta não permitida neste contexto.'
          : 'Sua sessão terminou. Entre novamente.',
      );
      return;
    }
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.state.set('invalid');
      this.message.set('Informe datas válidas; o início deve ser anterior ou igual ao fim.');
      return;
    }
    this.period = this.form.getRawValue();
    this.load();
  }
  nextPage() {
    if (this.state() === 'loading' || !this.next() || !this.period || !this.allowed()) return;
    const cursor = this.next()!;
    this.load(cursor);
  }
  loadJourneys(cursor?: string) {
    if (!this.allowed() || this.decisionPending() || this.journeysNotice().state === 'loading') return;
    this.resetJourneys();
    const revision = this.journeyRevision;
    const generation = this.auth.generation;
    this.journeysNotice.set({ state: 'loading', message: 'Consultando percursos…' });
    const current = () => revision === this.journeyRevision && generation === this.auth.generation;

    this.journeyRead = this.api.journeys(cursor).subscribe({
      next: ({ data, page }) => {
        if (!current()) return;
        this.journeys.set(data);
        this.journeysNext.set(page.next);
        this.journeysNotice.set(
          data.length ? noNotice : { state: 'empty', message: 'Nenhum percurso no seu recorte.' },
        );
      },
      error: (error: unknown) => {
        if (current()) this.journeysNotice.set(queryNotice(error));
      },
    });
  }

  nextJourneys() {
    const cursor = this.journeysNext();
    if (cursor) this.loadJourneys(cursor);
  }

  selectJourney(id: string) {
    if (id === this.selectedJourney() || this.decisionPending()) return;
    this.resetResults();
    if (!id || !this.allowed() || !this.journeys().some((row) => row.id === id)) return;
    this.selectedJourney.set(id);
    const labels = this.api.obligationLabels(id).pipe(shareReplay({ bufferSize: 1, refCount: true }));
    this.loadResults(undefined, labels);
    this.loadFulfillment(false, labels);
  }

  nextResults() {
    const cursor = this.resultsNext();
    if (cursor) this.loadResults(cursor);
  }

  loadResults(cursor?: string, initialLabels?: Observable<ObligationLabel[]>) {
    const journeyId = this.selectedJourney();
    if (!journeyId || !this.allowed()) return;
    const revision = ++this.resultRevision;
    const generation = this.auth.generation;
    this.resultRead?.unsubscribe();
    this.results.set([]);
    this.resultsNext.set(null);
    this.resultsNotice.set({ state: 'loading', message: 'Consultando resultados do percurso…' });
    const current = () =>
      revision === this.resultRevision &&
      generation === this.auth.generation &&
      journeyId === this.selectedJourney();

    const entry = this.obligationEntry();
    this.resultRead = forkJoin({
      results: entry && entry !== 'invalid'
        ? this.api.resultForObligation(journeyId, entry.obligationId)
        : this.api.results(journeyId, cursor),
      labels: cursor ? of([...this.obligations().values()]) : initialLabels ?? this.api.obligationLabels(journeyId),
    }).subscribe({
      next: ({ results, labels }) => {
        if (!current()) return;
        const byId = new Map(labels.map((row) => [row.id, row]));
        if (results.data.some((row) => !byId.has(row.obligationId))) {
          this.resultsNotice.set(queryNotice(new InvalidAcademicResponse()));
          return;
        }
        this.obligations.set(byId);
        this.results.set(results.data);
        this.resultsNext.set(results.page.next);
        this.resultsNotice.set(
          results.data.length
            ? noNotice
            : { state: 'empty', message: 'Nenhum resultado vigente para este percurso.' },
        );
      },
      error: (error: unknown) => {
        if (!current()) return;
        const notice = queryNotice(error);
        if (notice.state === 'denied' || notice.state === 'expired') {
          if (this.obligationEntry()) this.denyObligationEntry(error);
          else {
            this.resetJourneys();
            this.journeysNotice.set(notice);
          }
          return;
        }
        this.resultsNotice.set(notice);
      },
    });
  }

  private fulfillmentScope(): AcademicFulfillment['scope'] {
    return this.manager() ? 'journey' : this.auth.context()?.role === 'student' ? 'own_journey' : 'authorized_obligations';
  }

  loadFulfillment(
    forDecision = false,
    initialLabels?: Observable<ObligationLabel[]>,
    confirmedMessage = '',
  ) {
    const id = this.selectedJourney();
    if (!id || !this.allowed() || (forDecision && !this.manager())) return;
    this.fulfillmentRead?.unsubscribe();
    const revision = ++this.fulfillmentRevision;
    const generation = this.auth.generation;
    const current = () => revision === this.fulfillmentRevision && generation === this.auth.generation &&
      id === this.selectedJourney() && (!forDecision || (this.decisionOpen() && this.manager()));
    const loading: ReadNotice = { state: 'loading', message: 'Consultando apuração do percurso…' };
    if (forDecision || confirmedMessage) {
      this.decisionNotice.set(confirmedMessage
        ? { state: 'loading', message: confirmedMessage + ' Consultando a apuração vigente…' }
        : loading);
    } else {
      this.fulfillmentNotice.set(loading);
    }
    this.fulfillmentRead = forkJoin({
      result: this.api.fulfillment(id, this.fulfillmentScope()),
      labels: initialLabels ?? this.api.obligationLabels(id),
    }).subscribe({
      next: ({ result, labels }) => {
        if (!current()) return;
        const byId = new Map(labels.map(label => [label.id, label]));
        const seen = new Set<string>();
        const complete = result.periods.every(period => period.obligations.every(row => {
          if (seen.has(row.obligationId) || byId.get(row.obligationId)?.ordinal !== period.ordinal)
            return false;
          seen.add(row.obligationId);
          return true;
        }));
        const entry = this.obligationEntry();
        if (entry && entry !== 'invalid' && !seen.has(entry.obligationId)) {
          this.denyObligationEntry();
          return;
        }
        if (!complete || byId.size !== labels.length || seen.size !== byId.size) {
          const notice = queryNotice(new InvalidAcademicResponse());
          if (confirmedMessage) this.pendingDecisionRead(confirmedMessage);
          else if (forDecision) this.decisionNotice.set({ ...notice, state: 'conflict' });
          else this.fulfillmentNotice.set(notice);
          return;
        }
        const sentSnapshot = this.decisionSnapshot();
        if (confirmedMessage && (!sentSnapshot || result.scope !== 'journey' || result.version <= sentSnapshot.version)) {
          this.pendingDecisionRead(confirmedMessage);
          return;
        }
        this.fulfillmentObligations.set(byId);
        if ((forDecision || confirmedMessage) && result.scope === 'journey') this.decisionSnapshot.set(result);
        this.fulfillment.set(result);
        this.fulfillmentNotice.set(noNotice);
        if (confirmedMessage) {
          this.finishDecision(confirmedMessage + ' Apuração vigente consultada.');
        } else if (forDecision) {
          this.decisionNotice.set({
            state: 'ready',
            message: 'Apuração atualizada. Confira os dados antes de confirmar.',
          });
        }
      },
      error: (error: unknown) => {
        if (!current()) return;
        const notice = queryNotice(error);
        if (notice.state === 'denied' || notice.state === 'expired') {
          if (this.obligationEntry()) this.denyObligationEntry(error);
          else {
            this.resetJourneys();
            this.journeysNotice.set(notice);
          }
          return;
        }
        if (confirmedMessage) this.pendingDecisionRead(confirmedMessage);
        else if (forDecision) this.decisionNotice.set({ ...notice, state: 'conflict' });
        else this.fulfillmentNotice.set(notice);
      },
    });
  }

  loadConclusions(cursor?: string) {
    const id = this.selectedJourney();
    if (!id || !this.manager()) return;
    this.historyRead?.unsubscribe();
    const generation = this.auth.generation;
    this.conclusionNotice.set({ state: 'loading', message: 'Consultando histórico…' });
    this.historyRead = this.api.conclusions(id, cursor).subscribe({
      next: ({ data, page }) => {
        if (generation !== this.auth.generation || !this.manager() || id !== this.selectedJourney()) return;
        this.conclusionHistory.update(rows => cursor ? [...rows, ...data] : data);
        this.conclusionNext.set(page.next);
        this.conclusionNotice.set(data.length ? noNotice : { state: 'empty', message: 'Sem decisões registradas.' });
      },
      error: (error: unknown) => {
        if (generation !== this.auth.generation || id !== this.selectedJourney()) return;
        const notice = queryNotice(error);
        if (notice.state === 'denied' || notice.state === 'expired') {
          if (this.obligationEntry()) this.denyObligationEntry(error);
          else {
            this.resetJourneys();
            this.journeysNotice.set(notice);
          }
          return;
        }
        this.conclusionNotice.set(notice);
      },
    });
  }

  beginDecision() {
    const snapshot = this.fulfillment();
    if (!this.manager() || snapshot?.scope !== 'journey' || snapshot.journeyId !== this.selectedJourney()) return;
    if (this.decisionPending()) {
      this.decisionOpen.set(true);
      return;
    }
    if (this.fulfillmentNotice().state !== 'ready') return;
    this.resetDecision();
    this.decisionSnapshot.set(snapshot);
    this.decisionDraft.captureBaseline(this.decisionValue());
    this.decisionOpen.set(true);
    this.loadFulfillment(true);
  }

  private decisionValue() {
    this.decisionFields();
    const { state, reason } = this.decisionForm.getRawValue();
    return { state, reason: reason.trim() };
  }

  decisionChanged() {
    return !this.decisionConfirmed() && !this.decisionPending() && this.decisionDraft.hasChanges(this.decisionValue());
  }

  private awaitContext<T>(result: Observable<T>) {
    return firstValueFrom(result.pipe(takeUntil(this.auth.contextChanged), takeUntilDestroyed(this.destroy)));
  }

  async submitDecision() {
    const snapshot = this.decisionSnapshot();
    const { state, reason } = this.decisionValue();
    if (!this.manager() || !snapshot || !this.decisionOpen() || this.decisionConfirmed() || this.decisionNotice().state !== 'ready') return;
    if (!state || this.decisionForm.invalid) {
      this.decisionForm.markAllAsTouched();
      this.decisionNotice.set({ state: 'ready', message: 'Selecione a decisão e informe o motivo.' });
      return;
    }
    if (snapshot.status === 'pending') {
      this.decisionNotice.set({ state: 'ready', message: 'Conclua a apuração das obrigações antes de confirmar.' });
      return;
    }
    const body = { state, reason };
    const prepared = this.api.confirmConclusion(snapshot, body);
    const pending = { command: prepared.command, body };
    this.decisionPending.set(pending);
    this.decisionNotice.set({ state: 'loading', message: 'Enviando decisão…' });
    try {
      const response = await this.awaitContext(prepared.response);
      if (this.decisionPending() !== pending) return;
      const version = response.body?.meta?.version;
      const etag = response.headers.get('ETag');
      if (response.status !== 201 || version !== snapshot.version + 1 ||
          (etag !== null && etag !== '"' + version + '"') ||
          !this.confirmedDecision(response.body?.data, snapshot, body)) {
        throw new Error('Confirmação inválida.');
      }
      this.confirmDecision('Decisão registrada.');
    } catch (error) {
      if (this.decisionPending() !== pending || this.rejectDecisionAuthority(error)) return;
      const status = statusCode(error);
      if (!status || status >= 500 || (status >= 200 && status < 300) ||
          (error instanceof ApiError && error.envelope.body.code === 'OPERATION_PENDING')) {
        this.decisionNotice.set({ state: 'unknown', message: 'Resultado desconhecido. Consulte o recibo do pedido original.' });
        return;
      }
      this.decisionPending.set(null);
      this.decisionNotice.set(status === 409
        ? { state: 'conflict', message: 'A apuração mudou. Consulte os dados atuais antes de confirmar.' }
        : { state: 'ready', message: status === 422 ? 'A decisão não corresponde à apuração. Confira os dados.' : 'A decisão não foi enviada.' });
    }
  }

  private confirmedDecision(
    value: unknown, snapshot: ManagementFulfillment, body: ConclusionWrite,
  ): value is ConclusionEvent {
    return isConclusionEvent(value, snapshot.journeyId) && value.state === body.state && value.reason === body.reason;
  }

  async recoverDecision() {
    if (this.decisionNotice().state === 'conflict') {
      this.loadFulfillment(true);
      return;
    }
    const pending = this.decisionPending();
    const snapshot = this.decisionSnapshot();
    if (!this.manager() || !pending || !snapshot || this.decisionNotice().state !== 'unknown') return;
    const confirmedMessage = this.confirmedDecisionMessage();
    if (confirmedMessage) {
      this.loadFulfillment(false, undefined, confirmedMessage);
      return;
    }
    this.decisionNotice.set({ state: 'loading', message: 'Consultando recibo…' });
    try {
      const receipt = await this.awaitContext(this.receipts.lookup(pending.command));
      if (this.decisionPending() !== pending) return;
      if (receipt.operationId !== 'confirmAcademicConclusion' ||
          !receipt.resourceIds.includes(snapshot.journeyId) ||
          !this.confirmedDecision(receipt.result, snapshot, pending.body) ||
          !receipt.resourceIds.includes(receipt.result.id)) throw new Error('Recibo incompatível.');
      const label = this.conclusionLabels[receipt.result.state];
      this.confirmDecision('Decisão confirmada pelo recibo. Decisão registrada nessa operação: ' + label + '.');
    } catch (error) {
      if (this.decisionPending() !== pending || this.rejectDecisionAuthority(error, true)) return;
      let unchanged = false;
      if (statusCode(error) === 404) {
        try {
          const current = await this.awaitContext(this.api.fulfillment(snapshot.journeyId, 'journey'));
          if (this.decisionPending() !== pending) return;
          unchanged = current.scope === 'journey' && current.version === snapshot.version;
        } catch (readError) {
          if (this.decisionPending() !== pending || this.rejectDecisionAuthority(readError)) return;
        }
      }
      this.decisionNotice.set({
        state: 'unknown',
        message: unchanged
          ? 'A versão da apuração permanece igual. O recibo ainda não confirmou o pedido original.'
          : 'O recibo ainda não confirmou o pedido.',
      });
    }
  }

  closeDecision() {
    if (this.decisionPending()) this.decisionOpen.set(false);
    else this.resetDecision();
  }

  private rejectDecisionAuthority(error: unknown, receipt = false) {
    if (!(receipt ? [401, 403] : [401, 403, 404]).includes(statusCode(error))) return false;
    if (this.obligationEntry()) this.denyObligationEntry(error);
    else {
      const notice = queryNotice(error);
      this.resetJourneys();
      this.journeysNotice.set(notice);
    }
    return true;
  }

  private confirmDecision(message: string) {
    this.decisionConfirmed.set(true);
    this.confirmedDecisionMessage.set(message);
    this.loadFulfillment(false, undefined, message);
  }

  private pendingDecisionRead(message: string) {
    this.decisionNotice.set({
      state: 'unknown',
      message: message + ' A atualização dos dados vigentes segue pendente.',
    });
  }

  private finishDecision(message: string) {
    const historyState = this.conclusionNotice().state;
    const refreshHistory = this.conclusionHistory().length > 0 || historyState === 'empty' || historyState === 'loading';
    if (this.decisionOpen()) {
      this.decisionPending.set(null);
      this.confirmedDecisionMessage.set('');
      this.decisionDraft.captureBaseline(this.decisionValue());
      this.decisionNotice.set({ state: 'ready', message });
    } else {
      this.resetDecision();
      this.decisionFeedback.set(message);
    }
    if (refreshHistory) this.loadConclusions();
  }

  private resetDecision() {
    this.decisionOpen.set(false);
    this.decisionSnapshot.set(null);
    this.decisionConfirmed.set(false);
    this.decisionPending.set(null);
    this.confirmedDecisionMessage.set('');
    this.decisionNotice.set(noNotice);
    this.decisionFeedback.set('');
    this.decisionForm.reset();
    this.decisionDraft.clear();
  }

  subjectLabel(id: string, fulfillment = false): string {
    const obligation = fulfillment ? this.fulfillmentObligations()?.get(id) : this.obligations().get(id);
    return obligation ? obligation.subjectName + ' · Ordinal ' + obligation.ordinal : '';
  }

  attendanceLabel(result: AcademicResult): string {
    if (result.attendanceStatus === 'not_assessable') return 'Não apurável';
    if (result.attendanceStatus === 'pending') return 'Pendente';
    return result.attendancePercent === null ? 'Não informada' : result.attendancePercent + '%';
  }

  private resetJourneys() {
    this.journeyRevision++;
    this.journeyRead?.unsubscribe();
    this.journeyRead = undefined;
    this.journeys.set([]);
    this.journeysNext.set(null);
    this.journeysNotice.set(noNotice);
    this.resetResults();
  }

  private resetResults() {
    this.resultRevision++;
    this.resultRead?.unsubscribe();
    this.resultRead = undefined;
    this.selectedJourney.set('');
    this.results.set([]);
    this.resultsNext.set(null);
    this.resultsNotice.set(noNotice);
    this.obligations.set(new Map());
    this.fulfillmentRevision++;
    this.fulfillmentRead?.unsubscribe();
    this.fulfillment.set(null);
    this.fulfillmentObligations.set(null);
    this.fulfillmentNotice.set(noNotice);
    this.historyRead?.unsubscribe();
    this.conclusionHistory.set([]);
    this.conclusionNext.set(null);
    this.conclusionNotice.set(noNotice);
    this.resetDecision();
  }

  private reset() {
    this.revision++;
    this.request?.unsubscribe();
    this.request = undefined;
    this.rows.set([]);
    this.next.set(null);
    this.period = null;
  }
  private load(cursor?: string) {
    if (!this.period) return;
    const revision = ++this.revision;
    const generation = this.auth.generation;
    const context = this.auth.context();
    this.request?.unsubscribe();
    this.rows.set([]);
    this.next.set(null);
    this.state.set('loading');
    this.message.set('Consultando o recorte autorizado…');
    const current = () =>
      revision === this.revision &&
      generation === this.auth.generation &&
      context?.organizationId === this.auth.context()?.organizationId &&
      context?.role === this.auth.context()?.role;
    this.request = this.api.query(this.period, cursor).subscribe({
      next: (page) => {
        if (!current()) return;
        this.rows.set(page.data);
        this.next.set(page.page.next);
        this.state.set(page.data.length ? 'result' : 'empty');
        this.message.set(
          page.data.length
            ? 'Página consultada no seu recorte autorizado.'
            : 'Nenhum resultado para o recorte autorizado.',
        );
      },
      error: (error: unknown) => {
        if (!current()) return;
        this.rows.set([]);
        this.next.set(null);
        this.period = null;
        const status =
          error instanceof ApiError
            ? error.envelope.statusCode
            : error instanceof HttpErrorResponse
              ? error.status
              : 0;
        if (status === 401) {
          this.state.set('expired');
          this.message.set('Sua sessão terminou. Entre novamente.');
        } else if (status === 403 || status === 404) {
          this.state.set('denied');
          this.message.set('Consulta não permitida ou recurso indisponível neste contexto.');
        } else if (status === 409) {
          this.state.set('conflict');
          this.message.set(
            'Os dados ou a atuação mudaram. Consulte novamente para reiniciar a paginação.',
          );
        } else if (error instanceof InvalidAcademicResponse) {
          this.state.set('unknown');
          this.message.set('Não foi possível reconhecer a resposta. Consulte novamente.');
        } else {
          this.state.set('error');
          this.message.set(
            'Não foi possível concluir a consulta. Confira o período e consulte novamente.',
          );
        }
      },
    });
  }
}
