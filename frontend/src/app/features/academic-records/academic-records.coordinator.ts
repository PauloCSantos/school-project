import { isAcademicTimestamp } from '../../shared/academic-date';
import { Injectable, DestroyRef, computed, inject, signal } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { Observable, Subject, firstValueFrom, forkJoin, map, of, takeUntil } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { DraftCloseState, DraftValue } from '../../shared/ui/record-modal/draft-close.state';
import { LessonsApi, Lesson } from '../lessons';
import { DisplayReference } from '../users';
import { AcademicRecordsApi, PreparedAcademicWrite } from './academic-records-api.service';
import { AcademicCommand, AcademicOperationReceipts } from '../../core/services/academic-operation-receipts.service';
import type { AcademicAttempt } from '../../core/services/academic-participation-api.service';
import { AcademicApi, isOffering, type Offering } from '../academic-structure';
import {
  academicDecimal, academicScaleMaximum, compareAcademicDecimals, evaluationForm, gradeForm,
  validApplicationInstant, validCivilDate,
} from './academic-routine.forms';
import {
  AcademicRecord,
  AcademicOccurrence,
  AcademicAttemptEvaluationRequirement,
  EvaluationApplication,
  AttendanceOccurrence,
  ConcludedCorrection,
  OfferingPending,
  OfferingPendingSummary,
  Evaluation,
  Grade,
  Kind,
  Writes,
  Patches,
  isEvaluation,
  isGrade,
  isAttendance,
  isConcludedCorrection,
} from './academic-records.models';
import {
  CorrectionDraft, correctionBaseline, correctionForm, correctionWrite,
} from './concluded-corrections.forms';

type ClosureIntent =
  | { kind: 'pending' | 'history'; offering: Offering }
  | { kind: 'correction'; offering: Offering; record: Grade | AttendanceOccurrence }
  | { kind: 'reversal'; offering: Offering; event: ConcludedCorrection };
type ClosureCommand = {
  command: AcademicCommand;
  operationId: string;
  matches: (value: unknown, resourceIds?: readonly string[]) => boolean;
  submitted: CorrectionDraft;
  editVersion: number;
};
type ConfirmedClosure = { operation: ClosureCommand; message: string };
export type RoutineEntry =
  | { kind: 'menu' }
  | { kind: 'invalid' }
  | { kind: 'lesson'; lessonId: string; offeringId: string | null };
export type Mode = 'create' | 'edit' | 'deactivate' | 'entries';
type State = 'ready' | 'saving' | 'checking' | 'unknown' | 'conflict' | 'verified' | 'success';
type Pending = {
  kind: Kind;
  mode: Mode;
  record: AcademicRecord | null;
  body: Writes[Kind] | Patches[Kind];
  key: string;
  target?: string;
  add?: boolean;
  resultId?: string;
  refused?: boolean;
  acknowledged?: boolean;
  academic?: { command: AcademicCommand; operationId: string };
  scoreLexeme?: string;
  confirmingApplication?: boolean;
  historicalGrade?: HistoricalGradeIntent;
};
type DetachedAcademicEdit = {
  pending: Pending;
  state: State;
  message: string;
  targetUnavailable?: boolean;
};
type HistoricalGradeIntent = { attempt: AcademicAttempt; evaluationId: string };

@Injectable()
export class AcademicRecordsCoordinator {
  readonly api = inject(AcademicRecordsApi);
  private readonly destroyRef = inject(DestroyRef);
  private request<T>(request: Observable<T>) {
    return firstValueFrom(
      request.pipe(takeUntil(this.auth.contextChanged), takeUntilDestroyed(this.destroyRef)),
    );
  }
  private readonly lessonApi = inject(LessonsApi);
  private readonly structure = inject(AcademicApi);
  readonly routeEntry = signal<RoutineEntry>({ kind: 'menu' });
  readonly entryState = signal<'menu' | 'loading' | 'unavailable' | 'ready'>('menu');
  readonly entryOffering = signal<Offering | null>(null);
  private readonly receipts = inject(AcademicOperationReceipts);
  readonly auth = inject(AuthService);
  readonly allowed = computed(() =>
    ['master', 'administrator', 'teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly writer = computed(() => this.manager() || this.auth.context()?.role === 'teacher');
  readonly lessons = signal<Lesson[]>([]);
  readonly evaluations = signal<Evaluation[]>([]);
  readonly grades = signal<Grade[]>([]);
  readonly occurrences = signal<AttendanceOccurrence[]>([]);
  readonly loading = signal(false);
  readonly modalLoading = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly open = signal(false);
  readonly state = signal<State>('ready');
  readonly canStopTracking = signal(false);
  readonly pending = signal<Pending | null>(null);
  readonly detachedEdit = signal<DetachedAcademicEdit | null>(null);
  readonly detachedNotice = signal('');
  readonly pendingEvaluationId = computed(() => {
    const pending = this.detachedEdit()?.pending;
    return pending?.kind === 'evaluations' ? pending.record?.id : undefined;
  });
  readonly canResumePending = computed(() => {
    const detached = this.detachedEdit();
    const state = detached?.state ?? this.state();
    return !this.open() && (!!this.pending() || !!detached) && state !== 'saving' && state !== 'checking';
  });
  readonly locked = computed(() => this.modalLoading() || this.state() !== 'ready');
  readonly fieldsLocked = computed(() => this.locked() &&
    !(this.confirmingApplication() && this.state() === 'saving'));
  readonly days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  readonly dayNames: Record<string, string> = {
    monday: 'Segunda-feira',
    tuesday: 'Terça-feira',
    wednesday: 'Quarta-feira',
    thursday: 'Quinta-feira',
    friday: 'Sexta-feira',
    saturday: 'Sábado',
    sunday: 'Domingo',
  };
  kind: Kind = 'evaluations';
  mode: Mode = 'create';
  record: AcademicRecord | null = null;
  readonly evaluationForm = evaluationForm();
  readonly gradeForm = gradeForm();
  readonly confirmingApplication = signal(false);
  readonly applicationError = signal('');
  private readonly academicLessonLinked = signal<string | null>(null);
  private readonly routineWritable = signal(false);
  readonly routineOffering = signal<Offering | null>(null);
  readonly routineRecordsVersion = signal(0);
  readonly attempts = signal<AcademicAttempt[]>([]);
  readonly historicalAttempt = signal<AcademicAttempt | null>(null);
  readonly historyLoading = signal(false);
  readonly historyError = signal('');
  private readonly requirements = signal<AcademicAttemptEvaluationRequirement[]>([]);
  readonly endedAttempts = computed(() => this.attempts().filter((attempt) => attempt.state === 'ended'));
  readonly historyRows = computed(() => {
    const attempt = this.historicalAttempt();
    if (!attempt) return [];
    const grades = this.grades().filter((grade) => grade.attemptId === attempt.id && grade.state === 'active');
    const requirements = new Map(this.requirements().map((row) => [row.evaluationId, row.status]));
    return attempt.localEvaluationIds.map((evaluationId) => ({
      evaluationId,
      evaluation: this.evaluation(evaluationId),
      grade: grades.find((grade) => grade.evaluationId === evaluationId),
      status: requirements.get(evaluationId),
    }));
  });
  readonly closure = signal<ClosureIntent | null>(null);
  readonly routineBusy = signal(false);
  readonly closureOpen = signal(false);
  readonly closureState = signal<'ready' | 'loading' | 'saving' | 'conflict' | 'unknown' | 'success'>('ready');
  readonly closureMessage = signal('');
  readonly closureNotice = signal('');
  readonly closureSummary = signal<OfferingPendingSummary | null>(null);
  readonly closureItems = signal<OfferingPending[]>([]);
  readonly closureHistory = signal<ConcludedCorrection[]>([]);
  readonly closureTarget = signal<Grade | AttendanceOccurrence | null>(null);
  readonly closureCommand = signal<ClosureCommand | null>(null);
  readonly confirmedClosure = signal<ConfirmedClosure | null>(null);
  readonly closurePending = computed(() => !!(this.closureCommand() || this.confirmedClosure()));
  readonly closureFieldsLocked = computed(() =>
    this.closureState() !== 'ready' && !this.closureCommand() && !this.confirmedClosure() ||
    this.closureState() === 'conflict',
  );
  readonly closureForm = correctionForm();
  private closureEditVersion = 0;
  private readonly closureDraft = new DraftCloseState();
  private readonly closureFields = toSignal(this.closureForm.valueChanges, {
    initialValue: this.closureForm.getRawValue(),
  });
  private closureLoad = 0;

  historicalGrade: HistoricalGradeIntent | undefined;
  private routineLessonId = '';
  private readonly historyChanged = new Subject<void>();
  private historyVersion = 0;
  readonly attendanceForm = new FormGroup({
    lessonId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    studentId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    occurredOn: new FormControl('', { nonNullable: true, validators: Validators.required }),
    meeting: new FormControl('', { nonNullable: true, validators: Validators.required }),
    present: new FormControl(false, { nonNullable: true }),
  });
  readonly lessonFilter = new FormControl('', { nonNullable: true });
  readonly lessonFilterId = toSignal(this.lessonFilter.valueChanges, { initialValue: '' });
  get form() {
    return this.kind === 'evaluations'
      ? this.evaluationForm
      : this.kind === 'grades'
        ? this.gradeForm
        : this.attendanceForm;
  }
  // Read the active typed form; there is no independent copy of field state.
  get draft() {
    return {
      ...this.evaluationForm.getRawValue(),
      ...this.gradeForm.getRawValue(),
      ...this.attendanceForm.getRawValue(),
      lessonId:
        this.kind === 'evaluations'
          ? this.evaluationForm.controls.lessonId.value
          : this.attendanceForm.controls.lessonId.value,
      studentId:
        this.kind === 'grades'
          ? this.gradeForm.controls.studentId.value
          : this.attendanceForm.controls.studentId.value,
    };
  }
  private resetForms() {
    this.evaluationForm.reset();
    this.gradeForm.reset();
    this.attendanceForm.reset();
    this.evaluationForm.enable();
    this.gradeForm.enable();
    this.attendanceForm.enable();
    this.applicationError.set('');
    this.academicLessonLinked.set(null);
  }
  private readonly localDraft = new DraftCloseState();
  private generation = 0;
  private loadVersion = 0;
  private modalVersion = 0;
  constructor() {
    this.closureForm.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.closureEditVersion++;
    });
    this.auth.contextChanged.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.clearEntry();
    });
    this.lessonFilter.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (!this.closurePending()) this.resetClosure();
      this.clearRoutineScope();
    });
  }
  lesson(id?: string) {
    return this.lessons().find((x) => x.id === id);
  }
  evaluation(id?: string) {
    return this.evaluations().find((x) => x.id === id);
  }
  private readonly routineOccurrences = signal<ReadonlyMap<string, AcademicOccurrence>>(new Map());

  setRoutineScope(scope: {
    lessonId: string | null;
    offering: Offering | null;
    attempts: readonly AcademicAttempt[];
    occurrences: readonly AcademicOccurrence[];
  }) {
    const lessonId = this.lessonFilter.value;
    if (scope.lessonId && scope.lessonId !== lessonId) return;
    if (!scope.offering || !lessonId || !this.allowed()) {
      this.clearRoutineScope();
      return;
    }
    const sameOffering = this.routineOffering()?.id === scope.offering.id && lessonId === this.routineLessonId;
    this.routineLessonId = lessonId;
    this.routineOffering.set(scope.offering);
    this.attempts.set(scope.attempts.filter((row) =>
      row.lessonId === lessonId && row.offeringId === scope.offering?.id &&
      (this.auth.context()?.role !== 'teacher' || row.state === 'active')
    ));
    this.routineOccurrences.set(new Map(scope.occurrences.map(occurrence => [occurrence.id, occurrence])));
    const selected = this.historicalAttempt();
    if (!sameOffering || (selected && !this.endedAttempts().some((row) => row.id === selected.id))) {
      void this.selectHistoricalAttempt('');
    }
  }

  setRoutineWritable(writable: boolean) {
    this.routineWritable.set(writable);
  }

  private clearRoutineScope() {
    this.routineLessonId = '';
    this.routineOffering.set(null);
    this.routineWritable.set(false);
    this.routineOccurrences.set(new Map());
    this.attempts.set([]);
    void this.selectHistoricalAttempt('');
  }

  closureTitle() {
    const intent = this.closure();
    if (intent?.kind === 'reversal') return 'Reverter ajuste';
    if (intent?.kind === 'correction') return isGrade(intent.record) ? 'Corrigir nota' : 'Corrigir presença';
    return intent?.kind === 'history'
      ? 'Histórico de ajustes'
      : this.manager() ? 'Conferir e concluir realização' : 'Consultar pendências';
  }

  canCorrectConcluded(record: AcademicRecord): record is Grade | AttendanceOccurrence {
    const offering = this.routineOffering();
    return !!offering && this.canCorrectInOffering(record, offering);
  }

  private canCorrectInOffering(record: AcademicRecord, offering: Offering): record is Grade | AttendanceOccurrence {
    if (!this.manager() || offering.state !== 'concluded' || record.state !== 'active' ||
        !('studentId' in record)) return false;
    const attempts = this.attempts().filter(attempt => attempt.offeringId === offering.id &&
      attempt.studentId === record.studentId);
    if (isGrade(record)) return !!record.attemptId && attempts.some(attempt => attempt.id === record.attemptId);
    if (!isAttendance(record) || !record.realizedOccurrenceId ||
        typeof record.present !== 'boolean' || !validCivilDate(record.occurredOn)) return false;
    const day = record.occurredOn;
    const occurrence = this.routineOccurrences().get(record.realizedOccurrenceId);
    if (occurrence?.state !== 'realized' || occurrence.lessonId !== record.lessonId ||
        occurrence.occurredOn !== day) return false;
    return day >= offering.startsOn && day <= offering.endsOn && attempts.some(attempt =>
      attempt.lessonId === record.lessonId && day >= attempt.participationFrom &&
      (!attempt.participationTo || day <= attempt.participationTo) &&
      (attempt.state === 'active' || day <= attempt.endedOn));
  }

  beginClosure(kind: 'pending' | 'history') {
    const offering = this.routineOffering();
    if (!offering || !this.writer() || (kind === 'history' && !this.manager())) return;
    return this.openClosure({ kind, offering });
  }

  beginConcludedCorrection(record: AcademicRecord) {
    const offering = this.routineOffering();
    if (!offering || !this.canCorrectConcluded(record)) return;
    return this.openClosure({ kind: 'correction', offering, record });
  }

  beginConcludedReversal(event: ConcludedCorrection) {
    const offering = this.closure()?.offering;
    if (offering?.id === event.offeringId && this.manager())
      return this.openClosure({ kind: 'reversal', offering, event });
    return undefined;
  }

  private async openClosure(intent: ClosureIntent) {
    if (this.open() || this.closurePending() || this.pending() || this.detachedEdit() ||
        this.routineBusy() || this.closureState() === 'loading') return;
    this.resetClosure();
    this.closure.set(intent);
    const needsTarget = intent.kind === 'correction' || intent.kind === 'reversal';
    if (!needsTarget) this.closureOpen.set(true);
    const generation = this.generation;
    await this.loadClosure(intent);
    const current = this.closure();
    if (needsTarget && generation === this.generation &&
        current?.kind === intent.kind && current.offering.id === intent.offering.id)
      this.closureOpen.set(true);
  }

  private closeFields(): CorrectionDraft {
    this.closureFields();
    const { reason, score, presence, side } = this.closureForm.getRawValue();
    return { reason: reason.trim(), score: academicDecimal(score) ?? score.trim(), presence, side };
  }

  closureDraftChanged() {
    const kind = this.closure()?.kind;
    const draft = this.closeFields();
    if (!this.closureTarget() || this.closureState() === 'success' ||
        (kind !== 'correction' && kind !== 'reversal')) return false;
    const operation = this.closureCommand() ?? this.confirmedClosure()?.operation;
    if (operation) return this.closureEditVersion !== operation.editVersion;
    return this.closureDraft.hasChanges(draft);
  }

  private async loadClosure(
    intent: ClosureIntent,
    preserveDraft = false,
    confirmation?: ConfirmedClosure,
  ) {
    const sequence = ++this.closureLoad;
    this.closureState.set('loading');
    this.closureMessage.set(confirmation?.message ?? '');
    let readingOffering = true;
    try {
      const offering = (await this.request(this.api.offering(intent.offering.id))).data;
      if (sequence !== this.closureLoad) return;
      if (!isOffering(offering) || offering.id !== intent.offering.id)
        throw new Error('Realização sem confirmação.');
      readingOffering = false;
      if (intent.kind === 'pending') {
        const { summary, items } = await this.request(forkJoin({
          summary: this.api.pendingSummary(offering.id), items: this.api.pendingItems(offering.id),
        }));
        if (sequence !== this.closureLoad) return;
        if (summary.data.offeringId !== offering.id || summary.meta.version !== offering.version ||
            summary.data.pendingCount !== items.length || typeof summary.data.canClose !== 'boolean' ||
            (summary.data.canClose && items.length > 0)) throw new Error('As pendências mudaram durante a consulta.');
        this.closureSummary.set(summary.data);
        this.closureItems.set(items);
      } else if (intent.kind === 'history') {
        const events = await this.request(this.api.corrections(offering.id));
        if (sequence !== this.closureLoad) return;
        this.closureHistory.set(events);
      } else if ('record' in intent || 'event' in intent) {
        const kind = 'record' in intent
          ? isGrade(intent.record) ? 'grades' : 'attendance-occurrences'
          : intent.event.targetKind === 'grade' ? 'grades' : 'attendance-occurrences';
        const id = 'record' in intent ? intent.record.id : intent.event.targetId;
        const { record: { data }, history } = await this.request(forkJoin({
          record: this.api.get(kind, id),
          history: kind === 'attendance-occurrences' ? this.api.corrections(offering.id) : of([]),
        }));
        if (sequence !== this.closureLoad) return;
        if (data.id !== id || !Number.isSafeInteger(data.version) || data.version < 1 ||
            (kind === 'grades' ? !isGrade(data) : !isAttendance(data)) ||
            !this.canCorrectInOffering(data, offering))
          throw new Error('O registro exige uma nova seleção.');
        const latest = history.filter(event => event.targetKind === 'attendance' && event.targetId === id).at(-1);
        this.closureTarget.set(isAttendance(data) && latest?.targetKind === 'attendance'
          ? { ...data, present: latest.after } : data);
      }
      this.closure.set({ ...intent, offering });
      if (this.routineOffering()?.id === offering.id) this.routineOffering.set(offering);
      if (confirmation) {
        this.finishClosureRead(confirmation);
        return;
      }
      if (!preserveDraft) {
        const target = intent.kind === 'correction' ? this.closureTarget() ?? undefined : undefined;
        this.closureForm.reset(correctionBaseline(target));
        this.closureDraft.captureBaseline(this.closeFields());
      }
      this.closureState.set('ready');
      if (preserveDraft) this.closureMessage.set('Dados atualizados. Confira as informações antes de confirmar.');
    } catch (error) {
      if (sequence !== this.closureLoad) return;
      if (readingOffering && [401, 403, 404].includes(this.status(error))) {
        this.rejectRoutineScope(this.lessonFilter.value);
        return;
      }
      if (this.rejectClosureAuthority(error)) return;
      if (confirmation) {
        this.closureState.set('unknown');
        this.closureMessage.set(confirmation.message + ' A atualização dos dados vigentes segue pendente.');
      } else {
        this.closureState.set('conflict');
        this.closureMessage.set(this.errorText(error));
      }
    }
  }

  private rejectClosureAuthority(error: unknown, receipt = false) {
    if (!(receipt ? [401, 403] : [401, 403, 404]).includes(this.status(error))) return false;
    const offeringId = this.closure()?.offering.id;
    const target = this.closureTarget();
    this.resetClosure();
    if (target && isGrade(target)) this.grades.update((rows) => rows.filter(({ id }) => id !== target.id));
    if (target && isAttendance(target)) this.occurrences.update((rows) => rows.filter(({ id }) => id !== target.id));
    if (offeringId && this.routineOffering()?.id === offeringId) this.clearRoutineScope();
    this.closureNotice.set('A ação não está autorizada no contexto atual.');
    return true;
  }

  async submitClosure() {
    const intent = this.closure();
    if (!this.manager() || !intent || !this.closureOpen() || this.closureState() !== 'ready') return;
    const { id, version, state } = intent.offering;
    if (intent.kind === 'pending' && state === 'open' && this.closureSummary()?.canClose) {
      await this.writeClosure(this.api.closeOffering(id, version), value =>
        isOffering(value) && value.id === id && value.state === 'concluded' &&
        value.version === version + 1 && isAcademicTimestamp(value.closedAt));
      return;
    }
    if (state !== 'concluded' || (intent.kind !== 'correction' && intent.kind !== 'reversal')) return;
    const target = this.closureTarget();
    if (!target || !this.canCorrectInOffering(target, intent.offering)) return;
    const changes = this.closeFields();
    const previous = isGrade(target) ? target.exactScore ?? String(target.score) : target.present;
    const sameValue = (left: string | boolean, right: string | boolean) =>
      typeof left === 'string' && typeof right === 'string'
        ? compareAcademicDecimals(left, right) === 0
        : left === right;
    const matches = (expected: string | boolean): ClosureCommand['matches'] => (value, resourceIds) =>
      isConcludedCorrection(value) && value.offeringId === id && value.targetId === target.id &&
      value.targetKind === (isGrade(target) ? 'grade' : 'attendance') &&
      value.previousVersion === target.version && value.reason === changes.reason &&
      value.reversesId === (intent.kind === 'reversal' ? intent.event.id : undefined) &&
      sameValue(value.before, previous) && sameValue(value.after, expected) &&
      (sameValue(value.before, value.after) || value.newVersion === target.version + 1) &&
      (!resourceIds || resourceIds.includes(value.id));
    if (intent.kind === 'correction') {
      const evaluation = isGrade(target) ? this.evaluation(target.evaluationId) : undefined;
      const body = correctionWrite(this.closureForm, target, evaluation?.exactMaxScore ?? String(evaluation?.maxScore ?? ''));
      if (body) {
        await this.writeClosure(this.api.correctConcluded(id, version, body),
          matches(body.target.kind === 'grade' ? body.target.score : body.target.present));
        return;
      }
    } else if (changes.side && this.closureForm.valid) {
      await this.writeClosure(this.api.reverseConcluded(id, version, {
        historicalCorrectionId: intent.event.id, targetVersion: target.version,
        reason: changes.reason, valueSide: changes.side,
      }), matches(intent.event[changes.side]));
      return;
    }
    this.closureForm.markAllAsTouched();
    this.closureMessage.set('Informe um valor válido e um motivo para confirmar.');
  }

  private async writeClosure<T>(prepared: PreparedAcademicWrite<T>, matches: ClosureCommand['matches']) {
    const pending: ClosureCommand = {
      command: prepared.command,
      operationId: prepared.operationId,
      matches,
      submitted: this.closeFields(),
      editVersion: this.closureEditVersion,
    };
    const scope = this.closure()?.offering;
    this.closureCommand.set(pending);
    this.closureState.set('saving');
    this.closureMessage.set('Enviando…');
    try {
      const response = await this.request(prepared.response);
      if (this.closureCommand() !== pending) return;
      const version = response.body?.meta?.version;
      const etag = response.headers.get('ETag');
      const expectedStatus = this.closure()?.kind === 'pending' ? 200 : 201;
      if (response.status !== expectedStatus || !scope || !matches(response.body?.data) || version !== scope.version + 1 ||
          (etag !== null && etag !== '"' + version + '"')) throw new Error('Operação sem confirmação válida.');
      this.confirmClosure(pending, 'Operação confirmada.', response.body?.data);
    } catch (error) {
      if (this.closureCommand() !== pending || this.rejectClosureAuthority(error)) return;
      const status = this.status(error);
      if (!status || status >= 500 || (status >= 200 && status < 300) ||
          (error instanceof ApiError && error.envelope.body.code === 'OPERATION_PENDING')) {
        this.closureState.set('unknown');
        this.closureMessage.set('Resultado desconhecido. Consulte o recibo do pedido original.');
        return;
      }
      this.closureCommand.set(null);
      this.closureState.set(status === 409 || (status === 422 && this.closure()?.kind === 'pending') ? 'conflict' : 'ready');
      this.closureMessage.set(this.errorText(error));
    }
  }

  async recoverClosure() {
    const intent = this.closure();
    if (!intent) return;
    const pending = this.closureCommand();
    const confirmation = this.confirmedClosure();
    if (confirmation && this.closureState() === 'unknown') {
      await this.loadClosure(intent, true, confirmation);
      return;
    }
    if (this.closureState() === 'conflict') {
      await this.loadClosure(intent, true);
      return;
    }
    if (!pending || this.closureState() !== 'unknown') return;
    this.closureState.set('loading');
    try {
      const receipt = await this.request(this.receipts.lookup(pending.command));
      if (this.closureCommand() !== pending) return;
      if (receipt.operationId !== pending.operationId || !receipt.resourceIds.includes(intent.offering.id) ||
          !pending.matches(receipt.result, receipt.resourceIds)) throw new Error('Recibo incompatível com esta operação.');
      this.confirmClosure(pending, 'Operação confirmada pelo recibo.', receipt.result);
    } catch (error) {
      if (this.closureCommand() !== pending || this.rejectClosureAuthority(error, true)) return;
      let unchanged = false;
      if (this.status(error) === 404) {
        try {
          const { data } = await this.request(this.api.offering(intent.offering.id));
          if (this.closureCommand() !== pending) return;
          unchanged = data.id === intent.offering.id && data.version === intent.offering.version;
        } catch (readError) {
          if (this.closureCommand() !== pending || this.rejectClosureAuthority(readError)) return;
        }
      }
      this.closureState.set('unknown');
      this.closureMessage.set(unchanged
        ? 'A versão permanece igual. O recibo ainda não confirmou o pedido original.'
        : 'O recibo ainda não confirmou o pedido.');
    }
  }

  resumeClosure() {
    if ((this.closureCommand() || this.confirmedClosure()) && !this.open()) {
      this.closureOpen.set(true);
    }
  }

  closeClosure() {
    const operation = this.closureCommand() ?? this.confirmedClosure()?.operation;
    if (operation) {
      if (this.closureDraftChanged()) {
        this.closureForm.reset(operation.submitted);
        operation.editVersion = this.closureEditVersion;
      }
      this.closureOpen.set(false);
    } else this.resetClosure();
  }

  private confirmClosure(operation: ClosureCommand, message: string, result: unknown) {
    if (isConcludedCorrection(result)) {
      if (result.targetKind === 'grade') message += ' Nota registrada nessa operação: ' + result.after + '.';
      else message += result.after
        ? ' Marcação registrada nessa operação: Presente.'
        : ' Marcação registrada nessa operação: Ausente.';
    }
    const intent = this.closure();
    this.closureCommand.set(null);
    if (intent?.kind === 'correction' || intent?.kind === 'reversal') {
      const confirmation = { operation, message };
      this.confirmedClosure.set(confirmation);
      this.closureDraft.markBaselinePending();
      void this.loadClosure(intent, true, confirmation);
      return;
    }
    this.finishClosureRead({ operation, message });
  }

  private finishClosureRead(confirmation: ConfirmedClosure) {
    const target = this.closure()?.kind === 'correction' ? this.closureTarget() ?? undefined : undefined;
    const current = correctionBaseline(target);
    const entered = this.closeFields();
    const submitted = confirmation.operation.submitted;
    this.confirmedClosure.set(null);
    if (this.closureOpen()) {
      const draft: CorrectionDraft = {
        score: entered.score === submitted.score ? current.score : entered.score,
        presence: entered.presence === submitted.presence ? current.presence : entered.presence,
        reason: entered.reason === submitted.reason ? current.reason : entered.reason,
        side: entered.side === submitted.side ? current.side : entered.side,
      };
      this.closureForm.reset(draft);
      this.closureDraft.captureBaseline(current);
      this.closureState.set(this.closureDraft.hasChanges(draft) ? 'ready' : 'success');
      this.closureMessage.set(target ? confirmation.message + ' Dados vigentes consultados.' : confirmation.message);
    } else {
      this.resetClosure();
      this.closureNotice.set(confirmation.message);
    }
    void this.refresh();
  }

  private resetClosure() {
    this.closureLoad++;
    this.closure.set(null);
    this.closureOpen.set(false);
    this.closureState.set('ready');
    this.closureCommand.set(null);
    this.closureSummary.set(null);
    this.closureItems.set([]);
    this.closureHistory.set([]);
    this.closureTarget.set(null);
    this.confirmedClosure.set(null);
    this.closureMessage.set('');
    this.closureNotice.set('');
    this.closureForm.reset();
    this.closureDraft.clear();
  }

  async selectHistoricalAttempt(id: string) {
    const version = ++this.historyVersion;
    this.historyChanged.next();
    const attempt = this.endedAttempts().find((row) => row.id === id) ?? null;
    this.historicalAttempt.set(attempt);
    this.requirements.set([]);
    this.historyError.set('');
    this.historyLoading.set(!!attempt);
    if (!attempt) return;
    try {
      const requirements = await this.request(this.api.requirements(attempt.id).pipe(takeUntil(this.historyChanged)));
      if (version === this.historyVersion) this.requirements.set(requirements);
    } catch (error) {
      if (version === this.historyVersion) this.historyError.set(this.errorText(error));
    } finally {
      if (version === this.historyVersion) this.historyLoading.set(false);
    }
  }

  canLaunchHistoricalGrade(evaluationId: string) {
    const attempt = this.historicalAttempt();
    const offering = this.routineOffering();
    return !!attempt && !!offering && offering.id === attempt.offeringId &&
      offering.state === 'open' && this.routineWritable() && this.manager() && !this.pending() && !this.closureCommand() &&
      this.historyRows().some((row) => row.evaluationId === evaluationId &&
        row.status === 'required_pending' && row.evaluation?.state === 'active');
  }

  beginHistoricalGrade(evaluationId: string) {
    const attempt = this.historicalAttempt();
    if (!attempt || !this.canLaunchHistoricalGrade(evaluationId)) return;
    return this.begin('grades', 'create', null, { historicalGrade: { attempt, evaluationId } });
  }

  linkedEvaluation() {
    const record = this.record;
    return !!(record && isEvaluation(record) && record.applicationStatus) ||
      this.linkedLesson(this.draft.lessonId);
  }

  linkedLesson(lessonId: string) {
    return this.academicLessonLinked() === lessonId ||
      (!!this.routineOffering() && lessonId === this.routineLessonId) ||
      this.evaluations().some((evaluation) => evaluation.lessonId === lessonId && !!evaluation.applicationStatus);
  }

  linkedGrade() {
    const record = this.record;
    const evaluation = this.evaluation(this.draft.evaluationId);
    return !!this.historicalGrade || !!(record && isGrade(record) && record.attemptId) ||
      !!evaluation?.applicationStatus;
  }

  gradeAttempts() {
    const evaluation = this.evaluation(this.draft.evaluationId);
    return this.attempts().filter((attempt) => attempt.state === 'active' &&
      attempt.lessonId === evaluation?.lessonId && attempt.localEvaluationIds.includes(evaluation.id) &&
      this.students().includes(attempt.studentId));
  }

  selectGradeEvaluation() {
    this.gradeForm.controls.studentId.reset();
    this.syncGradeScore();
  }

  private syncGradeScore() {
    if (this.linkedGrade()) this.gradeForm.controls.score.disable();
    else this.gradeForm.controls.score.enable();
  }

  displayName(reference: DisplayReference | undefined) {
    return reference?.displayName || 'Nome indisponível';
  }
  studentName(id: string) {
    const current = this.record;
    if (current && !isEvaluation(current) && current.studentId === id)
      return this.displayName(current.student);
    return this.displayName(
      (this.selectedLesson() ?? this.lesson(this.routineLessonId))?.students.find((item) => item.id === id) ??
      this.grades().find((item) => item.studentId === id)?.student,
    );
  }
  list(kind: Kind) {
    return kind === 'evaluations'
      ? this.evaluations()
      : kind === 'grades'
        ? this.grades()
        : this.occurrences();
  }
  visible(kind: Kind) {
    const lessonId = this.lessonFilter.value;
    const scopedToOffering = !!(this.entryOffering() || this.routineOffering());
    const attempts = this.attempts();
    return this.list(kind).filter((record) => {
      const recordLesson = isGrade(record) ? this.evaluation(record.evaluationId)?.lessonId : record.lessonId;
      if (lessonId && recordLesson !== lessonId) return false;
      if (!scopedToOffering) return true;
      if (isGrade(record)) return attempts.some((attempt) => attempt.id === record.attemptId);
      if (isAttendance(record)) {
        return attempts.some((attempt) =>
          attempt.studentId === record.studentId &&
          record.occurredOn >= attempt.participationFrom &&
          (attempt.state !== 'ended' || record.occurredOn <= attempt.endedOn) &&
          (!attempt.participationTo || record.occurredOn <= attempt.participationTo),
        );
      }
      return true;
    });
  }
  title(kind = this.kind) {
    return kind === 'evaluations'
      ? 'avaliação'
      : kind === 'grades'
        ? 'nota'
        : 'ocorrência de presença';
  }
  selectedLesson() {
    return this.lesson(
      this.kind === 'grades'
        ? this.evaluation(this.draft.evaluationId)?.lessonId
        : this.draft.lessonId,
    );
  }
  students() {
    return this.selectedLesson()?.studentIds || [];
  }
  private clearEntry() {
    this.generation++;
    this.loadVersion++;
    this.modalVersion++;
    this.entryOffering.set(null);
    this.routineBusy.set(false);
    this.routineRecordsVersion.set(0);
    this.lessonFilter.reset();
    this.open.set(false);
    this.modalLoading.set(false);
    this.localDraft.clear();
    this.resetClosure();
    this.record = null;
    this.historicalGrade = undefined;
    this.confirmingApplication.set(false);
    this.pending.set(null);
    this.detachedEdit.set(null);
    this.detachedNotice.set('');
    this.canStopTracking.set(false);
    this.state.set('ready');
    this.resetForms();
    this.lessons.set([]);
    this.evaluations.set([]);
    this.grades.set([]);
    this.occurrences.set([]);
    this.loading.set(false);
    this.error.set('');
    this.message.set('');
  }

  markEntryUnavailable() {
    this.clearEntry();
    this.entryState.set('unavailable');
  }

  rejectRoutineScope(lessonId: string) {
    if (lessonId !== this.lessonFilter.value) return;
    if (this.routeEntry().kind === 'lesson') {
      this.markEntryUnavailable();
      return;
    }
    this.clearEntry();
    this.error.set('O acesso à aula não está disponível no contexto atual.');
  }

  async openEntry(entry: RoutineEntry) {
    this.clearEntry();
    this.routeEntry.set(entry);
    this.entryState.set(
      entry.kind === 'menu' ? 'menu' : entry.kind === 'invalid' ? 'unavailable' : 'loading',
    );
    if (!this.allowed() || entry.kind === 'invalid') return;
    if (entry.kind === 'menu') {
      await this.load();
      return;
    }
    const generation = this.generation;
    try {
      const lesson = (await this.request(this.lessonApi.get(entry.lessonId))).data;
      if (generation !== this.generation) return;
      if (lesson.id !== entry.lessonId) {
        this.entryState.set('unavailable');
        return;
      }
      if (entry.offeringId) {
        const { offering, lessons } = await this.request(forkJoin({
          offering: this.api.offering(entry.offeringId),
          lessons: this.structure.offeringLessons(entry.offeringId),
        }));
        if (generation !== this.generation) return;
        if (
          !isOffering(offering.data) ||
          offering.data.id !== entry.offeringId ||
          !lessons.some((item) => item.lessonId === lesson.id)
        ) {
          this.entryState.set('unavailable');
          return;
        }
        this.entryOffering.set(offering.data);
      } else if (!(await this.isLegacyEntry(lesson.id))) {
        if (generation === this.generation) this.entryState.set('unavailable');
        return;
      }
      if (generation !== this.generation) return;
      this.lessonFilter.setValue(lesson.id);
      await this.load(lesson);
      if (generation !== this.generation) return;
      if (this.error()) this.markEntryUnavailable();
      else this.entryState.set('ready');
    } catch {
      if (generation === this.generation) this.markEntryUnavailable();
    }
  }

  private async isLegacyEntry(lessonId: string): Promise<boolean> {
    const generation = this.generation;
    try {
      const { data } = await this.request(this.api.distribution(lessonId));
      return data.lessonId === lessonId && Array.isArray(data.offerings) && !data.offerings.length;
    } catch (error) {
      if (generation !== this.generation) return false;
      if (!(error instanceof ApiError) || error.envelope.body.code !== 'ACADEMIC_SCALE_MAPPING_REQUIRED') {
        throw error;
      }
      const offerings = await this.request(this.structure.offerings());
      if (generation !== this.generation) return false;
      if (!offerings.length) return true;
      const memberships = await this.request(
        forkJoin(offerings.map((offering) => this.structure.offeringLessons(offering.id))),
      );
      return !memberships.some((lessons) => lessons.some((item) => item.lessonId === lessonId));
    }
  }

  async refreshEntry() {
    const entry = this.routeEntry();
    if (this.pending() || this.detachedEdit() || this.closurePending() || this.routineBusy()) return;
    if (entry.kind === 'menu') await this.refresh();
    else {
      await this.openEntry(entry);
    }
  }

  async refresh() {
    const generation = this.generation;
    this.routineRecordsVersion.update((version) => version + 1);
    await this.load();
    if (generation !== this.generation) return;
    const attempt = this.historicalAttempt();
    if (attempt) await this.selectHistoricalAttempt(attempt.id);
  }

  async load(entryLesson?: Lesson) {
    if (!this.allowed()) return;
    const generation = this.generation,
      version = ++this.loadVersion;
    this.loading.set(true);
    this.error.set('');
    const entry = this.routeEntry();
    const lessonRead = entryLesson
      ? of([entryLesson])
      : entry.kind === 'lesson'
        ? this.lessonApi.get(entry.lessonId).pipe(map(({ data }) => data.id === entry.lessonId ? [data] : []))
        : this.lessonApi.all();
    try {
      const result = await this.request(
        forkJoin({
          lessons: lessonRead,
          evaluations: this.api.all('evaluations'),
          grades: this.api.all('grades'),
          occurrences: this.api.all('attendance-occurrences'),
        }),
      );
      if (generation !== this.generation || version !== this.loadVersion) return;
      if (entry.kind === 'lesson' && !result.lessons.some(({ id }) => id === entry.lessonId)) {
        this.markEntryUnavailable();
        return;
      }
      this.lessons.set(result.lessons);
      this.evaluations.set(result.evaluations);
      this.grades.set(result.grades);
      this.occurrences.set(result.occurrences);
    } catch (e) {
      if (generation === this.generation && version === this.loadVersion) {
        this.lessons.set([]);
        this.evaluations.set([]);
        this.grades.set([]);
        this.occurrences.set([]);
        this.error.set(this.errorText(e));
      }
    } finally {
      if (generation === this.generation && version === this.loadVersion) this.loading.set(false);
    }
  }
  async begin(
    kind: Kind,
    mode: Mode,
    record: AcademicRecord | null = null,
    options: { confirmingApplication?: boolean; historicalGrade?: HistoricalGradeIntent } = {},
  ) {
    if (!this.writer() || this.pending() || this.loading() || (record && record.state !== 'active') ||
        (this.detachedEdit() && (!record ||
          (this.detachedEdit()?.pending.kind === kind && this.detachedEdit()?.pending.record?.id === record.id)))) return;
    const generation = this.generation,
      version = ++this.modalVersion;
    this.kind = kind;
    this.mode = mode;
    this.record = null;
    this.historicalGrade = options.historicalGrade;
    this.confirmingApplication.set(!!options.confirmingApplication);
    this.resetForms();
    if (!record && kind === 'evaluations' && this.routineOffering()) {
      this.evaluationForm.patchValue({ lessonId: this.routineLessonId, applicationStatus: 'planned' });
    }
    if (this.historicalGrade) {
      const { attempt, evaluationId } = this.historicalGrade;
      this.gradeForm.patchValue({ evaluationId, studentId: attempt.studentId, attemptId: attempt.id });
      this.gradeForm.controls.evaluationId.disable();
      this.gradeForm.controls.studentId.disable();
      this.syncGradeScore();
    }
    this.message.set('');
    this.state.set('ready');
    this.localDraft.captureBaseline(this.draftValue());
    this.open.set(true);
    this.modalLoading.set(true);
    let readingRecord = false;
    try {
      const lessons = await this.request(this.lessonApi.all());
      if (generation !== this.generation || version !== this.modalVersion) return;
      this.lessons.set(lessons);
      if (record) {
        readingRecord = true;
        const current = await this.request(this.api.get(kind, record.id));
        if (generation !== this.generation || version !== this.modalVersion) return;
        if (!this.valid(current?.data, kind, record.id))
          throw new Error('Consulta sem registro válido.');
        this.record = current.data;
        this.fill(current.data);
        if (this.confirmingApplication() && isEvaluation(current.data)) {
          if (current.data.applicationStatus !== 'planned') {
            this.confirmingApplication.set(false);
            this.say('A avaliação deixou de estar planejada. Confira os dados vigentes.');
          } else {
            this.evaluationForm.patchValue({ applicationStatus: 'applied', assessedOn: '', appliedAt: '' });
          }
        }
        this.localDraft.captureBaseline(this.draftValue());
      }
    } catch (e) {
      if (generation === this.generation && version === this.modalVersion) {
        if (this.rejectAuthority(e, readingRecord)) return;
        this.state.set('conflict');
        this.say(this.errorText(e));
      }
    } finally {
      if (generation === this.generation && version === this.modalVersion)
        this.modalLoading.set(false);
    }
  }
  hasDraftChanges(): boolean {
    return this.localDraft.hasChanges(this.draftValue());
  }

  private draftValue(): DraftValue {
    if (this.mode !== 'create' && this.mode !== 'edit') return undefined;
    if (this.kind === 'evaluations') {
      const value = this.evaluationForm.getRawValue();
      return { ...value, type: value.type.trim(), appliedAt: value.appliedAt.trim() };
    }
    if (this.kind === 'grades') {
      const value = this.gradeForm.getRawValue();
      return {
        ...value, reason: value.reason.trim(),
        linkedScore: academicDecimal(value.linkedScore)?.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '') ??
          value.linkedScore.trim(),
      };
    }
    return this.attendanceForm.getRawValue();
  }

  private fill(x: AcademicRecord) {
    this.resetForms();
    if (isEvaluation(x)) {
      this.evaluationForm.patchValue(x);
      if (x.applicationStatus) this.evaluationForm.controls.lessonId.disable();
    } else if (isGrade(x)) {
      this.gradeForm.patchValue({ ...x, linkedScore: x.exactScore ?? '' });
      this.syncGradeScore();
      this.gradeForm.controls.evaluationId.disable();
      this.gradeForm.controls.studentId.disable();
    } else {
      this.attendanceForm.patchValue({ ...x, meeting: x.weekday + '|' + x.startTime });
      this.attendanceForm.controls.lessonId.disable();
      this.attendanceForm.controls.studentId.disable();
    }
  }
  async selectLesson() {
    if (this.kind === 'attendance-occurrences')
      this.attendanceForm.patchValue({ meeting: '', studentId: '' });
    const id = this.draft.lessonId;
    if (!id || this.locked()) return;
    this.academicLessonLinked.set(null);
    const generation = this.generation,
      version = ++this.modalVersion;
    this.modalLoading.set(true);
    try {
      const current = await this.request(this.lessonApi.get(id));
      if (generation !== this.generation || version !== this.modalVersion) return;
      if (!current.data || current.data.id !== id || !current.data.teacherId)
        throw new Error('Relação aula/professor inválida.');
      this.lessons.update((items) => items.map((x) => (x.id === id ? current.data : x)));
      if (this.kind !== 'grades' && this.mode === 'create' && !this.linkedLesson(id)) {
        try {
          const { data } = await this.request(this.api.distribution(id));
          if (generation !== this.generation || version !== this.modalVersion) return;
          if (data.lessonId === id && data.offerings?.length) {
            this.academicLessonLinked.set(id);
          }
        } catch (error) {
          if (generation !== this.generation || version !== this.modalVersion) return;
          // A lesson retained from R1 can have no applicable academic scale.
          if (!(error instanceof ApiError && error.envelope.body.code === 'ACADEMIC_SCALE_MAPPING_REQUIRED'))
            throw error;
        }
      }
      if (this.kind === 'evaluations' && this.mode === 'create' &&
        this.linkedLesson(id) && !this.evaluationForm.controls.applicationStatus.value) {
        this.evaluationForm.controls.applicationStatus.setValue('planned');
      }
    } catch (e) {
      if (generation === this.generation && version === this.modalVersion) {
        if (this.rejectAuthority(e, true)) return;
        this.say(this.errorText(e));
      }
    } finally {
      if (generation === this.generation && version === this.modalVersion)
        this.modalLoading.set(false);
    }
  }
  async submit(form: HTMLFormElement) {
    if (!this.writer() || this.locked() || !form.reportValidity()) return;
    if (this.kind === 'grades') this.syncGradeScore();
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.say('Preencha os campos obrigatórios com valores válidos.');
      return;
    }
    let body: Writes[Kind] | Patches[Kind];
    let scoreLexeme: string | undefined;
    if (this.kind === 'evaluations') {
      const lesson = this.selectedLesson(),
        max = this.draft.maxScore;
      if (
        !lesson ||
        !this.draft.type.trim() ||
        typeof max !== 'number' ||
        !Number.isFinite(max) ||
        max <= 0
      ) {
        this.say('Informe aula, tipo e valor máximo positivo.');
        return;
      }
      const linked = this.linkedEvaluation();
      const current = this.record && isEvaluation(this.record) ? this.record : null;
      let application: EvaluationApplication = {};
      if (linked) {
        if (this.draft.lessonId === this.routineLessonId &&
          this.routineOffering() && !this.routineWritable()) {
          this.say('A edição exige que as realizações vinculadas estejam abertas.');
          return;
        }
        if (!academicScaleMaximum(String(max))) {
          this.say('Informe um máximo positivo com até duas casas decimais.');
          return;
        }
        const status = this.confirmingApplication() ? 'applied' : this.draft.applicationStatus || 'planned';
        const assessedOn = this.draft.assessedOn;
        const appliedAt = this.draft.appliedAt.trim();
        if (current?.applicationStatus !== 'applied') {
          if (!validCivilDate(assessedOn)) {
            this.applicationError.set('Informe uma data civil válida para a avaliação.');
            return;
          }
          if (status === 'applied' && !validApplicationInstant(appliedAt, assessedOn)) {
            this.applicationError.set('Informe um instante com deslocamento UTC cuja data coincida com a data da aplicação.');
            return;
          }
          application = { assessedOn, applicationStatus: status, ...(status === 'applied' ? { appliedAt } : {}) };
        }
      }
      body = this.confirmingApplication()
        ? application
        : {
            lessonId: lesson.id,
            teacherId: lesson.teacherId,
            type: this.draft.type.trim(),
            maxScore: current && linked ? current.maxScore : max,
            ...application,
          };
    } else if (this.kind === 'grades') {
      const evaluation = this.evaluation(this.draft.evaluationId);
      const linked = this.linkedGrade();
      const historical = this.historicalGrade;
      const attemptId = historical?.attempt.id ||
        (this.record && isGrade(this.record) ? this.record.attemptId : undefined) ||
        (linked ? this.gradeAttempts().find((row) => row.studentId === this.draft.studentId)?.id : undefined);
      const exact = linked ? academicDecimal(this.draft.linkedScore) : null;
      const score = linked && exact !== null ? Number(exact) : this.draft.score;
      const comparison = exact !== null && evaluation
        ? compareAcademicDecimals(exact, evaluation.exactMaxScore ?? String(evaluation.maxScore))
        : null;
      if (
        !evaluation ||
        typeof score !== 'number' ||
        !Number.isFinite(score) ||
        score < 0 ||
        (linked ? !attemptId || comparison === null || comparison > 0 : score > evaluation.maxScore) ||
        (linked && evaluation.lessonId === this.routineLessonId && !this.routineWritable()) ||
        (historical && !this.canLaunchHistoricalGrade(historical.evaluationId)) ||
        (this.mode === 'create' && !historical && !this.students().includes(this.draft.studentId))
      ) {
        this.say(
          'Selecione avaliação, aluno e participação correspondentes. A nota deve estar entre zero e o máximo.',
        );
        return;
      }
      scoreLexeme = exact ?? undefined;
      body = this.mode === 'create'
        ? { evaluationId: evaluation.id, studentId: this.draft.studentId, score, ...(attemptId ? { attemptId } : {}) }
        : { score, ...(attemptId ? { attemptId } : {}), ...(this.draft.reason.trim() ? { reason: this.draft.reason.trim() } : {}) };
    } else {
      const lesson = this.selectedLesson();
      if (this.mode === 'create' && lesson && this.linkedLesson(lesson.id)) {
        this.say('Escolha a ocorrência realizada e registre a presença na lista da Rotina.');
        return;
      }
      const [weekday, startTime] = this.draft.meeting.split('|'),
        date = new Date(this.draft.occurredOn + 'T00:00:00Z');
      if (
        (this.mode === 'create' && (!lesson || !this.students().includes(this.draft.studentId))) ||
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== this.draft.occurredOn ||
        this.days[date.getUTCDay()] !== weekday ||
        (this.temporalChange() &&
          !lesson?.meetings.some((x) => x.weekday === weekday && x.startTime === startTime))
      ) {
        this.say('Informe uma data civil válida e um encontro cadastrado coerente com o dia.');
        return;
      }
      body = {
        occurredOn: this.draft.occurredOn,
        weekday,
        startTime,
        present: this.draft.present,
        ...(this.mode === 'create'
          ? { lessonId: lesson!.id, studentId: this.draft.studentId }
          : {}),
      };
    }
    if (this.mode === 'edit' && this.kind !== 'grades' && this.record && !this.confirmingApplication()) {
      body = Object.fromEntries(
        Object.entries(body).filter(([key, value]) => this.field(this.record!, key) !== value),
      );
      if (!Object.keys(body).length) {
        this.say('Nenhuma alteração. Nenhum pedido enviado.');
        return;
      }
    }
    await this.write({
      kind: this.kind,
      mode: this.mode,
      record: this.record,
      body,
      key: crypto.randomUUID(),
      scoreLexeme,
      confirmingApplication: this.confirmingApplication(),
      historicalGrade: this.historicalGrade,
    });
  }
  async deactivate() {
    if (!this.writer() || this.locked() || !this.record || this.kind === 'attendance-occurrences')
      return;
    await this.write({
      kind: this.kind,
      mode: 'deactivate',
      record: this.record,
      body: {},
      key: crypto.randomUUID(),
    });
  }
  async entry(id: string, add: boolean) {
    if (
      !this.writer() ||
      this.locked() ||
      !this.record ||
      !isAttendance(this.record) ||
      this.record.studentId !== id
    )
      return;
    await this.write({
      kind: 'attendance-occurrences',
      mode: 'entries',
      record: this.record,
      body: {},
      target: id,
      add,
      key: crypto.randomUUID(),
    });
  }
  hasCurrentMeeting() {
    return !!this.selectedLesson()?.meetings.some(
      (x) => x.weekday + '|' + x.startTime === this.draft.meeting,
    );
  }
  private temporalChange() {
    const x = this.record;
    return (
      this.mode === 'create' ||
      !x ||
      !isAttendance(x) ||
      x.occurredOn !== this.draft.occurredOn ||
      x.weekday + '|' + x.startTime !== this.draft.meeting
    );
  }
  private field(x: AcademicRecord | Writes[Kind] | Patches[Kind], key: string): unknown {
    return Object.entries(x).find(([name]) => name === key)?.[1];
  }
  private valid(x: AcademicRecord | undefined, kind: Kind, id?: string): x is AcademicRecord {
    return (
      !!x &&
      !!x.id &&
      (!id || x.id === id) &&
      Number.isInteger(x.version) &&
      x.version > 0 &&
      (kind === 'evaluations'
        ? isEvaluation(x) &&
          !!x.lessonId &&
          !!x.teacherId &&
          Number.isFinite(x.maxScore) &&
          x.maxScore > 0
        : kind === 'grades'
          ? isGrade(x) &&
            !!x.evaluationId &&
            !!x.studentId &&
            Number.isFinite(x.score) &&
            x.score >= 0
          : isAttendance(x) &&
            !!x.lessonId &&
            !!x.studentId &&
            !!x.occurredOn &&
            !!x.weekday &&
            !!x.startTime &&
            typeof x.present === 'boolean')
    );
  }
  private satisfied(p: Pending, x: AcademicRecord) {
    if (p.mode === 'deactivate') return x.state === 'inactive';
    if (p.mode === 'entries')
      return isAttendance(x) && x.studentId === p.target && x.present === p.add;
    if (
      p.kind === 'attendance-occurrences' &&
      p.record &&
      (!isAttendance(x) ||
        !isAttendance(p.record) ||
        x.studentId !== p.record.studentId ||
        x.lessonId !== p.record.lessonId)
    )
      return false;
    return Object.entries(p.body).every(
      ([key, value]) => key === 'reason' || (key === 'score' && !!p.scoreLexeme) ||
        this.field(x, key) === value,
    );
  }
  private prepareProtected(p: Pending): PreparedAcademicWrite<AcademicRecord> | null {
    const record = p.record;
    const linked =
      (p.kind === 'evaluations' && this.linkedEvaluation()) ||
      (p.kind === 'grades' && (!!p.scoreLexeme || !!(record && isGrade(record) && record.attemptId))) ||
      (p.kind === 'attendance-occurrences' && !!(record && isAttendance(record) && record.realizedOccurrenceId));
    if (!linked) return null;
    if (p.mode === 'create') return this.api.prepareCreate(p.kind, p.body as Writes[Kind], p.scoreLexeme);
    if (p.mode === 'edit' && record)
      return this.api.preparePatch(p.kind, record.id, p.body as Patches[Kind], record.version, p.scoreLexeme);
    if (p.mode === 'deactivate' && record && p.kind !== 'attendance-occurrences')
      return this.api.prepareDeactivate(p.kind, record.id, record.version);
    return null;
  }

  private detachedFor(operation: Pending): DetachedAcademicEdit | null {
    const detached = this.detachedEdit();
    return detached?.pending.key === operation.key ? detached : null;
  }

  private updateProtected(operation: Pending, state: State, message: string) {
    const detached = this.detachedFor(operation);
    if (detached) {
      this.detachedEdit.set({ ...detached, pending: operation, state, message });
      return;
    }
    this.pending.set(operation);
    this.state.set(state);
    this.say(message);
  }

  private finishDetached(operation: Pending, message: string, record?: AcademicRecord, denied = false) {
    const detached = this.detachedFor(operation);
    if (!detached) return false;
    if (record) this.projectProtectedRecord(operation, record);
    if (denied) this.projectProtectedRecord(operation);
    this.detachedEdit.set(null);
    this.detachedNotice.set(message);
    if (record) {
      this.routineRecordsVersion.update((revision) => revision + 1);
      const attempt = this.historicalAttempt();
      if (attempt) void this.selectHistoricalAttempt(attempt.id);
    }
    return true;
  }

  private projectProtectedRecord(operation: Pending, record?: AcademicRecord) {
    const id = operation.record?.id;
    if (!id) return;
    const replace = <T extends AcademicRecord>(rows: T[], current?: T): T[] => {
      if (!current) return rows.filter(row => row.id !== id);
      return rows.some(row => row.id === id)
        ? rows.map(row => row.id === id ? current : row)
        : [...rows, current];
    };
    if (operation.kind === 'evaluations') {
      this.evaluations.update(rows => replace(rows, record && isEvaluation(record) ? record : undefined));
      if (!record) this.grades.update(rows => rows.filter(row => row.evaluationId !== id));
    } else if (operation.kind === 'grades') {
      this.grades.update(rows => replace(rows, record && isGrade(record) ? record : undefined));
    } else {
      this.occurrences.update(rows => replace(rows, record && isAttendance(record) ? record : undefined));
    }
  }

  private async protectedLessonAccess(lessonId: string): Promise<'allowed' | 'denied' | 'unknown'> {
    try {
      const { data } = await this.request(this.lessonApi.get(lessonId));
      return data?.id === lessonId ? 'allowed' : 'unknown';
    } catch (error) {
      return [401, 403, 404].includes(this.status(error)) ? 'denied' : 'unknown';
    }
  }

  private async withholdUnavailableReceiptTarget(p: Pending, generation: number): Promise<boolean> {
    const record = p.record;
    if (!record) return false;
    const lessonId = this.academicRecordLesson(record);
    try {
      await this.request(this.api.get(p.kind, record.id));
      return generation !== this.generation;
    } catch (error) {
      if (generation !== this.generation) return true;
      if (![401, 403, 404].includes(this.status(error))) return false;
    }
    if (lessonId && lessonId === this.lessonFilter.value) {
      const access = await this.protectedLessonAccess(lessonId);
      if (generation !== this.generation) return true;
      if (access === 'denied') {
        this.rejectRoutineScope(lessonId);
        return true;
      }
    }
    this.projectProtectedRecord(p);
    if (!this.detachedFor(p)) {
      this.pending.set(null);
      this.close();
    }
    this.detachedEdit.set({
      pending: p,
      state: 'unknown',
      message: 'O acesso ao alvo não está disponível. O resultado da operação segue inconclusivo.',
      targetUnavailable: true,
    });
    return true;
  }

  private async writeProtected(p: Pending, prepared: PreparedAcademicWrite<AcademicRecord>) {
    const generation = this.generation;
    const modal = this.modalVersion;
    p = {
      ...p,
      key: prepared.command.key,
      academic: { command: prepared.command, operationId: prepared.operationId },
    };
    this.detachedNotice.set('');
    this.updateProtected(p, 'saving', 'Salvando…');
    try {
      const response = await this.request(prepared.response);
      if (generation !== this.generation) return;
      const data = response.body?.data;
      if (p.mode === 'deactivate' && response.status === 204) {
        await this.confirmProtected(p, null, modal);
        return;
      }
      if (!data || response.body?.meta.version !== data.version)
        throw new Error('Resposta sem confirmação válida.');
      await this.confirmProtected(p, data, modal);
    } catch (error) {
      if (generation !== this.generation) return;
      const status = this.status(error);
      if ((status === 401 || status === 403) &&
          this.finishDetached(p, 'A operação anterior não está autorizada no contexto atual.')) return;
      if (this.rejectAuthority(error)) return;
      if ((status === 409 || status === 404 || status === 412) &&
          !(error instanceof ApiError && error.envelope.body.code === 'OPERATION_PENDING')) {
        this.updateProtected({ ...p, refused: true }, 'conflict',
          error instanceof ApiError && error.envelope.body.code === 'OFFERING_CONCLUDED'
            ? 'Uma realização vinculada já foi concluída. Os registros permanecem preservados.'
            : 'A alteração não foi aplicada. Consulte os dados vigentes para revisar o rascunho.');
      } else if (!status || status >= 500 || (status >= 200 && status < 300) ||
          (error instanceof ApiError && error.envelope.body.code === 'OPERATION_PENDING')) {
        this.updateProtected(p, 'unknown', 'Resultado desconhecido. Consulte o recibo antes de enviar novamente.');
      } else {
        if (this.finishDetached(p, 'O envio anterior foi recusado. ' + this.errorText(error))) return;
        this.pending.set(null);
        this.state.set('ready');
        if (p.confirmingApplication && this.open() && modal === this.modalVersion) {
          const sameDraft = this.draft.assessedOn === this.field(p.body, 'assessedOn') &&
            this.draft.appliedAt.trim() === this.field(p.body, 'appliedAt');
          if (sameDraft) this.applicationError.set(this.errorText(error));
          else {
            this.applicationError.set('');
            this.say('O envio anterior foi recusado. Confira os novos dados e confirme a aplicação novamente.');
          }
        } else this.say(this.errorText(error));
      }
    }
  }

  private async confirmProtected(p: Pending, record: AcademicRecord | null, modal: number, recovered = false) {
    if (p.mode !== 'deactivate') {
      if (!record || !this.valid(record, p.kind, p.record?.id) || !this.satisfied(p, record))
        throw new Error('A confirmação não corresponde ao comando enviado.');
      if (p.scoreLexeme && (!isGrade(record) || record.exactScore === undefined ||
        compareAcademicDecimals(p.scoreLexeme, record.exactScore) !== 0))
        throw new Error('A nota exata não foi confirmada.');
    }
    const generation = this.generation;
    if ((recovered || p.confirmingApplication || this.detachedFor(p)) && record) {
      const confirmed = { ...p, resultId: record.id, acknowledged: true };
      this.updateProtected(confirmed, 'checking', 'Operação confirmada. Consultando os dados vigentes…');
      await this.readConfirmedWrite(confirmed, record.id, generation, modal);
      return;
    }
    this.success(record, modal);
    this.applicationError.set('');
    if (generation === this.generation) await this.refresh();
  }

  private academicRecordLesson(record: AcademicRecord | null) {
    if (!record) return undefined;
    return isGrade(record) ? this.evaluation(record.evaluationId)?.lessonId : record.lessonId;
  }

  private async readConfirmedWrite(p: Pending, id: string, generation: number, modal: number) {
    const lessonId = this.academicRecordLesson(p.record);
    try {
      const { data } = await this.request(this.api.get(p.kind, id));
      if (generation !== this.generation) return;
      if (!this.valid(data, p.kind, id) ||
          (lessonId && this.academicRecordLesson(data) !== lessonId)) {
        throw new Error('Consulta sem confirmação válida.');
      }

      if (this.finishDetached(p, 'Operação anterior confirmada. Dados vigentes consultados.', data)) return;
      this.applicationError.set('');
      const remainsOpen = this.open() && modal === this.modalVersion;
      const { assessedOn, appliedAt } = this.evaluationForm.getRawValue();
      const changedDate = assessedOn !== this.field(p.body, 'assessedOn');
      const changedInstant = appliedAt.trim() !== this.field(p.body, 'appliedAt');
      this.success(data, modal);
      if (p.confirmingApplication && remainsOpen && (changedDate || changedInstant)) {
        this.evaluationForm.patchValue({
          ...(changedDate ? { assessedOn } : {}),
          ...(changedInstant ? { appliedAt } : {}),
        });
      }
      await this.refresh();
    } catch (error) {
      if (generation !== this.generation) return;
      if ([401, 403, 404].includes(this.status(error))) {
        if (this.detachedFor(p)) {
          if (lessonId && lessonId === this.lessonFilter.value) {
            const access = await this.protectedLessonAccess(lessonId);
            if (generation !== this.generation) return;
            if (access === 'denied') {
              this.rejectRoutineScope(lessonId);
              return;
            }
            if (access === 'unknown') {
              this.projectProtectedRecord(p);
              this.detachedEdit.set({
                pending: p,
                state: 'unknown',
                message: 'Operação confirmada. A atualização dos dados vigentes segue pendente.',
                targetUnavailable: true,
              });
              return;
            }
          }
          this.finishDetached(p, 'O acesso ao alvo da operação anterior não está disponível.', undefined, true);
          return;
        }
        if (lessonId && lessonId === this.lessonFilter.value) this.rejectRoutineScope(lessonId);
        else {
          this.pending.set(null);
          this.close();
          this.error.set('A edição não está autorizada no contexto atual.');
        }
        return;
      }
      this.updateProtected(p, 'unknown', 'Operação confirmada. A atualização dos dados vigentes segue pendente.');
    }
  }

  private async checkProtected(p: Pending, academic: NonNullable<Pending['academic']>, generation: number, modal: number) {
    try {
      if (p.acknowledged && p.resultId) {
        await this.readConfirmedWrite(p, p.resultId, generation, modal);
        return;
      }
      if (p.refused) {
        const current = p.record && (await this.request(this.api.get(p.kind, p.record.id))).data;
        if (generation !== this.generation) return;
        if (current && !this.valid(current, p.kind, p.record?.id))
          throw new Error('Consulta sem registro válido.');
        if (!this.detachedFor(p)) {
          await this.load();
          if (generation !== this.generation) return;
          const attempt = this.historicalAttempt();
          if (attempt) await this.selectHistoricalAttempt(attempt.id);
          if (generation !== this.generation) return;
        }
        this.updateProtected({ ...p, record: current }, 'verified', 'Consulta concluída. Revise o rascunho sobre os dados atuais.');
        return;
      }

      const receipt = await this.request(this.receipts.lookup<AcademicRecord>(academic.command));
      if (generation !== this.generation) return;
      if (receipt.operationId !== academic.operationId ||
        (p.record && !receipt.resourceIds.includes(p.record.id)))
        throw new Error('Recibo incompatível com o comando enviado.');
      await this.confirmProtected(p, p.mode === 'deactivate' ? null : receipt.result, modal, true);
    } catch (error) {
      if (generation !== this.generation) return;
      const status = this.status(error);
      if (p.refused && [401, 403, 404].includes(status)) {
        if (this.finishDetached(p, 'O acesso à operação anterior não está disponível.', undefined, true)) return;
        this.pending.set(null);
        this.close();
        this.error.set('A edição não está autorizada no contexto atual.');
        return;
      }
      if (!p.refused && [401, 403, 404].includes(status) &&
          await this.withholdUnavailableReceiptTarget(p, generation)) return;
      this.updateProtected(p, p.refused ? 'conflict' : 'unknown', p.refused
        ? 'A consulta dos dados vigentes falhou. O rascunho permanece disponível.'
        : 'O recibo ainda não confirmou a operação. Consulte novamente.');
    }
  }

  private async write(p: Pending) {
    if (this.detachedEdit()) {
      this.say('Conclua o acompanhamento da operação anterior antes de enviar esta edição.');
      return;
    }
    this.canStopTracking.set(false);
    const prepared = this.prepareProtected(p);
    if (prepared) return this.writeProtected(p, prepared);
    p = { ...p, acknowledged: false };
    const generation = this.generation, modal = this.modalVersion;
    this.pending.set(p);
    this.state.set('saving');
    this.say('Salvando…');
    let confirmed = false;
    try {
      if (p.mode === 'deactivate') {
        await this.request(
          this.api.deactivate(p.kind as 'evaluations' | 'grades', p.record!.id, p.record!.version),
        );
        if (generation !== this.generation) return;
        // A received 204 is the API confirmation. The inactive detail may become unavailable.
        this.success(p.record, modal);
        await this.load();
        return;
      } else if (p.mode === 'entries')
        await this.request(this.api.entry(p.record!.id, p.target!, p.add!, p.record!.version));
      else {
        const response = await this.request(
          p.mode === 'create'
            ? this.api.create(p.kind, p.body as Writes[Kind], p.key)
            : this.api.patch(p.kind, p.record!.id, p.body as Patches[Kind], p.record!.version),
        );
        if (generation !== this.generation) return;
        if (!this.valid(response?.data, p.kind, p.record?.id))
          throw new Error('Resposta sem confirmação válida.');
        p = { ...p, resultId: response.data.id };
        this.pending.set(p);
      }
      confirmed = true;
      if (generation !== this.generation) return;
      p = { ...p, acknowledged: true };
      this.pending.set(p);
      const current = await this.request(this.api.get(p.kind, p.resultId || p.record!.id));
      if (generation !== this.generation) return;
      if (
        !this.valid(current?.data, p.kind, p.resultId || p.record?.id) ||
        !this.satisfied(p, current.data)
      )
        throw new Error('Consulta não confirmou a operação.');
      await this.confirmRelation(p, current.data, generation);
      if (generation !== this.generation) return;
      this.success(current.data, modal);
      await this.load();
    } catch (e) {
      if (generation !== this.generation) return;
      if (this.rejectAuthority(e, confirmed)) return;
      const status = confirmed ? 0 : this.status(e);
      if (status === 409 || status === 404) {
        this.pending.set({ ...p, refused: true });
        this.state.set('conflict');
        this.say('Conflito ou recusa. Consulte a situação vigente antes de continuar.');
      } else if (!status || status >= 500 || (status >= 200 && status < 300)) {
        this.state.set('unknown');
        this.say('Resultado desconhecido. Consulte a situação vigente antes de repetir.');
      } else {
        this.pending.set(null);
        this.state.set('ready');
        this.say(this.errorText(e));
      }
    }
  }
  private async confirmRelation(p: Pending, x: AcademicRecord, generation: number) {
    if (p.kind !== 'evaluations' || p.mode === 'deactivate' || !isEvaluation(x)) return;
    const lesson = await this.request(this.lessonApi.get(x.lessonId!));
    if (generation !== this.generation) return;
    if (!lesson.data || lesson.data.teacherId !== x.teacherId)
      throw new Error('Relação aula/professor sem confirmação.');
    this.lessons.update((items) =>
      items.map((item) => (item.id === lesson.data.id ? lesson.data : item)),
    );
  }
  private success(record: AcademicRecord | null, modal: number): void {
    this.pending.set(null);
    if (record && this.open() && modal === this.modalVersion) {
      this.record = record;
      this.fill(record);
      this.localDraft.captureBaseline(this.draftValue());
    }
    this.state.set('success');
    this.say('Operação confirmada. Feche esta janela para continuar.');
  }
  private reportUnconfirmedObservation(): void {
    this.canStopTracking.set(true);
    this.state.set('unknown');
    this.message.set('A consulta encontrou a situação esperada. O resultado do pedido segue sem confirmação.');
  }

  async check() {
    const p = this.pending();
    if (!p || !this.writer() || !['unknown', 'conflict', 'verified'].includes(this.state())) return;
    const generation = this.generation, modal = this.modalVersion;
    this.canStopTracking.set(false);
    this.state.set('checking');
    this.say('Consultando a situação vigente…');
    if (p.academic) return this.checkProtected(p, p.academic, generation, modal);
    try {
      let current: AcademicRecord | undefined;
      if (p.mode === 'deactivate') {
        const rows = await this.request(this.api.all(p.kind));
        if (generation !== this.generation) return;
        current = rows.find((x) => x.id === p.record!.id);
        if (!this.valid(current, p.kind, p.record!.id))
          throw new Error('A coleção autorizada não confirma o estado desta identidade.');
      } else if (p.record || p.resultId) {
        const response = await this.request(this.api.get(p.kind, p.resultId || p.record!.id));
        if (!this.valid(response?.data, p.kind, p.resultId || p.record?.id))
          throw new Error('Consulta inválida.');
        current = response.data;
      } else {
        await this.request(this.api.all(p.kind));
      }
      if (generation !== this.generation) return;
      if (current && this.satisfied(p, current)) {
        await this.confirmRelation(p, current, generation);
        if (generation !== this.generation) return;
        if (p.acknowledged) this.success(current, modal);
        else this.reportUnconfirmedObservation();
        await this.load();
        return;
      }
      await this.load();
      if (generation !== this.generation) return;
      const lessonId = this.field(p.body, 'lessonId');
      if (p.kind === 'evaluations' && typeof lessonId === 'string') {
        const relation = await this.request(this.lessonApi.get(lessonId));
        if (generation !== this.generation) return;
        if (!relation.data?.teacherId) throw new Error('Relação aula/professor inválida.');
        this.lessons.update((items) =>
          items.map((x) => (x.id === relation.data.id ? relation.data : x)),
        );
        // A creation retains its original key and body. A changed teacher requires a new reviewed intent.
      }
      if (current) this.pending.set({ ...p, record: current });
      this.state.set('verified');
      this.say(
        p.mode === 'create'
          ? 'Consulta concluída. Retome com a mesma chave para recuperar o resultado.'
          : 'Consulta concluída. Revise o rascunho sobre a versão atual.',
      );
    } catch (e) {
      if (generation === this.generation) {
        if (this.rejectAuthority(e, p.mode !== 'deactivate' && !!(p.resultId || p.record))) return;
        this.state.set('unknown');
        this.say('A consulta falhou. A operação segue sem confirmação. ' + this.errorText(e));
      }
    }
  }
  async review() {
    const p = this.pending();
    if (!p || this.state() !== 'verified') return;
    if (p.mode === 'create' && !p.academic) {
      if (!p.refused) {
        await this.write(p);
        return;
      }
      this.pending.set(null);
      this.state.set('ready');
      this.say('Recusa consultada. Revise os dados atuais antes de enviar uma nova operação.');
      return;
    }
    this.record = p.record;
    if (p.record) this.fill(p.record);
    this.localDraft.captureBaseline(this.draftValue());
    this.restoreIntent(p);
    this.pending.set(null);
    this.state.set('ready');
    this.say('');
  }
  private restoreIntent(p: Pending): void {
    if (p.mode !== 'create' && p.mode !== 'edit') return;
    if (p.kind === 'evaluations') {
      this.evaluationForm.patchValue(p.body as Patches['evaluations']);
    } else if (p.kind === 'grades') {
      this.gradeForm.patchValue({
        ...p.body as Patches['grades'],
        ...(p.scoreLexeme === undefined ? {} : { linkedScore: p.scoreLexeme }),
      });
      if (p.historicalGrade) {
        this.gradeForm.controls.evaluationId.disable();
        this.gradeForm.controls.studentId.disable();
      }
      this.syncGradeScore();
    } else {
      const body = p.body as Patches['attendance-occurrences'] | Writes['attendance-occurrences'];
      const base = p.record && isAttendance(p.record) ? p.record : null;
      this.attendanceForm.patchValue({
        ...body,
        meeting: (body.weekday ?? base?.weekday ?? '') + '|' + (body.startTime ?? base?.startTime ?? ''),
      });
    }
  }

  private async revalidateHiddenTarget(detached: DetachedAcademicEdit) {
    const { pending } = detached;
    const record = pending.record;
    if (!record) return;
    const generation = this.generation;
    this.updateProtected(pending, 'checking', 'Verificando o acesso aos dados vigentes…');
    try {
      const { data } = await this.request(this.api.get(pending.kind, record.id));
      if (generation !== this.generation) return;
      if (!this.valid(data, pending.kind, record.id) ||
          this.academicRecordLesson(data) !== this.academicRecordLesson(record)) {
        throw new Error('Consulta sem registro válido.');
      }
      this.detachedEdit.set({ ...detached, targetUnavailable: false });
    } catch {
      if (generation === this.generation) {
        this.updateProtected(pending, 'unknown', detached.message);
      }
    }
  }

  resume() {
    const detached = this.detachedEdit();
    const p = detached?.pending ?? this.pending();
    if (!p || !this.canResumePending()) return;
    if (detached?.targetUnavailable) {
      void this.revalidateHiddenTarget(detached);
      return;
    }
    if (detached) {
      this.detachedEdit.set(null);
      this.updateProtected(p, detached.state, detached.message);
    }
    this.kind = p.kind;
    this.mode = p.mode;
    this.record = p.record;
    this.confirmingApplication.set(!!p.confirmingApplication);
    this.historicalGrade = p.historicalGrade;
    if (p.record) this.fill(p.record);
    this.localDraft.captureBaseline(this.draftValue());
    this.restoreIntent(p);
    this.open.set(true);
  }
  close() {
    const pending = this.pending();
    if (pending?.academic && pending.mode === 'edit' && pending.record) {
      this.detachedEdit.set({ pending, state: this.state(), message: this.message() });
      this.pending.set(null);
    }
    this.open.set(false);
    this.modalVersion++;
    this.modalLoading.set(false);
    this.localDraft.clear();
    this.record = null;
    this.confirmingApplication.set(false);
    this.historicalGrade = undefined;
    this.resetForms();
    if (!this.pending()) {
      this.state.set('ready');
      this.message.set('');
    }
  }
  private say(value: string) {
    this.message.set(value);
  }
  stopTracking(): void {
    if (!this.canStopTracking() || this.state() !== 'unknown') return;
    this.pending.set(null);
    this.canStopTracking.set(false);
    this.close();
  }

  private rejectAuthority(error: unknown, readingResource = false): boolean {
    const status = this.status(error);
    if (status !== 403 && (status !== 404 || !readingResource)) return false;
    this.pending.set(null);
    this.canStopTracking.set(false);
    this.close();
    this.error.set('A edição não está autorizada no contexto atual.');
    return true;
  }

  private status(e: unknown) {
    return e instanceof ApiError
      ? e.envelope.statusCode
      : e && typeof e === 'object' && 'status' in e
        ? Number(e.status)
        : 0;
  }
  private errorText(e: unknown) {
    return e instanceof Error ? e.message : 'Não foi possível concluir a operação.';
  }
}
