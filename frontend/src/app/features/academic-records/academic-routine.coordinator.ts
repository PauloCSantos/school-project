import { computed, DestroyRef, Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { FormControl } from '@angular/forms';
import { firstValueFrom, forkJoin, type Observable, of, takeUntil } from 'rxjs';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { AcademicOperationReceipts } from '../../core/services/academic-operation-receipts.service';
import {
  type AcademicAttempt,
  AcademicParticipationApi,
} from '../../core/services/academic-participation-api.service';
import { AuthService } from '../../core/services/auth.service';
import type { Offering } from '../academic-structure';
import type { Lesson } from '../lessons';
import { previewProportionalGrade } from '../../shared/academic-decimal';
import { AcademicRecordsApi, type PreparedAcademicWrite } from './academic-records-api.service';
import type {
  AcademicDistribution,
  AcademicDistributionItem,
  AcademicDistributionWrite,
  AcademicGradeBatchItem,
  AcademicOccurrence,
  AcademicRecovery,
  AcademicRecoveryWrite,
  AcademicResult,
  AcademicRosterEntry,
  Evaluation,
  Grade,
} from './academic-records.models';
import {
  academicDecimal,
  academicDecimalCents,
  academicScaleMaximum,
  compareAcademicDecimals,
  distributionForm,
  formatAcademicCents,
  gradeBatchForm,
  gradeBatchItemForm,
  occurrenceForm,
  occurrenceStateForm,
  previewConvertedGrade,
  validCivilDate,
} from './academic-routine.forms';
import { recoveryForm, recoveryValues } from './academic-recovery.forms';

type WriteState = 'ready' | 'saving' | 'checking' | 'unknown' | 'conflict';
type BatchRow = {
  attempt: AcademicAttempt;
  grade: Grade | undefined;
  control: FormControl<string>;
};
type PreviewGrade = {
  studentId: string;
  evaluationId: string;
  previous: string;
  converted: string;
};
type DistributionPreview = {
  total: string | null;
  status: 'partial' | 'complete' | 'excess' | 'invalid';
  grades: PreviewGrade[];
};
type PendingWrite = {
  write: PreparedAcademicWrite<unknown>;
  resourceIds: readonly string[];
  httpStatus: 200 | 201 | 204;
  matches: (data: unknown) => boolean;
  afterCommit?: (data: unknown) => void;
  invalidItems?: readonly AcademicGradeBatchItem[];
  batchEvaluationId?: string;
  recovery?: boolean;
  expectedAggregateVersion?: number;
};

const readError = 'Não foi possível consultar os dados acadêmicos.';
const unknownResult = 'Resultado desconhecido. Consulte o recibo da operação.';
const invalidPreview: DistributionPreview = { total: null, status: 'invalid', grades: [] };

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function version(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function scoreString(grade: Grade): string {
  return grade.exactScore ?? String(grade.score);
}

function sameDecimal(raw: unknown, reference: string): boolean {
  return (
    (typeof raw === 'string' || typeof raw === 'number') &&
    compareAcademicDecimals(String(raw), reference) === 0
  );
}

@Injectable()
export class AcademicRoutineCoordinator {
  private readonly api = inject(AcademicRecordsApi);
  private readonly participation = inject(AcademicParticipationApi);
  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);

  readonly lesson = signal<Lesson | null>(null);
  readonly inaccessibleLesson = signal<string | null>(null);
  readonly distribution = signal<AcademicDistribution | null>(null);
  private readonly lessonVersion = signal<number | null>(null);
  readonly offerings = computed(() => this.distribution()?.offerings ?? []);
  readonly offeringDetails = signal<Offering[]>([]);
  readonly offeringId = signal('');
  readonly offering = computed(
    () => this.offeringDetails().find((entry) => entry.id === this.offeringId()) ?? null,
  );
  readonly policy = computed(
    () => this.offerings().find((entry) => entry.offeringId === this.offeringId()) ?? null,
  );
  private readonly evaluationRecords = signal<readonly Evaluation[]>([]);
  private readonly gradeRecords = signal<readonly Grade[]>([]);
  readonly evaluations = computed(() => {
    const ids = new Set(this.distribution()?.evaluations.map((item) => item.evaluationId));
    return this.evaluationRecords().filter(
      (entry) =>
        entry.state === 'active' && entry.lessonId === this.lesson()?.id && ids.has(entry.id),
    );
  });
  readonly attempts = signal<AcademicAttempt[]>([]);
  readonly occurrences = signal<AcademicOccurrence[]>([]);
  readonly occurrenceId = signal('');
  readonly selectedOccurrence = computed(
    () => this.occurrences().find((entry) => entry.id === this.occurrenceId()) ?? null,
  );
  readonly roster = signal<AcademicRosterEntry[]>([]);
  readonly selectedAttemptId = signal('');
  readonly results = signal<AcademicResult[]>([]);
  readonly selectedAttempt = computed(
    () => this.attempts().find((attempt) => attempt.id === this.selectedAttemptId()) ?? null,
  );
  readonly recoveryForm = recoveryForm();
  readonly recoveryOpen = signal(false);
  readonly recoveryHistory = signal<AcademicRecovery[]>([]);
  readonly recoveryLoading = signal(false);
  readonly recoveryError = signal('');
  readonly recoveryMode = signal<AcademicRecovery['mode'] | 'none' | null>(null);
  readonly recoveryModeLabel = computed(() => {
    switch (this.recoveryMode()) {
      case 'none':
        return 'Sem recuperação';
      case 'replace_final':
        return 'Substituição da final';
      case 'replace_lowest':
        return 'Substituição do menor aproveitamento';
      default:
        return 'Definida pela política histórica da realização';
    }
  });
  readonly loading = signal(false);
  readonly rosterLoading = signal(false);
  readonly attemptsLoading = signal(false);
  readonly resultsLoading = signal(false);
  readonly state = signal<WriteState>('ready');
  readonly currentReadPending = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly writer = computed(() =>
    ['master', 'administrator', 'teacher'].includes(this.auth.context()?.role ?? ''),
  );
  readonly administrationPending = signal(false);
  readonly locked = computed(() => this.administrationPending() || this.loading() || this.state() !== 'ready');
  readonly canResumeRecovery = computed(
    () =>
      (this.state() === 'unknown' || this.state() === 'conflict') &&
      !!this.pending?.recovery &&
      !this.recoveryOpen(),
  );
  readonly canSwitchScope = computed(() => !this.administrationPending() && this.state() === 'ready');
  readonly canOpenRecovery = computed(
    () => this.writer() && !this.locked() && !!this.selectedAttempt(),
  );
  readonly recoveryInputAllowed = computed(() => {
    const offering = this.offering();
    return (
      this.writer() &&
      this.lesson()?.state === 'active' &&
      !this.administrationPending() &&
      offering?.state === 'open' &&
      offering.version === this.policy()?.version &&
      (this.distribution()?.evaluations.length ?? 0) > 0 &&
      this.results().some((result) => result.regularFinal != null) &&
      this.recoveryMode() !== 'none'
    );
  });
  readonly canWrite = computed(
    () =>
      this.writer() &&
      !this.locked() &&
      this.lesson()?.state === 'active' &&
      this.offerings().length > 0 &&
      this.offerings().every((entry) =>
        this.offeringDetails().some(
          (detail) =>
            detail.id === entry.offeringId &&
            detail.version === entry.version &&
            detail.state === 'open',
        ),
      ),
  );

  readonly distributionForm = distributionForm();
  private readonly distributionDraft = signal<AcademicDistributionItem[]>([]);
  readonly batchForm = gradeBatchForm();
  readonly batchRows = signal<BatchRow[]>([]);
  readonly batchErrors = signal<ReadonlyMap<string, string>>(new Map());
  readonly occurrenceForm = occurrenceForm();
  readonly occurrenceStateForm = occurrenceStateForm();

  readonly distributionPreview = computed<DistributionPreview>(() => {
    const published = this.distribution();
    const draft = this.distributionDraft();
    if (!published || !draft.length) return invalidPreview;
    let total = 0n;
    const maximumById = new Map<string, string>();
    for (const item of draft) {
      const maximum = academicScaleMaximum(item.maximum);
      if (!maximum) return invalidPreview;
      total += academicDecimalCents(maximum)!;
      maximumById.set(item.evaluationId, maximum);
    }
    const ceiling = academicDecimalCents(published.gradeCeiling);
    if (ceiling === null) return invalidPreview;
    const original = new Map(published.evaluations.map((row) => [row.evaluationId, row.maximum]));
    const grades = this.gradeRecords().flatMap<PreviewGrade>((grade) => {
      const before = original.get(grade.evaluationId);
      const after = maximumById.get(grade.evaluationId);
      if (grade.state !== 'active' || !before || !after || sameDecimal(before, after)) return [];
      const previous = scoreString(grade);
      const converted = previewConvertedGrade(previous, before, after);
      return converted === null
        ? []
        : [{ studentId: grade.studentId, evaluationId: grade.evaluationId, previous, converted }];
    });
    return {
      total: formatAcademicCents(total),
      status: total > ceiling ? 'excess' : total === ceiling ? 'complete' : 'partial',
      grades,
    };
  });
  readonly canReplaceDistribution = computed(() => {
    const status = this.distributionPreview().status;
    return this.canWrite() && (status === 'complete' || status === 'partial');
  });

  readonly committed = signal(0);

  private pending: PendingWrite | null = null;
  private contextVersion = 0;
  private lessonRead = 0;
  private attemptRead = 0;
  private rosterRead = 0;
  private resultRead = 0;
  private recoveryRead = 0;

  constructor() {
    this.distributionForm.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.distributionDraft.set(this.distributionForm.getRawValue());
    });
    this.auth.contextChanged.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.contextVersion++;
      this.lesson.set(null);
      this.evaluationRecords.set([]);
      this.gradeRecords.set([]);
      this.clearSelection();
    });
  }

  private request<T>(observable: Observable<T>): Promise<T> {
    return firstValueFrom(
      observable.pipe(takeUntil(this.auth.contextChanged), takeUntilDestroyed(this.destroyRef)),
    );
  }

  private clearSelection() {
    this.lessonRead++;
    this.attemptRead++;
    this.rosterRead++;
    this.resultRead++;
    this.distribution.set(null);
    this.lessonVersion.set(null);
    this.offeringDetails.set([]);
    this.offeringId.set('');
    this.attempts.set([]);
    this.occurrences.set([]);
    this.occurrenceId.set('');
    this.roster.set([]);
    this.selectedAttemptId.set('');
    this.clearRecovery();
    this.results.set([]);
    this.replaceDistributionDraft([]);
    this.batchForm.controls.evaluationId.reset();
    this.rebuildBatch();
    this.occurrenceForm.reset();
    this.occurrenceStateForm.reset();
    this.pending = null;
    this.currentReadPending.set(false);
    this.state.set('ready');
    this.loading.set(false);
    this.attemptsLoading.set(false);
    this.rosterLoading.set(false);
    this.resultsLoading.set(false);
    this.batchErrors.set(new Map());
    this.error.set('');
    this.message.set('');
  }

  setRecords(evaluations: readonly Evaluation[], grades: readonly Grade[]) {
    this.evaluationRecords.set(evaluations);
    this.gradeRecords.set(grades);
    this.rebuildBatch(true);
  }

  async selectLesson(lesson: Lesson | null, entryOffering: Offering | null = null): Promise<void> {
    if (!lesson) this.inaccessibleLesson.set(null);
    if (lesson?.id === this.lesson()?.id) {
      this.lesson.set(lesson);
      return;
    }
    if (!this.canSwitchScope()) return;
    this.clearSelection();
    this.lesson.set(lesson);
    if (lesson) await this.reloadScope(false, false, entryOffering);
  }

  async refresh(): Promise<void> {
    if (this.pending) return;
    await this.reloadScope(true);
  }

  private async reloadScope(
    preserveDraft: boolean,
    preserveDraftOnError = false,
    entryOffering: Offering | null = null,
  ): Promise<void> {
    const id = this.lesson()?.id;
    if (!id) return;
    const read = ++this.lessonRead;
    this.loading.set(true);
    this.error.set('');
    try {
      const response = await this.request(
        forkJoin({
          distribution: this.api.distribution(id),
          occurrences: this.api.occurrences(id),
        }),
      );
      if (read !== this.lessonRead) return;
      const { distribution, occurrences } = response;
      if (distribution.data.lessonId !== id || !version(distribution.meta.version))
        throw new Error(readError);
      const requests = (distribution.data.offerings ?? []).map((entry) =>
        entryOffering?.id === entry.offeringId
          ? of({ data: entryOffering })
          : this.api.offering(entry.offeringId),
      );
      const details = await this.request(requests.length ? forkJoin(requests) : of([]));
      if (read !== this.lessonRead) return;
      this.distribution.set(distribution.data);
      this.lessonVersion.set(distribution.meta.version);
      this.occurrences.set(occurrences.filter((entry) => entry.lessonId === id));
      this.replaceDistributionDraft(distribution.data.evaluations, preserveDraft);
      this.offeringDetails.set(
        details
          .map((entry) => entry.data)
          .filter((entry) => this.offerings().some((known) => known.offeringId === entry.id)),
      );
      const previous = this.offeringId();
      const preferred = entryOffering?.id ?? previous;
      const offering = this.offeringDetails().some((entry) => entry.id === preferred)
        ? preferred
        : !entryOffering && this.offeringDetails().length === 1
          ? this.offeringDetails()[0].id
          : '';
      await Promise.all([
        this.loadOffering(offering, preserveDraft, preserveDraftOnError),
        this.loadRoster(this.occurrenceId(), preserveDraftOnError),
      ]);
    } catch (error) {
      if (read !== this.lessonRead) return;
      if (!this.rejectAuthority(error)) {
        this.error.set(this.errorText(error));
        if (!preserveDraftOnError) this.offeringDetails.set([]);
      }
    } finally {
      if (read === this.lessonRead) this.loading.set(false);
    }
  }

  private replaceDistributionDraft(items: AcademicDistributionItem[], preserve = false) {
    const previous = new Map(
      preserve
        ? this.distributionForm.controls
            .filter((control) => control.controls.maximum.dirty)
            .map((control) => [control.controls.evaluationId.value, control.controls.maximum.value])
        : [],
    );
    const draft = distributionForm(items);
    this.distributionForm.clear({ emitEvent: false });
    for (const control of draft.controls) {
      const pending = previous.get(control.controls.evaluationId.value);
      if (pending !== undefined) {
        control.controls.maximum.setValue(pending);
        control.controls.maximum.markAsDirty();
      }
      this.distributionForm.push(control, { emitEvent: false });
    }
    this.distributionDraft.set(this.distributionForm.getRawValue());
  }

  async selectOffering(id: string): Promise<void> {
    if (!this.canSwitchScope() || id === this.offeringId()) return;
    await this.loadOffering(id, false);
  }

  private async loadOffering(
    id: string,
    preserveDraft: boolean,
    preserveDraftOnError = false,
  ): Promise<void> {
    const lessonId = this.lesson()?.id;
    const read = ++this.attemptRead;
    const selected = this.offeringDetails().some((entry) => entry.id === id) ? id : '';
    const previous = this.offeringId();
    this.offeringId.set(selected);
    if (!preserveDraft || selected !== previous) {
      this.attempts.set([]);
      this.selectedAttemptId.set('');
      this.clearRecovery();
      this.results.set([]);
      this.resultRead++;
      this.resultsLoading.set(false);
      this.batchForm.controls.evaluationId.reset();
      this.batchErrors.set(new Map());
      this.rebuildBatch();
    }
    if (!lessonId || !selected) {
      this.attempts.set([]);
      this.attemptsLoading.set(false);
      this.rebuildBatch();
      return;
    }
    this.attemptsLoading.set(true);
    try {
      const attempts = await this.request(
        this.participation.attempts({ lessonId, offeringId: selected }),
      );
      if (read !== this.attemptRead) return;
      this.attempts.set(
        attempts.filter(
          (attempt) => attempt.lessonId === lessonId && attempt.offeringId === selected,
        ),
      );
      this.rebuildBatch(preserveDraft && selected === previous);
      await this.loadResult(this.selectedAttemptId(), preserveDraftOnError);
    } catch (error) {
      if (read !== this.attemptRead) return;
      if (!this.rejectAuthority(error)) {
        if (!preserveDraftOnError || selected !== previous) {
          this.attempts.set([]);
          this.rebuildBatch();
        }
        this.error.set(this.errorText(error));
      }
    } finally {
      if (read === this.attemptRead) this.attemptsLoading.set(false);
    }
  }

  selectBatchEvaluation(id: string): void {
    if (this.state() !== 'ready') return;
    this.batchForm.controls.evaluationId.setValue(id);
    this.batchErrors.set(new Map());
    this.rebuildBatch();
  }

  private rebuildBatch(preserveDraft = false) {
    const evaluationId = this.batchForm.controls.evaluationId.value;
    const items = this.batchForm.controls.items;
    const previous = new Map(
      preserveDraft
        ? items.controls.map((row) => [row.controls.attemptId.value, row.controls.score.value])
        : [],
    );
    items.clear({ emitEvent: false });
    const enrolled = new Set(this.lesson()?.studentIds);
    const grades = new Map(
      this.gradeRecords()
        .filter((grade) => grade.state === 'active' && grade.evaluationId === evaluationId)
        .map((grade) => [grade.studentId, grade]),
    );
    const rows: BatchRow[] = [];
    for (const attempt of this.attempts()) {
      if (
        attempt.state !== 'active' ||
        !attempt.localEvaluationIds.includes(evaluationId) ||
        !enrolled.has(attempt.studentId)
      )
        continue;
      const grade = grades.get(attempt.studentId);
      if (grade && grade.attemptId !== attempt.id) continue;
      const form = gradeBatchItemForm(
        attempt.studentId,
        attempt.id,
        previous.get(attempt.id) ?? '',
      );
      items.push(form, { emitEvent: false });
      rows.push({ attempt, grade, control: form.controls.score });
    }
    this.batchRows.set(rows);
  }

  async selectOccurrence(id: string): Promise<void> {
    if (this.state() !== 'ready') return;
    this.occurrenceStateForm.reset();
    await this.loadRoster(id);
  }

  private async loadRoster(id: string, preserveDraftOnError = false): Promise<void> {
    const read = ++this.rosterRead;
    const selected = this.occurrences().some((entry) => entry.id === id) ? id : '';
    if (!preserveDraftOnError || !selected || selected !== this.occurrenceId()) this.roster.set([]);
    this.occurrenceId.set(selected);
    this.rosterLoading.set(false);
    if (!this.occurrenceId() || !this.writer()) return;
    this.rosterLoading.set(true);
    try {
      const roster = await this.request(this.api.roster(id));
      if (read === this.rosterRead) this.roster.set(roster);
    } catch (error) {
      if (read === this.rosterRead && !this.rejectAuthority(error))
        this.error.set(this.errorText(error));
    } finally {
      if (read === this.rosterRead) this.rosterLoading.set(false);
    }
  }

  async selectResultAttempt(id: string): Promise<void> {
    if (!this.canSwitchScope() || id === this.selectedAttemptId()) return;
    await this.loadResult(id);
  }

  private async loadResult(id: string, preserveDraftOnError = false): Promise<void> {
    const read = ++this.resultRead;
    const attempt = this.attempts().find((entry) => entry.id === id);
    const changed = (attempt?.id ?? '') !== this.selectedAttemptId();
    if (changed) this.clearRecovery();
    if (!preserveDraftOnError || !attempt || changed) this.results.set([]);
    this.selectedAttemptId.set(attempt?.id ?? '');
    this.resultsLoading.set(false);
    if (!attempt) return;
    this.resultsLoading.set(true);
    try {
      const results = await this.request(this.api.results(attempt.journeyId, attempt.id));
      if (read === this.resultRead)
        this.results.set(
          results.filter(
            (item) => item.attemptId === attempt.id && item.journeyId === attempt.journeyId,
          ),
        );
    } catch (error) {
      if (read === this.resultRead && !this.rejectAuthority(error))
        this.error.set(this.errorText(error));
    } finally {
      if (read === this.resultRead) this.resultsLoading.set(false);
    }
  }

  async openRecovery(): Promise<void> {
    if (!this.canOpenRecovery()) return;
    this.recoveryOpen.set(true);
    await this.loadRecoveryHistory();
  }

  async loadRecoveryHistory(): Promise<void> {
    const attempt = this.selectedAttempt();
    const offering = this.offering();
    const role = this.auth.context()?.role;
    if (!this.recoveryOpen() || !attempt || !offering || !this.writer()) return;
    const read = ++this.recoveryRead;
    this.recoveryLoading.set(true);
    this.recoveryError.set('');
    try {
      const { history, policy } = await this.request(
        forkJoin({
          history: this.api.recoveries(attempt.id),
          policy:
            role === 'master' || role === 'administrator'
              ? this.api.recoveryPolicy(offering.policyId)
              : of(null),
        }),
      );
      if (read !== this.recoveryRead) return;
      if (
        policy &&
        (policy.data.id !== offering.policyId ||
          !['none', 'replace_final', 'replace_lowest'].includes(policy.data.recoveryMode))
      )
        throw new Error(readError);
      const scoped = history.filter((entry) => entry.attemptId === attempt.id);
      this.recoveryHistory.set(scoped);
      this.recoveryMode.set(policy?.data.recoveryMode ?? scoped.at(-1)?.mode ?? null);
    } catch (error) {
      if (read === this.recoveryRead && !this.rejectAuthority(error)) {
        this.recoveryHistory.set([]);
        this.recoveryMode.set(null);
        this.recoveryError.set(this.errorText(error));
      }
    } finally {
      if (read === this.recoveryRead) this.recoveryLoading.set(false);
    }
  }

  hasRecoveryDraft(): boolean {
    if (!this.recoveryOpen() || this.state() !== 'ready') return false;
    const { maximum, score } = this.recoveryForm.getRawValue();
    return !!(maximum.trim() || score.trim());
  }

  closeRecovery(): void {
    if (this.state() === 'saving' || this.state() === 'checking') return;
    this.recoveryOpen.set(false);
    if (this.pending?.recovery) return;
    this.clearRecovery();
    this.message.set('');
    this.error.set('');
  }

  private clearRecovery(): void {
    this.recoveryRead++;
    this.recoveryOpen.set(false);
    this.recoveryForm.reset();
    this.recoveryHistory.set([]);
    this.recoveryMode.set(null);
    this.recoveryLoading.set(false);
    this.recoveryError.set('');
  }

  recoveryPreview() {
    const values = recoveryValues(this.recoveryForm);
    if (!values) return null;
    const ceiling = this.results()[0]?.ceiling;
    const percentage = previewProportionalGrade(values.score, values.maximum, '100');
    const converted =
      ceiling && this.recoveryMode() === 'replace_final'
        ? previewProportionalGrade(values.score, values.maximum, ceiling)
        : null;
    return { percentage, converted, ceiling };
  }

  async saveRecovery(): Promise<void> {
    const attempt = this.selectedAttempt();
    const distribution = this.distribution();
    const values = recoveryValues(this.recoveryForm);
    if (
      !this.recoveryOpen() ||
      !this.recoveryInputAllowed() ||
      this.locked() ||
      this.recoveryLoading() ||
      this.recoveryError() ||
      !attempt ||
      !distribution ||
      !values
    )
      return;
    const body: AcademicRecoveryWrite = {
      ...values,
      attemptId: attempt.id,
      attemptVersion: attempt.version,
      evaluationVersions: distribution.evaluations.map(({ evaluationId, version }) => ({
        resourceId: evaluationId,
        version,
      })),
    };

    await this.publish({
      write: this.api.recordRecovery(body),
      resourceIds: [attempt.id],
      httpStatus: 201,
      recovery: true,
      expectedAggregateVersion: attempt.version + 1,
      matches: (data) =>
        object(data) &&
        typeof data['id'] === 'string' &&
        version(data['version']) &&
        data['attemptId'] === attempt.id &&
        (data['mode'] === 'replace_final' || data['mode'] === 'replace_lowest') &&
        typeof data['maximum'] === 'string' &&
        compareAcademicDecimals(data['maximum'], values.maximum) === 0 &&
        typeof data['score'] === 'string' &&
        compareAcademicDecimals(data['score'], values.score) === 0 &&
        typeof data['currentFinal'] === 'string' &&
        academicDecimal(data['currentFinal']) !== null &&
        typeof data['applied'] === 'boolean',
      afterCommit: () => this.recoveryForm.reset(),
    });
  }

  private offeringVersions() {
    return this.offerings().map(({ offeringId, version }) => ({ resourceId: offeringId, version }));
  }

  async saveDistribution(): Promise<void> {
    const lesson = this.lesson();
    const lessonVersion = this.lessonVersion();
    if (!lesson || !lessonVersion || !this.canReplaceDistribution()) return;
    const body: AcademicDistributionWrite = {
      evaluations: this.distributionForm.getRawValue().map((entry) => ({
        ...entry,
        maximum: academicScaleMaximum(entry.maximum)!,
      })),
      offeringVersions: this.offeringVersions(),
    };
    await this.publish({
      write: this.api.replaceDistribution(lesson.id, lessonVersion, body),
      resourceIds: [lesson.id, ...body.offeringVersions.map((entry) => entry.resourceId)],
      httpStatus: 200,
      matches: (data) =>
        object(data) &&
        data['lessonId'] === lesson.id &&
        Array.isArray(data['evaluations']) &&
        data['evaluations'].length === body.evaluations.length &&
        body.evaluations.every((entry) =>
          (data['evaluations'] as unknown[]).some(
            (row) =>
              object(row) &&
              row['evaluationId'] === entry.evaluationId &&
              sameDecimal(row['maximum'], entry.maximum),
          ),
        ),
      afterCommit: () =>
        this.distributionForm.controls.forEach((control) =>
          control.controls.maximum.markAsPristine(),
        ),
    });
  }

  async saveBatch(): Promise<void> {
    if (!this.canWrite() || !this.offering() || this.attemptsLoading()) return;
    const lessonVersion = this.lessonVersion();
    const evaluationId = this.batchForm.controls.evaluationId.value;
    const evaluation = this.distribution()?.evaluations.find(
      (entry) => entry.evaluationId === evaluationId,
    );
    if (!lessonVersion || !evaluation) return;
    const errors = new Map<string, string>();
    const items: AcademicGradeBatchItem[] = [];
    const students = new Set<string>();
    for (const { attempt, grade, control } of this.batchRows()) {
      if (!control.value.trim()) continue;
      const score = academicDecimal(control.value);
      const comparison = score === null ? null : compareAcademicDecimals(score, evaluation.maximum);
      if (score === null || comparison === null || comparison > 0) {
        errors.set(attempt.id, 'Informe uma nota entre zero e o máximo da avaliação.');
        continue;
      }
      if (students.has(attempt.studentId)) {
        errors.set(attempt.id, 'O aluno só pode aparecer uma vez no lote.');
        continue;
      }
      students.add(attempt.studentId);
      items.push({
        studentId: attempt.studentId,
        attemptId: attempt.id,
        score,
        expected: grade
          ? { kind: 'existing', gradeId: grade.id, version: grade.version }
          : { kind: 'absent' },
      });
    }
    this.batchErrors.set(errors);
    if (errors.size || items.length < 1 || items.length > 100) {
      this.error.set(
        errors.size
          ? 'Confira as notas indicadas.'
          : 'Informe de 1 a 100 notas para enviar um lote.',
      );
      return;
    }
    await this.publish({
      write: this.api.writeGradeBatch(evaluationId, evaluation.version, {
        items,
        lessonVersion,
        offeringVersions: this.offeringVersions(),
      }),
      resourceIds: [evaluationId, ...items.map((entry) => entry.attemptId)],
      httpStatus: 200,
      invalidItems: items,
      batchEvaluationId: evaluationId,
      matches: (data) =>
        object(data) &&
        data['evaluationId'] === evaluationId &&
        Array.isArray(data['grades']) &&
        data['grades'].length === items.length &&
        items.every((item) =>
          (data['grades'] as unknown[]).some(
            (grade) =>
              object(grade) &&
              typeof grade['id'] === 'string' &&
              version(grade['version']) &&
              grade['evaluationId'] === evaluationId &&
              grade['studentId'] === item.studentId &&
              grade['attemptId'] === item.attemptId &&
              (item.expected.kind === 'absent' || grade['id'] === item.expected.gradeId) &&
              sameDecimal(grade['exactScore'] ?? grade['score'], item.score),
          ),
        ),
    });
  }

  async declareOccurrence(): Promise<void> {
    const lesson = this.lesson();
    const lessonVersion = this.lessonVersion();
    const form = this.occurrenceForm.getRawValue();
    if (!this.canWrite() || !lesson || !lessonVersion) return;
    if (
      !validCivilDate(form.occurredOn) ||
      !lesson.meetings.some((entry) => entry.id === form.meetingId)
    ) {
      this.error.set('Informe a data civil e o encontro da ocorrência.');
      return;
    }
    await this.publish({
      write: this.api.declareOccurrence({ lessonId: lesson.id, lessonVersion, ...form }),
      resourceIds: [lesson.id],
      httpStatus: 201,
      matches: (data) =>
        object(data) &&
        typeof data['id'] === 'string' &&
        version(data['version']) &&
        data['lessonId'] === lesson.id &&
        data['occurredOn'] === form.occurredOn &&
        data['meetingId'] === form.meetingId &&
        data['state'] === form.state,
      afterCommit: (data) => {
        this.occurrenceForm.reset();
        if (object(data) && typeof data['id'] === 'string') this.occurrenceId.set(data['id']);
      },
    });
  }

  async changeOccurrenceState(): Promise<void> {
    const occurrence = this.selectedOccurrence();
    const form = this.occurrenceStateForm.getRawValue();
    if (!this.canWrite() || !occurrence) return;
    if (!form.reason.trim() || this.occurrenceStateForm.invalid) {
      this.error.set('Informe o motivo da alteração.');
      return;
    }
    await this.publish({
      write: this.api.setOccurrenceState(occurrence.id, occurrence.version, {
        ...form,
        reason: form.reason.trim(),
      }),
      resourceIds: [occurrence.id, occurrence.lessonId],
      httpStatus: 200,
      matches: (data) =>
        object(data) &&
        data['id'] === occurrence.id &&
        data['lessonId'] === occurrence.lessonId &&
        data['meetingId'] === occurrence.meetingId &&
        data['occurredOn'] === occurrence.occurredOn &&
        data['state'] === form.state &&
        version(data['version']) &&
        data['version'] > occurrence.version,
      afterCommit: () => this.occurrenceStateForm.reset(),
    });
  }

  async mark(row: AcademicRosterEntry, present: boolean): Promise<void> {
    const occurrence = this.selectedOccurrence();
    if (
      !this.canWrite() ||
      occurrence?.state !== 'realized' ||
      this.rosterLoading() ||
      !this.roster().includes(row) ||
      (row.status === 'recorded' && row.present === present)
    )
      return;
    await this.publish({
      write: this.api.markAttendance(occurrence, row, present),
      resourceIds: [
        occurrence.lessonId,
        occurrence.id,
        ...(row.attendanceId ? [row.attendanceId] : []),
      ],
      httpStatus: row.status === 'recorded' ? 204 : 201,
      matches: (data) =>
        object(data) &&
        typeof data['id'] === 'string' &&
        version(data['version']) &&
        (row.status === 'pending' || data['id'] === row.attendanceId) &&
        data['lessonId'] === occurrence.lessonId &&
        data['realizedOccurrenceId'] === occurrence.id &&
        data['studentId'] === row.studentId &&
        data['present'] === present,
    });
  }

  private async publish(pending: PendingWrite): Promise<void> {
    const context = this.contextVersion;
    this.pending = pending;
    this.state.set('saving');
    this.error.set('');
    this.message.set('Salvando…');
    try {
      const response = await this.request(pending.write.response);
      if (context !== this.contextVersion) return;
      const body = response.body;
      const etag = response.headers.get('ETag');
      const validBody =
        body &&
        version(body.meta?.version) &&
        (pending.expectedAggregateVersion === undefined
          ? !etag || etag === '"' + body.meta.version + '"'
          : body.meta.version === pending.expectedAggregateVersion &&
            etag === '"' + pending.expectedAggregateVersion + '"') &&
        pending.matches(body.data);
      if (
        response.status !== pending.httpStatus ||
        !pending.write.command.receiptId ||
        (pending.httpStatus !== 204 && !validBody)
      )
        throw new Error(unknownResult);
      await this.confirm(pending, context, body?.data);
    } catch (error) {
      if (context !== this.contextVersion || this.rejectAuthority(error)) return;
      if (error instanceof ApiError) {
        const { statusCode, body } = error.envelope;
        if (statusCode === 409 && body.code !== 'OPERATION_PENDING') {
          this.state.set('conflict');
          this.message.set('A alteração foi recusada. Consulte a situação vigente para revisar.');
          return;
        }
        if (statusCode >= 400 && statusCode < 500 && body.code !== 'OPERATION_PENDING') {
          this.pending = null;
          this.state.set('ready');
          this.message.set('');
          this.error.set(this.errorText(error));
          this.markBatchError(body.details, pending.invalidItems);
          return;
        }
      }
      this.state.set('unknown');
      this.message.set(unknownResult);
    }
  }

  private markBatchError(details: unknown, items: readonly AcademicGradeBatchItem[] | undefined) {
    if (!items || !object(details) || typeof details['field'] !== 'string') return;
    const match = /^items\[(\d+)\]\.(studentId|attemptId|score|expected)$/.exec(details['field']);
    if (!match) return;
    const item = items[Number(match[1])];
    if (item)
      this.batchErrors.set(
        new Map([[item.attemptId, 'Revise a nota e o vínculo deste aluno antes de salvar.']]),
      );
  }

  async recover(): Promise<void> {
    const pending = this.pending;
    const state = this.state();
    if (!pending || (state !== 'conflict' && state !== 'unknown')) return;
    const context = this.contextVersion;
    this.state.set('checking');
    this.error.set('');
    if (this.currentReadPending()) {
      await this.readAfterConfirmation(pending, context);
      return;
    }
    if (state === 'conflict') {
      this.message.set('Consultando a situação vigente…');
      try {
        const evaluationId = pending.batchEvaluationId;
        await this.reloadScope(true, evaluationId !== undefined);
        if (context !== this.contextVersion || this.pending !== pending) return;
        if (!this.error() && evaluationId) await this.readBatchGrades(evaluationId, pending, context, true);
        if (context !== this.contextVersion || this.pending !== pending) return;
      } catch (error) {
        if (context !== this.contextVersion || this.rejectAuthority(error)) return;
        this.error.set(this.errorText(error));
      }
      if (this.error()) {
        this.state.set('conflict');
        this.message.set('Revise a situação vigente antes de enviar.');
        return;
      }
      this.pending = null;
      this.state.set('ready');
      this.message.set('Alteração não aplicada. Revise o rascunho antes de salvar.');
      if (pending.recovery && pending.resourceIds.includes(this.selectedAttemptId())) {
        this.recoveryOpen.set(true);
        await this.loadRecoveryHistory();
      }
      return;
    }
    this.message.set('Consultando recibo…');
    try {
      const receipt = await this.request(this.receipts.lookup(pending.write.command));
      if (context !== this.contextVersion) return;
      if (
        receipt.operationId !== pending.write.operationId ||
        !pending.resourceIds.every((target) => receipt.resourceIds.includes(target)) ||
        !pending.matches(receipt.result)
      )
        throw new Error(unknownResult);
      await this.confirm(pending, context, receipt.result);
    } catch (error) {
      if (context !== this.contextVersion || this.rejectAuthority(error, false)) return;
      this.state.set('unknown');
      this.message.set(unknownResult);
    }
  }

  private async confirm(pending: PendingWrite, context: number, value: unknown): Promise<void> {
    pending.afterCommit?.(value);
    this.batchErrors.set(new Map());
    this.currentReadPending.set(true);
    await this.readAfterConfirmation(pending, context);
  }

  private async readAfterConfirmation(pending: PendingWrite, context: number): Promise<void> {
    this.message.set('Operação confirmada. Consultando os dados vigentes…');
    await this.reloadScope(true, true);
    if (context !== this.contextVersion || this.pending !== pending) return;
    const evaluationId = pending.batchEvaluationId;
    if (!this.error() && evaluationId) {
      try {
        await this.readBatchGrades(evaluationId, pending, context, false);
      } catch (error) {
        if (context !== this.contextVersion || this.rejectAuthority(error)) return;
        this.error.set(this.errorText(error));
      }
    }
    if (context !== this.contextVersion || this.pending !== pending) return;
    if (this.error()) {
      this.state.set('unknown');
      this.message.set('Operação confirmada. A atualização dos dados vigentes segue pendente.');
      return;
    }
    this.currentReadPending.set(false);
    this.pending = null;
    this.message.set('Operação confirmada.');
    this.state.set('ready');
    this.committed.update((count) => count + 1);
    if (pending.recovery && this.recoveryOpen()) await this.loadRecoveryHistory();
  }

  private async readBatchGrades(
    evaluationId: string, pending: PendingWrite, context: number, preserveDraft: boolean,
  ) {
    const grades = await this.request(this.api.gradesForEvaluation(evaluationId));
    if (context !== this.contextVersion || this.pending !== pending) return;
    this.gradeRecords.update((records) => [
      ...records.filter((grade) => grade.evaluationId !== evaluationId),
      ...grades.filter((grade) => grade.evaluationId === evaluationId),
    ]);
    if (!preserveDraft) this.batchForm.controls.items.controls.forEach((row) => row.controls.score.reset());
    this.rebuildBatch(preserveDraft);
  }

  private rejectAuthority(error: unknown, treatNotFound = true): boolean {
    const status = error instanceof ApiError ? error.envelope.statusCode : 0;
    if (status !== 401 && status !== 403 && !(treatNotFound && status === 404)) return false;
    this.contextVersion++;
    this.inaccessibleLesson.set(this.lesson()?.id ?? null);
    this.lesson.set(null);
    this.clearSelection();
    this.error.set('O acesso ao recurso acadêmico não está disponível no contexto atual.');
    return true;
  }

  private errorText(error: unknown): string {
    return error instanceof ApiError ? error.envelope.body.message : readError;
  }
}
