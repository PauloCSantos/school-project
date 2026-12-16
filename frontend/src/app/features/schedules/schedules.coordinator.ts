import { Injectable, DestroyRef, computed, inject, signal } from '@angular/core';
import { HttpResponse } from '@angular/common/http';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, forkJoin, merge, Observable, of } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import {
  AcademicCommand,
  AcademicOperationReceipts,
} from '../../core/services/academic-operation-receipts.service';
import {
  AcademicParticipationApi,
  type AcademicAttempt,
  type Participation,
} from '../../core/services/academic-participation-api.service';
import type { AcademicResult as JourneyResult } from '../../shared/academic-result';
import { academicDecimal, academicDecimalCents, formatAcademicCents, previewProportionalGrade } from '../../shared/academic-decimal';
import { AcademicRecognitionApi, type EntryScore, type FullRecognition } from './academic-recognition-api.service';
import {
  entryScoreForm,
  entryScoreWrite,
  externalAssessmentForm,
  recognitionForm,
  recognitionRevisionForm,
  recognitionRevisionWrite,
  recognitionWrite,
} from './academic-recognition.forms';
import { DraftCloseState, DraftValue } from '../../shared/ui/record-modal/draft-close.state';
import { AcademicApi, Curriculum, Subject } from '../academic-structure';
import type { Offering, ReadyCurriculum, Structure } from '../academic-structure';
import { LessonsApi, Lesson } from '../lessons';
import { PeopleApi, DisplayReference, Profile, Membership } from '../users';
import {
  SchedulesApi,
  Schedule,
  ScheduleWrite,
  EligibleLesson,
  EligiblePage,
  type Envelope,
  AcademicJourney,
  AcademicPlacement,
  JourneyObligation,
  JourneyOfferingLesson,
  ParticipationEvaluation,
  type Page,
} from './schedules-api.service';
import {
  academicReason,
  additionsForm,
  journeyForm,
  participationForm,
  placementForm,
} from './academic-journey.forms';
export type Mode = 'create' | 'edit' | 'compose' | 'deactivate' | 'enroll';
type State = 'ready' | 'saving' | 'unknown' | 'conflict' | 'checking' | 'verified' | 'success';
type Pending = {
  mode: Mode;
  record: Schedule | null;
  body: ScheduleWrite;
  key: string;
  target?: string;
  add?: boolean;
  createdId?: string;
  acknowledged?: boolean;
};
const blank = (): ScheduleWrite => ({ studentId: '', curriculumId: '', lessonIds: [] });
function normalizedDecimalDraft(value: string): string {
  const decimal = academicDecimal(value);
  if (decimal === null) return value.trim();
  return decimal.includes('.') ? decimal.replace(/\.?0+$/, '') : decimal;
}

function normalizedSourceDraft(source: { institution: string; reference: string; evidence: string }) {
  return {
    institution: source.institution.trim(),
    reference: source.reference.trim(),
    evidence: source.evidence.trim(),
  };
}

function normalizedRevisionDraft(revision: { manualFinal: string; finalAttendancePercent: string; reason: string }) {
  return {
    manualFinal: normalizedDecimalDraft(revision.manualFinal),
    finalAttendancePercent: normalizedDecimalDraft(revision.finalAttendancePercent),
    reason: revision.reason.trim(),
  };
}

type RecognitionEditor = 'reconhecimento' | 'revisao-reconhecimento' | 'nota-entrada';
type JourneyEditor = 'ingresso' | 'enquadramento' | 'inclusao' | 'matricula' | 'participacao' | RecognitionEditor;
type AcademicResult = { id: string; version: number } & Record<string, unknown>;
type ExpectedAcademicResult = {
  fields: Record<string, string | number>;
  version?: number;
  responseVersion?: number;
  receiptTargets?: readonly string[];
  published?: Record<string, string>;
  absent?: readonly string[];
};
type CatalogScope = { journeyId: string; year: number; period: 1 | 2 };
type CatalogPosition = { scope: CatalogScope; cursors: (string | undefined)[]; index: number };
type Enrollment = {
  command: AcademicCommand;
  journey: AcademicJourney;
  candidate: Pick<JourneyOfferingLesson, 'offeringId' | 'lessonId'>;
  position: CatalogPosition;
  outcome: 'unknown' | 'confirmed' | 'refused';
};
type StoredEnrollment = Omit<Enrollment, 'journey' | 'position'> & { scope: CatalogScope };
type LegacyEnrollment = { target: string; acknowledged: boolean };

@Injectable({ providedIn: 'root' })
class EnrollmentRecovery {
  // Only command references and target identities survive a context change.
  readonly academic = new Map<string, StoredEnrollment>();
  readonly legacy = new Map<string, LegacyEnrollment>();
}

type AcademicPending = {
  command: AcademicCommand;
  operationId: string;
  journeyId?: string;
  expected: ExpectedAcademicResult;
  restoreDraft?: () => void;
};
@Injectable()
export class SchedulesCoordinator {
  readonly api = inject(SchedulesApi);
  private readonly participation = inject(AcademicParticipationApi);
  private readonly recognition = inject(AcademicRecognitionApi);
  private readonly academic = inject(AcademicApi);
  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly recovery = inject(EnrollmentRecovery);
  private readonly lessonsApi = inject(LessonsApi);
  private readonly peopleApi = inject(PeopleApi);
  readonly auth = inject(AuthService);
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly student = computed(() => this.auth.context()?.role === 'student');
  readonly allowed = computed(
    () => this.manager() || ['teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly schedules = signal<Schedule[]>([]);
  readonly curricula = signal<Curriculum[]>([]);
  readonly subjects = signal<Subject[]>([]);
  readonly lessons = signal<Lesson[]>([]);
  readonly profiles = signal<Profile[]>([]);
  readonly catalogError = signal(false);
  private readonly observedAbsentLesson = signal<string | null>(null);
  readonly members = signal<Membership[]>([]);
  readonly loading = signal(false);
  readonly modalLoading = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly messageTone = signal<'info' | 'success' | 'error'>('info');
  readonly open = signal(false);
  readonly state = signal<State>('ready');
  readonly canStopTracking = signal(false);
  readonly pending = signal<Pending | null>(null);
  readonly canResumePending = computed(
    () => !!this.pending() && this.state() !== 'saving' && this.state() !== 'checking',
  );
  readonly options = signal<EligibleLesson[]>([]);
  readonly period = signal<EligiblePage['period'] | null>(null);
  readonly next = signal<string | null>(null);
  readonly pageIndex = signal(0);
  readonly journeys = signal<AcademicJourney[]>([]);
  readonly journey = signal<AcademicJourney | null>(null);
  readonly obligations = signal<JourneyObligation[]>([]);
  readonly placements = signal<AcademicPlacement[]>([]);
  readonly attempts = signal<AcademicAttempt[]>([]);
  readonly academicCatalog = signal<JourneyOfferingLesson[]>([]);
  private readonly journeyLessons = signal<Lesson[]>([]);
  readonly journeyResults = signal<JourneyResult[]>([]);
  readonly journeyCatalogOpen = signal(false);
  readonly journeyCatalogBusy = signal(false);
  readonly journeyCatalogError = signal('');
  readonly journeyCatalogPosition = signal<CatalogPosition | null>(null);
  readonly journeyCatalogHasNext = computed(() => {
    const position = this.journeyCatalogPosition();
    return !!position?.cursors[position.index + 1];
  });
  readonly activeJourneyLessons = computed(() => {
    const ids = new Set(this.attempts().filter((row) => row.state === 'active').map((row) => row.lessonId));
    return this.journeyLessons().filter((row) => ids.has(row.id));
  });
  readonly enrollment = signal<Enrollment | null>(null);
  readonly enrollmentBusy = signal(false);
  readonly enrollmentMessage = signal('');
  readonly enrollmentOrigin = signal<AcademicJourney | null>(null);
  private selectedJourneyRequest: string | null = null;
  private journeyReadOrder = 0;
  private publishedJourneyRead = 0;
  private journeyCatalogRequest = 0;
  readonly academicYear = new FormControl(new Date().getFullYear(), { nonNullable: true });
  readonly academicPeriod = new FormControl<'1' | '2'>('1', { nonNullable: true });
  readonly academicLoaded = signal(false);
  readonly academicBusy = signal(false);
  readonly academicMessage = signal('');
  readonly academicPending = signal<AcademicPending | null>(null);
  readonly recoveredDraft = signal<{ journeyId?: string; restore: () => void } | null>(null);
  readonly academicReview = signal(false);
  readonly academicSucceeded = signal(false);
  readonly academicEditor = signal<JourneyEditor | null>(null);
  readonly readyCurricula = signal<ReadyCurriculum[]>([]);
  readonly currentCandidate = signal<JourneyOfferingLesson | null>(null);
  readonly currentOffering = signal<Offering | null>(null);
  readonly currentAttempt = signal<AcademicAttempt | null>(null);
  readonly currentStructure = signal<Structure | null>(null);
  readonly participationEvaluations = signal<ParticipationEvaluation[]>([]);
  readonly journeyForm = journeyForm();
  readonly placementForm = placementForm();
  readonly additionsForm = additionsForm();
  readonly participationForm = participationForm();
  readonly participationReason = academicReason();
  readonly recognitionForm = recognitionForm();
  readonly recognitionRevisionForm = recognitionRevisionForm();
  readonly entryScoreForm = entryScoreForm();
  readonly recognitionPage = signal<Page<FullRecognition> | null>(null);
  readonly recognitionDetail = signal<FullRecognition | null>(null);
  readonly recognitionRevisions = signal<Page<FullRecognition> | null>(null);
  readonly entryScoreHistory = signal<Page<EntryScore> | null>(null);
  readonly entryCoveredEvaluations = computed(() => {
    const ids = new Set(this.currentAttempt()?.coveredEvaluationIds);
    return this.participationEvaluations().filter((row) => ids.has(row.id));
  });
  private readonly academicDraft = new DraftCloseState();
  private academicBaseline: DraftValue;
  private academicEpoch = 0;
  readonly locked = computed(
    () =>
      this.modalLoading() ||
      ['saving', 'unknown', 'conflict', 'checking', 'verified'].includes(this.state()) ||
      (this.mode !== 'enroll' && this.state() === 'success'),
  );
  readonly canPageLegacy = computed(() => !this.locked() ||
    (!this.modalLoading() && this.observedAbsentLesson() !== null &&
      (this.state() === 'unknown' || this.state() === 'verified')));
  readonly days: Record<string, string> = {
    monday: 'Segunda-feira',
    tuesday: 'Terça-feira',
    wednesday: 'Quarta-feira',
    thursday: 'Quinta-feira',
    friday: 'Sexta-feira',
    saturday: 'Sábado',
    sunday: 'Domingo',
  };
  mode: Mode = 'create';
  record: Schedule | null = null;
  private openingGrade: Schedule | null = null;
  readonly form = new FormGroup({
    studentId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    curriculumId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    lessonIds: new FormControl<string[]>([], { nonNullable: true }),
  });
  private cursors: (string | undefined)[] = [undefined];
  private readonly localDraft = new DraftCloseState();
  private generation = 0;
  private loadVersion = 0;
  private latestListRequest = 0;
  private legacyObservationVersion = 0;
  private modalVersion = 0;
  private catalogVersion = 0;
  constructor() {
    const destroy = inject(DestroyRef);
    this.form.controls.curriculumId.valueChanges.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      if (this.mode === 'create') this.form.controls.lessonIds.setValue([]);
    });
    this.auth.contextChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => this.clear());
    merge(this.academicYear.valueChanges, this.academicPeriod.valueChanges)
      .pipe(takeUntilDestroyed(destroy))
      .subscribe(() => this.resetJourneyCatalog());
    destroy.onDestroy(() => {
      this.generation++;
    });
  }
  private clear() {
    this.generation++;
    this.loadVersion++;
    this.modalVersion++;
    this.catalogVersion++;
    this.clearAcademic();
    this.localDraft.clear();
    this.open.set(false);
    this.pending.set(null);
    this.canStopTracking.set(false);
    this.observedAbsentLesson.set(null);
    this.record = null;
    this.openingGrade = null;
    this.schedules.set([]);
    this.curricula.set([]);
    this.subjects.set([]);
    this.lessons.set([]);
    this.profiles.set([]);
    this.catalogError.set(false);
    this.members.set([]);
    this.options.set([]);
    this.period.set(null);
    this.next.set(null);
    this.cursors = [undefined];
    this.pageIndex.set(0);
    this.form.reset();
    this.state.set('ready');
    this.message.set('');
    this.error.set('');
    this.loading.set(false);
    this.modalLoading.set(false);
  }

  private clearAcademic() {
    this.academicEpoch++;
    this.selectedJourneyRequest = null;
    this.academicLoaded.set(false);
    this.academicBusy.set(false);
    this.academicMessage.set('');
    this.academicPending.set(null);
    this.recoveredDraft.set(null);
    this.closeAcademicEditor();
    this.journeys.set([]);
    this.readyCurricula.set([]);
    this.journey.set(null);
    this.obligations.set([]);
    this.placements.set([]);
    this.attempts.set([]);
    this.recognitionPage.set(null);
    this.recognitionDetail.set(null);
    this.recognitionRevisions.set(null);
    this.entryScoreHistory.set(null);
    this.journeyLessons.set([]);
    this.journeyResults.set([]);
    this.enrollment.set(null);
    this.enrollmentBusy.set(false);
    this.enrollmentMessage.set('');
    this.enrollmentOrigin.set(null);
    this.closeJourneyCatalog();
  }

  async loadJourneys() {
    if ((!this.manager() && !this.student()) || this.academicBusy() || this.academicPending())
      return;
    const epoch = ++this.academicEpoch,
      generation = this.generation;
    this.academicBusy.set(true);
    this.academicMessage.set('');
    try {
      const data = await firstValueFrom(
        forkJoin({
          journeys: this.api.journeys(),
          curricula: this.manager() ? this.academic.readyCurricula() : of([] as ReadyCurriculum[]),
        }),
      );
      if (!this.academicCurrent(generation, epoch)) return;
      this.academicLoaded.set(true);
      this.journeys.set(data.journeys);
      const displayed = this.journey();
      const recovering = this.enrollmentOrigin();
      const visibleIds = new Set(data.journeys.map((row) => row.id));
      const previouslyVisible = new Set([displayed?.id, recovering?.id]);
      for (const id of previouslyVisible) {
        if (id && !visibleIds.has(id)) this.clearJourneyAccess(id);
      }
      this.readyCurricula.set(data.curricula);
      this.restoreEnrollment(data.journeys);
    } catch (error) {
      if (this.academicCurrent(generation, epoch)) this.handleAcademicError(error);
    } finally {
      if (this.academicCurrent(generation, epoch)) this.academicBusy.set(false);
    }
  }

  async selectJourney(id: string, restoration?: { obligationId: string; isCurrent: () => boolean }): Promise<boolean> {
    if (
      (!this.manager() && !this.student()) ||
      this.academicPending() ||
      (id && !this.journeys().some((row) => row.id === id)) ||
      (restoration && !restoration.isCurrent())
    )
      return false;
    this.selectedJourneyRequest = id || null;
    const read = ++this.journeyReadOrder;
    const epoch = ++this.academicEpoch,
      generation = this.generation;
    this.academicBusy.set(true);
    this.academicMessage.set('');
    this.academicReview.set(false);
    this.journey.set(null);
    this.obligations.set([]);
    this.placements.set([]);
    this.attempts.set([]);
    this.recognitionPage.set(null);
    this.recognitionDetail.set(null);
    this.recognitionRevisions.set(null);
    this.entryScoreHistory.set(null);
    this.journeyLessons.set([]);
    this.journeyResults.set([]);
    this.closeJourneyCatalog();
    if (!id) {
      this.academicBusy.set(false);
      return false;
    }
    try {
      const selected = this.journeys().find((row) => row.id === id)!;
      const projection = await this.readJourney(selected);
      if (!this.academicCurrent(generation, epoch)) return false;
      if (restoration && (!restoration.isCurrent() ||
        !projection.obligations.some(({ id }) => id === restoration.obligationId))) {
        this.selectedJourneyRequest = null;
        return false;
      }
      this.publishSelectedJourney(projection, read);
      return this.journey()?.id === id;
    } catch (error) {
      if (this.academicCurrent(generation, epoch)) {
        if (this.status(error) === 404) this.clearJourneyAccess(id);
        else this.handleAcademicError(error);
      }
    } finally {
      if (this.academicCurrent(generation, epoch)) this.academicBusy.set(false);
    }
    return false;
  }

  private async readJourney(selected: AcademicJourney) {
    const id = selected.id;
    const data = await firstValueFrom(
      forkJoin({
        journey: this.api.journey(id),
        obligations: this.api.obligations(id),
        attempts: this.participation.attempts({ journeyId: id }),
        placements: this.manager() ? this.api.adjustments(id) : of([] as AcademicPlacement[]),
        results: this.student() ? this.api.journeyResults(id) : of([]),
        lessons: this.student() ? this.lessonsApi.all() : of([] as Lesson[]),
      }),
    );
    const journey = data.journey.data;
    if (
      journey?.id !== id ||
      journey.studentId !== selected.studentId ||
      journey.curriculumId !== selected.curriculumId ||
      !Number.isSafeInteger(journey.version) || journey.version < 1 ||
      journey.version !== data.journey.meta?.version ||
      data.attempts.some((row) => row.journeyId !== id || row.studentId !== journey.studentId ||
        (this.student() && !data.obligations.some((obligation) => obligation.id === row.obligationId))) ||
      data.results.some((row) => row.journeyId !== id ||
        !data.obligations.some((obligation) => obligation.id === row.obligationId))
    ) throw new Error('O percurso retornado não corresponde à seleção.');
    return { ...data, journey };
  }

  private publishSelectedJourney(
    data: Awaited<ReturnType<SchedulesCoordinator['readJourney']>>,
    read: number,
  ): void {
    if (this.selectedJourneyRequest !== data.journey.id) return;
    const displayed = this.journey();
    if (displayed?.id === data.journey.id && (
      displayed.version > data.journey.version ||
      (displayed.version === data.journey.version && this.publishedJourneyRead > read)
    )) return;
    this.publishedJourneyRead = read;
    this.publishJourney(data);
  }

  private publishJourney(data: Awaited<ReturnType<SchedulesCoordinator['readJourney']>>) {
    this.journey.set(data.journey);
    this.obligations.set(data.obligations);
    this.attempts.set(data.attempts);
    this.placements.set(data.placements);
    this.journeyResults.set(data.results);
    this.journeyLessons.set(data.lessons);
  }

  async loadRecognitions(append = false) {
    const journey = this.journey();
    const previous = this.recognitionPage();
    const cursor = append ? previous?.page.next : undefined;
    if (!journey || (append && !cursor)) return;
    await this.readAcademic(async () => {
      const page = await firstValueFrom(this.recognition.list(journey.id, cursor ?? undefined));
      if (page.data.some((row) => row.journeyId !== journey.id))
        throw new Error('Reconhecimento fora do percurso selecionado.');
      return () => {
        if (!append) {
          this.recognitionDetail.set(null);
          this.recognitionRevisions.set(null);
        }
        this.recognitionPage.set(this.appendPage(page, append ? previous : null));
      };
    });
  }

  async loadRecognitionDetail(row: FullRecognition) {
    if (
      row.journeyId !== this.journey()?.id ||
      !this.recognitionPage()?.data.some((current) => current.id === row.id)
    ) return;
    await this.readAcademic(async () => {
      this.recognitionDetail.set(null);
      this.recognitionRevisions.set(null);
      const { data, meta } = await firstValueFrom(this.recognition.get(row.id));
      if (
        data.id !== row.id || data.journeyId !== row.journeyId ||
        data.obligationId !== row.obligationId || data.version !== meta.version
      ) throw new Error('Detalhe do reconhecimento incompatível com o percurso.');
      return () => {
        this.recognitionDetail.set(data);
        this.recognitionRevisions.set(null);
      };
    });
  }

  async loadRecognitionHistory(append = false) {
    const target = this.recognitionDetail();
    const previous = this.recognitionRevisions();
    const cursor = append ? previous?.page.next : undefined;
    if (!target || target.journeyId !== this.journey()?.id || (append && !cursor)) return;
    await this.readAcademic(async () => {
      const page = await firstValueFrom(this.recognition.history(target.id, cursor ?? undefined));
      if (page.data.some((row) => row.id !== target.id || row.journeyId !== target.journeyId))
        throw new Error('Histórico incompatível com o reconhecimento selecionado.');
      return () => this.recognitionRevisions.set(this.appendPage(page, append ? previous : null));
    });
  }

  async loadEntryScoreHistory(append = false) {
    const attempt = this.currentAttempt();
    const previous = this.entryScoreHistory();
    const cursor = append ? previous?.page.next : undefined;
    if (!attempt || this.academicEditor() !== 'nota-entrada' ||
        attempt.journeyId !== this.journey()?.id || (append && !cursor)) return;
    await this.readAcademic(async () => {
      const page = await firstValueFrom(this.recognition.entryHistory(attempt.id, cursor ?? undefined));
      if (page.data.some((row) => row.attemptId !== attempt.id))
        throw new Error('Histórico de nota de entrada incompatível com a tentativa.');
      return () => this.entryScoreHistory.set(this.appendPage(page, append ? previous : null));
    });
  }

  private appendPage<T>(page: Page<T>, previous: Page<T> | null): Page<T> {
    return previous ? { ...page, data: [...previous.data, ...page.data] } : page;
  }

  private async readAcademic(read: () => Promise<() => void>) {
    if (!this.manager() || this.academicBusy() || this.academicPending()) return;
    const epoch = ++this.academicEpoch;
    const generation = this.generation;
    this.academicBusy.set(true);
    this.academicMessage.set('');
    try {
      const publish = await read();
      if (this.academicCurrent(generation, epoch)) publish();
    } catch (error) {
      if (this.academicCurrent(generation, epoch)) this.handleAcademicError(error);
    } finally {
      if (this.academicCurrent(generation, epoch)) this.academicBusy.set(false);
    }
  }

  obligationName(id: string) {
    return this.obligations().find((row) => row.id === id)?.subjectName ?? 'Obrigação do percurso';
  }

  fullRecognition(obligationId: string) {
    return this.journeyResults().find((row) =>
      row.obligationId === obligationId && row.sourceKind === 'full_recognition' && !row.attemptId);
  }

  recognitionCeiling() {
    const id = this.recognitionForm.controls.obligationId.value;
    return this.obligations().find((row) => row.id === id)?.gradeCeiling;
  }

  addExternalAssessment() {
    this.recognitionForm.controls.assessments.push(externalAssessmentForm());
  }

  entryScorePreview() {
    const attempt = this.currentAttempt();
    const covered = this.entryCoveredEvaluations();
    const { score, maximum } = this.entryScoreForm.getRawValue();
    if (!attempt || covered.length !== attempt.coveredEvaluationIds.length) return null;
    let sum = 0n;
    for (const row of covered) {
      const cents = row.exactMaxScore === undefined ? null : academicDecimalCents(row.exactMaxScore);
      if (cents === null) return null;
      sum += cents;
    }
    return previewProportionalGrade(score, maximum, formatAcademicCents(sum));
  }

  async openJourneyCatalog() {
    if (!this.student() || this.journey()?.status !== 'ongoing' || this.open()) return;
    this.journeyCatalogOpen.set(true);
    await this.loadJourneyCatalog();
  }

  closeJourneyCatalog() {
    this.journeyCatalogOpen.set(false);
    this.resetJourneyCatalog();
  }

  private resetJourneyCatalog() {
    this.journeyCatalogRequest++;
    this.journeyCatalogBusy.set(false);
    this.journeyCatalogPosition.set(null);
    this.journeyCatalogError.set('');
    this.academicCatalog.set([]);
  }

  async pageJourneyCatalog(delta: -1 | 1) {
    const current = this.journeyCatalogPosition();
    if (!current || this.enrollmentBusy() || !this.journeyCatalogOpen()) return;
    const index = current.index + delta;
    if (index < 0 || (index > 0 && !current.cursors[index])) return;
    await this.showJourneyCatalog({ ...current, index });
  }

  private async readJourneyCatalog(position: CatalogPosition, current: () => boolean) {
    const { scope } = position;
    let { cursors, index } = position;
    while (current()) {
      const cursor = cursors[index];
      try {
        const page = await firstValueFrom(this.api.journeyCatalogPage(
          scope.journeyId, scope.year, scope.period, cursor,
        ));
        if (!current()) return;
        if (page.data.length || index === 0) {
          const history = cursors.slice(0, index + 1);
          if (page.page.next) history.push(page.page.next);
          return { data: page.data, position: { scope, index, cursors: history } };
        }
        index--;
      } catch (error) {
        if (!cursor || this.status(error) !== 409 || this.errorCode(error) !== 'CURSOR_STALE')
          throw error;
        cursors = [undefined];
        index = 0;
      }
    }
    return undefined;
  }

  private async showJourneyCatalog(position: CatalogPosition) {
    const generation = this.generation;
    const request = ++this.journeyCatalogRequest;
    const current = () => generation === this.generation && request === this.journeyCatalogRequest;
    this.journeyCatalogBusy.set(true);
    this.journeyCatalogError.set('');
    try {
      const page = await this.readJourneyCatalog(position, current);
      if (!page || !current()) return false;
      this.academicCatalog.set(page.data);
      this.journeyCatalogPosition.set(page.position);
      return true;
    } catch (error) {
      if (!current()) return false;
      if ([401, 403, 404].includes(this.status(error))) this.clearJourneyAccess(position.scope.journeyId);
      else this.journeyCatalogError.set('Não foi possível consultar as aulas. ' + this.errorText(error));
      return false;
    } finally {
      if (current()) this.journeyCatalogBusy.set(false);
    }
  }

  private errorCode(error: unknown) {
    return error instanceof ApiError ? error.envelope.body.code : undefined;
  }

  private clearJourneyAccess(id: string) {
    this.journeys.update((rows) => rows.filter((row) => row.id !== id));
    const original = this.enrollmentOrigin()?.id === id;
    if (this.enrollment()?.journey.id === id) this.enrollment.set(null);
    if (original) this.enrollmentOrigin.set(null);
    if (this.journey()?.id === id || this.selectedJourneyRequest === id) void this.selectJourney('');
    const message = 'O percurso não está disponível no contexto atual.';
    if (original) this.enrollmentMessage.set(message);
    else this.academicMessage.set(message);
  }

  async loadJourneyCatalog() {
    const journey = this.journey();
    const year = this.academicYear.value,
      period = Number(this.academicPeriod.value) as 1 | 2;
    if (!journey || journey.status !== 'ongoing' || this.academicBusy() || this.academicPending())
      return false;
    if (!Number.isInteger(year) || year < 1 || year > 9999 || (period !== 1 && period !== 2)) {
      if (this.student()) this.journeyCatalogError.set('Informe ano e período válidos.');
      else this.academicMessage.set('Informe ano e período válidos.');
      return false;
    }
    if (this.student()) {
      if (!this.journeyCatalogOpen()) return false;
      return this.showJourneyCatalog({
        scope: { journeyId: journey.id, year, period },
        cursors: [undefined],
        index: 0,
      });
    }
    const epoch = ++this.academicEpoch,
      generation = this.generation;
    this.academicBusy.set(true);
    this.academicCatalog.set([]);
    this.academicMessage.set('');
    try {
      const data = await firstValueFrom(this.api.journeyCatalog(journey.id, year, period));
      if (!this.academicCurrent(generation, epoch)) return false;
      if (year !== this.academicYear.value || period !== Number(this.academicPeriod.value))
        return false;
      this.academicCatalog.set(data);
      if (!data.length) this.academicMessage.set('Nenhuma aula elegível no período selecionado.');
      return true;
    } catch (error) {
      if (this.academicCurrent(generation, epoch)) this.handleAcademicError(error);
      return false;
    } finally {
      if (this.academicCurrent(generation, epoch)) this.academicBusy.set(false);
    }
  }

  async openJourneyEditor(mode: JourneyEditor, target?: JourneyOfferingLesson | AcademicAttempt) {
    if (
      !this.manager() ||
      this.academicBusy() ||
      this.academicPending() ||
      this.academicEditor() ||
      this.open()
    )
      return;
    const journey = this.journey();
    if (mode !== 'ingresso' && !journey) return;
    if (mode !== 'ingresso' && mode !== 'revisao-reconhecimento' && mode !== 'nota-entrada' &&
      journey?.status !== 'ongoing') return;
    this.academicMessage.set('');
    this.recoveredDraft.set(null);
    this.academicEditor.set(mode);
    const epoch = ++this.academicEpoch,
      generation = this.generation;
    this.academicBusy.set(true);
    try {
      if (mode === 'enquadramento' && journey) {
        this.placementForm.reset({
          baseDate: journey.baseDate,
          baseOrdinal: journey.baseOrdinal,
          reason: '',
        });
      } else if (mode === 'inclusao' && journey) {
        const { data } = await firstValueFrom(this.academic.structure(journey.curriculumId));
        if (!this.academicCurrent(generation, epoch)) return;
        this.currentStructure.set(data);
        this.additionsForm.reset({ journeyIds: [journey.id] });
      } else if (mode === 'matricula' && target && 'lessonVersion' in target) {
        const data = await this.enrollmentReferences(target);
        if (!this.academicCurrent(generation, epoch)) return;
        this.currentCandidate.set(target);
        this.currentOffering.set(data.offering.data);
        this.participationEvaluations.set(data.evaluations);
        this.participationForm.reset({
          participationFrom: data.offering.data.startsOn,
          localEvaluationIds: data.evaluations.map((row) => row.id),
        });
      } else if (mode === 'participacao' && target && 'state' in target) {
        const data = await firstValueFrom(
          forkJoin({
            attempt: this.participation.attempt(target.id),
            offering: this.api.offering(target.offeringId),
            evaluations: this.api.lessonEvaluations(target.lessonId),
          }),
        );
        if (!this.academicCurrent(generation, epoch)) return;
        if (data.attempt.data.state !== 'active' || data.offering.data.state !== 'open')
          throw new Error('Esta participação permanece disponível no histórico.');
        this.currentAttempt.set(data.attempt.data);
        this.currentOffering.set(data.offering.data);
        this.participationEvaluations.set(data.evaluations.filter((row) => row.state === 'active'));
        this.participationForm.reset(data.attempt.data);
        this.participationReason.reset();
      } else if (mode === 'ingresso') {
        this.journeyForm.reset();
      } else if (mode === 'reconhecimento') {
        this.recognitionForm.controls.assessments.clear();
        this.recognitionForm.reset();
      } else if (mode === 'revisao-reconhecimento') {
        const recognition = this.recognitionDetail();
        if (!recognition || recognition.journeyId !== journey?.id)
          throw new Error('Selecione um reconhecimento deste percurso.');
        this.recognitionRevisionForm.reset({
          manualFinal: recognition.manualFinal,
          finalAttendancePercent: recognition.finalAttendancePercent ?? '',
          reason: '',
        });
      } else if (mode === 'nota-entrada') {
        if (!target || !('state' in target) || target.journeyId !== journey?.id)
          throw new Error('Selecione uma tentativa deste percurso.');
        const context = await this.entryReferences(target);
        if (!this.academicCurrent(generation, epoch)) return;
        if (!context.attempt.coveredEvaluationIds.length)
          throw new Error('A tentativa não tem cobertura anterior.');
        this.publishEntryReferences(context);
        this.entryScoreForm.reset();
      }
      this.academicBaseline = this.academicDraftValue();
      this.academicDraft.captureBaseline(this.academicBaseline);
    } catch (error) {
      if (this.academicCurrent(generation, epoch)) {
        this.closeAcademicEditor();
        this.handleAcademicError(error);
      }
    } finally {
      if (this.academicCurrent(generation, epoch)) this.academicBusy.set(false);
    }
  }

  private async entryReferences(attempt: AcademicAttempt) {
    const { offering, attempt: current, evaluations } = await firstValueFrom(forkJoin({
      attempt: this.participation.attempt(attempt.id),
      offering: this.api.offering(attempt.offeringId),
      evaluations: this.api.lessonEvaluations(attempt.lessonId),
    }));
    if (
      current.data.id !== attempt.id || current.data.journeyId !== attempt.journeyId ||
      current.data.version !== current.meta.version || current.data.offeringId !== offering.data.id ||
      current.data.lessonId !== attempt.lessonId
    ) throw new Error('Tentativa incompatível com a realização selecionada.');
    return { attempt: current.data, offering: offering.data, evaluations };
  }

  private publishEntryReferences(result: Awaited<ReturnType<SchedulesCoordinator['entryReferences']>>) {
    this.currentAttempt.set(result.attempt);
    this.currentOffering.set(result.offering);
    this.participationEvaluations.set(result.evaluations.filter((row) =>
      row.state === 'active' && row.lessonId === result.attempt.lessonId
    ));
    this.entryScoreHistory.set(null);
  }

  private async enrollmentReferences(candidate: JourneyOfferingLesson) {
    const result = await firstValueFrom(
      forkJoin({
        offering: this.api.offering(candidate.offeringId),
        evaluations: this.api.lessonEvaluations(candidate.lessonId),
      }),
    );
    return { ...result, evaluations: result.evaluations.filter((row) => row.state === 'active') };
  }

  async enrollInJourney(candidate: JourneyOfferingLesson) {
    const journey = this.journey();
    if (
      !journey ||
      journey.status !== 'ongoing' ||
      this.academicBusy() ||
      this.academicPending() ||
      !this.academicCatalog().includes(candidate)
    )
      return;
    if (this.manager()) {
      await this.openJourneyEditor('matricula', candidate);
      return;
    }
    const position = this.journeyCatalogPosition();
    if (
      !this.student() || !this.journeyCatalogOpen() || !position ||
      position.scope.journeyId !== journey.id || this.journeyCatalogBusy() || this.journeyCatalogError() ||
      this.enrollmentBusy() || this.enrollment()
    ) return;
    const prepared = this.participation.createAttempt({
      journeyId: journey.id,
      journeyVersion: journey.version,
      offeringId: candidate.offeringId,
      lessonId: candidate.lessonId,
      lessonVersion: candidate.lessonVersion,
    });
    const operation: Enrollment = {
      command: prepared.command, journey, candidate, position, outcome: 'unknown',
    };
    const generation = this.generation;
    this.enrollment.set(operation);
    this.rememberEnrollment(operation);
    this.enrollmentOrigin.set(journey);
    this.enrollmentBusy.set(true);
    this.enrollmentMessage.set('Matriculando…');
    try {
      const response = await firstValueFrom(prepared.response);
      if (generation !== this.generation || this.enrollment() !== operation) return;
      if (
        response.status !== 201 || response.body?.meta.version !== 1 ||
        response.headers.get('ETag') !== '"1"' || !operation.command.receiptId ||
        !this.matchesEnrollment(operation, response.body.data)
      ) throw new Error('Resposta sem confirmação válida.');
      await this.refreshEnrollment(operation, 'confirmed', generation);
    } catch (error) {
      if (generation !== this.generation || this.enrollment() !== operation) return;
      const status = this.status(error);
      if (status === 401 || status === 403) this.clearJourneyAccess(journey.id);
      else if (status >= 400 && status < 500 && this.errorCode(error) !== 'OPERATION_PENDING')
        await this.refreshEnrollment(operation, 'refused', generation);
      else this.enrollmentMessage.set('Resultado desconhecido. Consulte o recibo da matrícula.');
    } finally {
      if (generation === this.generation) this.enrollmentBusy.set(false);
    }
  }

  async checkEnrollment() {
    const pending = this.enrollment();
    if (!pending || this.enrollmentBusy() || !this.student()) return;
    const generation = this.generation;
    const current = () => generation === this.generation && this.enrollment() === pending;
    this.enrollmentBusy.set(true);
    this.enrollmentMessage.set(pending.outcome === 'unknown'
      ? 'Consultando recibo da matrícula…' : 'Atualizando a grade…');
    try {
      if (pending.outcome !== 'unknown') {
        await this.refreshEnrollment(pending, pending.outcome, generation);
        return;
      }
      const receipt = await firstValueFrom(this.receipts.lookup<AcademicResult>(pending.command));
      if (!current()) return;
      if (
        receipt.operationId !== 'createAcademicAttempt' ||
        !this.matchesEnrollment(pending, receipt.result) ||
        ![receipt.result.id, pending.journey.id, pending.candidate.offeringId, pending.candidate.lessonId]
          .every((id) => receipt.resourceIds.includes(id))
      ) throw new Error('Recibo incompatível.');
      await this.refreshEnrollment(pending, 'confirmed', generation);
    } catch (error) {
      if (!current()) return;
      const status = this.status(error);
      const code = this.errorCode(error);
      if (status === 401 || status === 403 || (status === 404 && code === 'NOT_FOUND'))
        this.clearJourneyAccess(pending.journey.id);
      else if (status === 409 && code === 'OPERATION_PENDING')
        this.enrollmentMessage.set('A matrícula ainda está em processamento.');
      else {
        try {
          if (status === 404 && code === 'RECEIPT_UNAVAILABLE') {
            const { data } = await firstValueFrom(this.api.journey(pending.journey.id));
            if (!current()) return;
            if (data?.id !== pending.journey.id || data.studentId !== pending.journey.studentId)
              throw new Error('Percurso incompatível.');
          }
        } catch (authorizationError) {
          if (!current()) return;
          if ([401, 403, 404].includes(this.status(authorizationError))) {
            this.clearJourneyAccess(pending.journey.id);
            return;
          }
        }
        this.enrollmentMessage.set('Recibo indisponível. O resultado da matrícula segue desconhecido.');
      }
    } finally {
      if (generation === this.generation) this.enrollmentBusy.set(false);
    }
  }

  private recoveryKey(target: { id: string; studentId: string }): string | undefined {
    const context = this.auth.context();
    return context?.role === 'student'
      ? JSON.stringify([context.organizationId, context.role, target.studentId, target.id])
      : undefined;
  }

  private rememberEnrollment(operation: Enrollment): void {
    const key = this.recoveryKey(operation.journey);
    if (!key) return;
    const { command, candidate, position, outcome } = operation;
    this.recovery.academic.set(key, {
      command,
      candidate: { offeringId: candidate.offeringId, lessonId: candidate.lessonId },
      scope: position.scope,
      outcome,
    });
  }

  private restoreEnrollment(journeys: AcademicJourney[]): void {
    if (!this.student() || this.enrollment()) return;
    for (const journey of journeys) {
      const key = this.recoveryKey(journey);
      const stored = key && this.recovery.academic.get(key);
      if (!stored) continue;
      this.enrollmentOrigin.set(journey);
      this.enrollment.set({
        command: stored.command,
        candidate: stored.candidate,
        journey,
        position: { scope: stored.scope, cursors: [undefined], index: 0 },
        outcome: stored.outcome,
      });
      this.enrollmentMessage.set(stored.outcome === 'unknown'
        ? 'Resultado desconhecido. Consulte o recibo da matrícula.'
        : 'Atualização da matrícula pendente.');
      return;
    }
  }

  private matchesEnrollment(operation: Enrollment, result?: AcademicResult) {
    const expected = this.attemptResult(operation.journey, operation.candidate);
    return !!result?.id && result.version === expected.version &&
      Object.entries(expected.fields).every(([field, value]) => result[field] === value);
  }

  private async refreshEnrollment(
    operation: Enrollment,
    outcome: 'confirmed' | 'refused',
    generation: number,
  ) {
    const updated = { ...operation, outcome };
    this.enrollment.set(updated);
    this.rememberEnrollment(updated);
    const request = this.journeyCatalogRequest;
    const read = ++this.journeyReadOrder;
    const current = () => generation === this.generation && this.enrollment() === updated;
    try {
      const [projection, page] = await Promise.all([
        this.readJourney(operation.journey),
        this.readJourneyCatalog(operation.position, current),
      ]);
      if (!page || !current()) return;
      this.publishSelectedJourney(projection, read);
      const { scope } = operation.position;
      if (this.journeyCatalogOpen() && this.journey()?.id === scope.journeyId &&
        this.academicYear.value === scope.year && Number(this.academicPeriod.value) === scope.period) {
        if (request === this.journeyCatalogRequest) {
          this.academicCatalog.set(page.data);
          this.journeyCatalogPosition.set(page.position);
          this.journeyCatalogError.set('');
        } else {
          const visible = this.journeyCatalogPosition() ?? { scope, index: 0, cursors: [undefined] };
          const refreshed = await this.showJourneyCatalog(visible);
          if (!current()) return;
          if (!refreshed && this.journeyCatalogError())
            throw new Error('Catálogo visível aguardando atualização.');
        }
      }
      const key = this.recoveryKey(operation.journey);
      if (key) this.recovery.academic.delete(key);
      this.enrollment.set(null);
      this.enrollmentMessage.set(outcome === 'confirmed'
        ? 'Matrícula confirmada. Grade e catálogo atualizados.'
        : 'A matrícula foi recusada. Consulte a lista atualizada.');
    } catch (error) {
      if (!current()) return;
      const status = this.status(error);
      const newerProjection = this.journey()?.id === operation.journey.id && this.publishedJourneyRead > read;
      if (status === 401 || status === 403 || (status === 404 && !newerProjection))
        this.clearJourneyAccess(operation.journey.id);
      else this.enrollmentMessage.set(outcome === 'confirmed'
        ? 'Matrícula confirmada. Atualização da grade pendente.'
        : 'Matrícula recusada. Atualização da grade pendente.');
    }
  }

  async submitAcademicEditor() {
    const mode = this.academicEditor(),
      journey = this.journey();
    if (
      !mode ||
      !this.manager() ||
      this.academicBusy() ||
      this.academicPending() ||
      this.academicSucceeded() ||
      this.academicReview()
    )
      return;
    if (mode === 'ingresso') {
      this.journeyForm.markAllAsTouched();
      if (this.journeyForm.invalid)
        return this.academicMessage.set('Preencha aluno, currículo e data de ingresso.');
      const draft = this.journeyForm.getRawValue();
      await this.sendAcademic(
        'createAcademicJourney',
        this.api.createJourney(draft),
        { fields: { ...draft, status: 'ongoing' }, version: 1 },
      );
      return;
    }
    if (!journey) return;
    if (mode === 'reconhecimento' || mode === 'revisao-reconhecimento' || mode === 'nota-entrada') {
      await this.submitRecognition(mode, journey);
      return;
    }
    if (journey.status !== 'ongoing') return;
    if (mode === 'enquadramento') {
      this.placementForm.markAllAsTouched();
      const value = this.placementForm.getRawValue();
      if (this.placementForm.invalid || value.baseOrdinal === null)
        return this.academicMessage.set('Preencha a data-base, o ordinal e o motivo.');
      const draft = { ...value, baseOrdinal: value.baseOrdinal, reason: value.reason.trim() };
      await this.sendAcademic(
        'adjustAcademicPlacement',
        this.api.adjust(journey, draft),
        { fields: { ...draft, journeyId: journey.id }, version: 1, responseVersion: journey.version + 1 },
        journey.id,
      );
    } else if (mode === 'inclusao') {
      const structure = this.currentStructure(),
        value = this.additionsForm.getRawValue();
      const journeys = this.journeys().filter(
        (row) =>
          value.journeyIds.includes(row.id) &&
          row.curriculumId === journey.curriculumId &&
          row.status === 'ongoing',
      );
      if (
        this.additionsForm.invalid ||
        value.ordinal === null ||
        !structure ||
        journeys.length !== value.journeyIds.length
      )
        return this.academicMessage.set(
          'Selecione percursos, disciplina, ordinal futuro e motivo.',
        );
      await this.sendAcademic(
        'applyFutureJourneySubjects',
        this.api.addFutureSubjects(structure, {
          journeys: journeys.map((row) => ({ resourceId: row.id, version: row.version })),
          subjects: [{ subjectId: value.subjectId, ordinal: value.ordinal }],
          reason: value.reason.trim(),
        }),
        { fields: { id: structure.id, curriculumId: structure.curriculumId }, version: structure.version + 1 },
        journey.id,
      );
    } else {
      const offering = this.currentOffering(),
        attempt = this.currentAttempt(),
        candidate = this.currentCandidate();
      const { participationTo, ...participation } = this.participationForm.getRawValue();
      const end = participationTo || offering?.endsOn;
      const selected = [...participation.localEvaluationIds, ...participation.coveredEvaluationIds];
      const expected = this.participationEvaluations().map((row) => row.id);
      if (
        this.participationForm.invalid ||
        !offering ||
        offering.state !== 'open' ||
        !end ||
        participation.participationFrom < offering.startsOn ||
        participation.participationFrom < journey.enteredOn ||
        end > offering.endsOn ||
        end < participation.participationFrom ||
        selected.length !== expected.length ||
        new Set(selected).size !== selected.length ||
        expected.some((id) => !selected.includes(id))
      ) {
        return this.academicMessage.set(
          'Informe o intervalo válido e classifique cada avaliação uma única vez.',
        );
      }
      const value = { ...participation, ...(participationTo ? { participationTo } : {}) };
      if (mode === 'matricula' && candidate) {
        await this.createJourneyAttempt(journey, candidate, offering, value);
      } else if (mode === 'participacao' && attempt?.state === 'active') {
        if (this.participationReason.invalid)
          return this.academicMessage.set('Informe o motivo da alteração.');
        await this.sendAcademic(
          'updateAcademicParticipation',
          this.participation.updateParticipation(attempt, {
            ...value,
            reason: this.participationReason.value.trim(),
          }),
          {
            fields: {
              id: attempt.id,
              journeyId: attempt.journeyId,
              offeringId: attempt.offeringId,
              lessonId: attempt.lessonId,
              studentId: attempt.studentId,
              state: 'active',
            },
            version: attempt.version + 1,
          },
          journey.id,
        );
      }
    }
  }

  private async submitRecognition(mode: RecognitionEditor, journey: AcademicJourney) {
    if (mode === 'reconhecimento') {
      if (journey.status !== 'ongoing') return;
      this.recognitionForm.markAllAsTouched();
      const draft = recognitionWrite(this.recognitionForm, journey, this.recognitionCeiling() ?? '');
      if (!draft)
        return this.academicMessage.set('Confira obrigação, origem, nota, frequência e motivo.');
      const prepared = this.recognition.create(draft);
      await this.sendAcademic(prepared.operationId, prepared, {
        fields: { journeyId: journey.id, obligationId: draft.obligationId, reason: draft.reason },
        version: 1,
        published: {
          manualFinal: draft.manualFinal,
          destinationCeiling: draft.destinationCeiling,
          ...(draft.finalAttendancePercent === undefined ? {} : {
            finalAttendancePercent: draft.finalAttendancePercent,
          }),
        },
        absent: draft.finalAttendancePercent === undefined ? ['finalAttendancePercent'] : [],
        receiptTargets: [journey.id, draft.obligationId],
      }, journey.id);
      return;
    }

    if (mode === 'revisao-reconhecimento') {
      const current = this.recognitionDetail();
      if (!current || current.journeyId !== journey.id) return;
      this.recognitionRevisionForm.markAllAsTouched();
      const draft = recognitionRevisionWrite(this.recognitionRevisionForm, current);
      if (!draft)
        return this.academicMessage.set('Altere a nota ou frequência e informe o motivo.');
      const prepared = this.recognition.revise(current.id, current.version, draft);
      await this.sendAcademic(prepared.operationId, prepared, {
        fields: {
          id: current.id, journeyId: journey.id, obligationId: current.obligationId,
          reason: draft.reason,
        },
        version: current.version + 1,
        published: {
          manualFinal: draft.manualFinal ?? current.manualFinal,
          destinationCeiling: current.destinationCeiling,
          ...(typeof draft.finalAttendancePercent === 'string' ? {
            finalAttendancePercent: draft.finalAttendancePercent,
          } : {}),
        },
        absent: draft.finalAttendancePercent === null ? ['finalAttendancePercent'] : [],
        receiptTargets: [journey.id, current.obligationId, current.id],
      }, journey.id);
      return;
    }

    const attempt = this.currentAttempt();
    if (!attempt || attempt.journeyId !== journey.id || this.currentOffering()?.state !== 'open')
      return;
    this.entryScoreForm.markAllAsTouched();
    const versions = this.entryCoveredEvaluations()
      .filter((row) => row.applicationStatus === 'applied' && !!row.assessedOn &&
        row.assessedOn < attempt.participationFrom && Number.isSafeInteger(row.version) && row.version > 0)
      .map(({ id, version }) => ({ resourceId: id, version }));
    const draft = entryScoreWrite(this.entryScoreForm, attempt.coveredEvaluationIds, versions);
    if (!draft)
      return this.academicMessage.set('Confira a nota, o máximo e as avaliações anteriores aplicadas.');
    const prepared = this.recognition.confirmEntry(attempt.id, attempt.version, draft);
    await this.sendAcademic(prepared.operationId, prepared, {
      fields: { attemptId: attempt.id, score: draft.score, maximum: draft.maximum, reason: draft.reason },
      responseVersion: attempt.version + 1,
      receiptTargets: [attempt.id],
    }, journey.id);
  }

  private async createJourneyAttempt(
    journey: AcademicJourney,
    candidate: JourneyOfferingLesson,
    offering: Offering,
    participation: Participation,
  ) {
    const obligation = this.obligations().find((row) => row.subjectId === candidate.subjectId);
    if (!obligation || offering.state !== 'open' || offering.id !== candidate.offeringId)
      return this.academicMessage.set('A opção deixou de estar disponível neste percurso.');
    await this.sendAcademic(
      'createAcademicAttempt',
      this.participation.createAttempt({
        ...participation,
        journeyId: journey.id,
        journeyVersion: journey.version,
        offeringId: offering.id,
        offeringVersion: offering.version,
        lessonId: candidate.lessonId,
        lessonVersion: candidate.lessonVersion,
        obligationId: obligation.id,
      }),
      this.attemptResult(journey, candidate, obligation.id),
      journey.id,
    );
  }

  private attemptResult(
    journey: AcademicJourney,
    candidate: Pick<JourneyOfferingLesson, 'offeringId' | 'lessonId'>,
    obligationId?: string,
  ): ExpectedAcademicResult {
    return {
      fields: {
        journeyId: journey.id,
        studentId: journey.studentId,
        offeringId: candidate.offeringId,
        lessonId: candidate.lessonId,
        state: 'active',
        ...(obligationId ? { obligationId } : {}),
      },
      version: 1,
    };
  }

  private async sendAcademic(
    operationId: string,
    prepared: {
      command: AcademicCommand;
      response: Observable<HttpResponse<{ data: AcademicResult; meta: { version: number } }>>;
    },
    expected: ExpectedAcademicResult,
    journeyId?: string,
  ) {
    const p = {
      command: prepared.command,
      operationId,
      journeyId,
      expected,
      restoreDraft: this.captureAcademicEditor(),
    };
    const generation = this.generation;
    this.academicPending.set(p);
    this.academicBusy.set(true);
    this.academicMessage.set('Salvando…');
    let received = false;
    try {
      const response = await firstValueFrom(prepared.response);
      received = true;
      if (generation !== this.generation) return;
      const version = expected.responseVersion ?? expected.version;
      const etag = response.headers.get('ETag');
      const expectedEtag = '"' + version + '"';
      const invalidConfirmation = expected.receiptTargets
        ? etag !== expectedEtag || !prepared.command.receiptId
        : etag !== null && etag !== expectedEtag;
      if (
        response.status !== (prepared.command.method === 'POST' ? 201 : 200) ||
        !response.body || version === undefined || response.body.meta?.version !== version ||
        invalidConfirmation
      )
        throw new Error('Resposta sem confirmação válida.');
      await this.confirmAcademicWrite(p, response.body.data);
    } catch (error) {
      if (generation !== this.generation) return;
      const status = received ? 0 : this.status(error);
      const operationPending = error instanceof ApiError && error.envelope.body.code === 'OPERATION_PENDING';
      if (!status || status >= 500 || operationPending) {
        this.academicMessage.set('Resultado desconhecido. Consulte o recibo para confirmar.');
      } else {
        this.academicPending.set(null);
        if (!this.academicEditor() && p.restoreDraft && status !== 401 && status !== 403) {
          this.recoveredDraft.set({
            journeyId: p.journeyId,
            restore: () => {
              p.restoreDraft!();
              this.academicReview.set(status === 404 || status === 409);
            },
          });
        }
        this.handleAcademicError(error);
      }
    } finally {
      if (generation === this.generation) this.academicBusy.set(false);
    }
  }

  async checkAcademicReceipt() {
    const p = this.academicPending(),
      generation = this.generation;
    if (!p || this.academicBusy()) return;
    this.academicBusy.set(true);
    try {
      const receipt = await firstValueFrom(
        this.receipts.lookup<AcademicResult>(p.command),
      );
      if (generation !== this.generation) return;
      if (
        receipt.operationId !== p.operationId ||
        (p.expected.receiptTargets && (
          !receipt.resourceIds.includes(receipt.result.id) ||
          p.expected.receiptTargets.some((id) => !receipt.resourceIds.includes(id))
        ))
      ) throw new Error('Recibo incompatível.');
      await this.confirmAcademicWrite(p, receipt.result);
    } catch (error) {
      if (generation !== this.generation) return;
      if (this.status(error) === 401 || this.status(error) === 403) this.handleAcademicError(error);
      else this.academicMessage.set('O recibo ainda não confirmou a operação. Consulte novamente.');
    } finally {
      if (generation === this.generation) this.academicBusy.set(false);
    }
  }

  private async confirmAcademicWrite(p: AcademicPending, result?: AcademicResult) {
    if (
      typeof result?.id !== 'string' ||
      !result.id ||
      !Number.isSafeInteger(result.version) ||
      result.version < 1 ||
      (p.expected.version !== undefined && result.version !== p.expected.version) ||
      Object.entries(p.expected.fields).some(([field, value]) => result[field] !== value) ||
      Object.entries(p.expected.published ?? {}).some(([field, value]) => {
        const returned = result[field];
        return typeof returned !== 'string' ||
          academicDecimalCents(returned) !== academicDecimalCents(value);
      }) ||
      p.expected.absent?.some((field) => result[field] !== undefined)
    )
      throw new Error('Resposta sem confirmação válida.');
    const generation = this.generation;
    const id = p.journeyId ?? result.id;
    const reloadRecognitions = this.recognitionPage() !== null &&
      ['recognizeFullAcademicStudy', 'reviseAcademicRecognition'].includes(p.operationId);
    this.academicPending.set(null);
    this.academicBusy.set(false);
    this.academicSucceeded.set(this.academicEditor() !== null);
    await this.loadJourneys();
    if (generation !== this.generation) return;
    await this.selectJourney(id);
    if (generation === this.generation && reloadRecognitions && this.journey()?.id === id)
      await this.loadRecognitions();
    if (generation === this.generation && !this.academicMessage())
      this.academicMessage.set('Operação confirmada.');
  }

  private handleAcademicError(error: unknown) {
    const status = this.status(error);
    if (status === 401 || status === 403) {
      this.clearAcademic();
      this.academicMessage.set('A operação não está autorizada no contexto atual.');
    } else {
      if (status === 409 && this.academicEditor()) this.academicReview.set(true);
      this.academicMessage.set(
        status === 409
          ? 'Os dados mudaram. Consulte a situação vigente antes de enviar novamente.'
          : this.errorText(error),
      );
    }
  }

  async refreshAcademicEditor() {
    const mode = this.academicEditor(),
      journey = this.journey();
    if (!mode || !this.manager() || this.academicBusy() || this.academicPending()) return;
    const epoch = ++this.academicEpoch,
      generation = this.generation;
    this.academicBusy.set(true);
    try {
      if (journey && mode !== 'ingresso') {
        const { data } = await firstValueFrom(this.api.journey(journey.id));
        if (!this.academicCurrent(generation, epoch)) return;
        if (data.status !== 'ongoing' && mode !== 'revisao-reconhecimento' && mode !== 'nota-entrada')
          throw new Error('O percurso permanece no histórico.');
        this.journey.set(data);
        if (mode === 'reconhecimento') {
          const obligations = await firstValueFrom(this.api.obligations(data.id));
          if (!this.academicCurrent(generation, epoch)) return;
          this.obligations.set(obligations);
        } else if (mode === 'revisao-reconhecimento') {
          const selected = this.recognitionDetail();
          if (!selected) return;
          const current = await firstValueFrom(this.recognition.get(selected.id));
          if (!this.academicCurrent(generation, epoch)) return;
          if (current.data.id !== selected.id || current.data.journeyId !== data.id ||
              current.data.version !== current.meta.version)
            throw new Error('Reconhecimento fora do percurso selecionado.');
          const draft = this.recognitionRevisionForm.getRawValue();
          const changes = recognitionRevisionWrite(this.recognitionRevisionForm, selected);
          const baseline = {
            manualFinal: current.data.manualFinal,
            finalAttendancePercent: current.data.finalAttendancePercent ?? '',
            reason: '',
          };
          this.recognitionRevisionForm.setValue({
            manualFinal: changes?.manualFinal === undefined ? baseline.manualFinal : draft.manualFinal,
            finalAttendancePercent: changes?.finalAttendancePercent === undefined
              ? baseline.finalAttendancePercent
              : draft.finalAttendancePercent,
            reason: draft.reason,
          });
          this.academicBaseline = normalizedRevisionDraft(baseline);
          this.academicDraft.captureBaseline(this.academicBaseline);
          this.recognitionDetail.set(current.data);
          this.recognitionRevisions.set(null);
        } else if (mode === 'nota-entrada') {
          const selected = this.currentAttempt();
          if (!selected) return;
          const current = await this.entryReferences(selected);
          if (!this.academicCurrent(generation, epoch)) return;
          this.publishEntryReferences(current);
        } else if (mode === 'inclusao') {
          const current = await firstValueFrom(
            forkJoin({
              structure: this.academic.structure(data.curriculumId),
              journeys: this.api.journeys(),
            }),
          );
          if (!this.academicCurrent(generation, epoch)) return;
          this.currentStructure.set(current.structure.data);
          this.journeys.set(current.journeys);
        } else if (mode === 'participacao' || mode === 'matricula') {
          const candidate = this.currentCandidate(),
            attempt = this.currentAttempt();
          const offeringId = candidate?.offeringId ?? attempt?.offeringId;
          const lessonId = candidate?.lessonId ?? attempt?.lessonId;
          if (!offeringId || !lessonId) return;
          const current = await firstValueFrom(
            forkJoin({
              offering: this.api.offering(offeringId),
              evaluations: this.api.lessonEvaluations(lessonId),
              attempt: attempt ? this.participation.attempt(attempt.id) : of(null),
              lesson: candidate ? this.lessonsApi.get(lessonId) : of(null),
            }),
          );
          if (!this.academicCurrent(generation, epoch)) return;
          if (current.offering.data.state !== 'open' || current.attempt?.data.state === 'ended')
            throw new Error('A participação permanece disponível no histórico.');
          this.currentOffering.set(current.offering.data);
          this.participationEvaluations.set(
            current.evaluations.filter((item) => item.state === 'active'),
          );
          if (current.attempt) this.currentAttempt.set(current.attempt.data);
          if (candidate && current.lesson)
            this.currentCandidate.set({ ...candidate, lessonVersion: current.lesson.data.version });
        }
      }
      if (!this.academicCurrent(generation, epoch)) return;
      this.academicReview.set(false);
      this.academicMessage.set('Revise os valores antes de confirmar com os dados vigentes.');
    } catch (error) {
      if (this.academicCurrent(generation, epoch)) this.handleAcademicError(error);
    } finally {
      if (this.academicCurrent(generation, epoch)) this.academicBusy.set(false);
    }
  }

  academicDraftChanged() {
    return !this.academicSucceeded() && this.academicDraft.hasChanges(this.academicDraftValue());
  }

  private captureAcademicEditor() {
    const mode = this.academicEditor();
    if (!mode) return;
    const baseline = this.academicBaseline;
    const candidate = this.currentCandidate(),
      offering = this.currentOffering();
    const attempt = this.currentAttempt(),
      structure = this.currentStructure();
    const evaluations = this.participationEvaluations();
    const journey = this.journeyForm.getRawValue(),
      placement = this.placementForm.getRawValue();
    const additions = this.additionsForm.getRawValue(),
      participation = this.participationForm.getRawValue();
    const reason = this.participationReason.value;
    const recognition = this.recognitionDetail();
    const fullDraft = this.recognitionForm.getRawValue();
    const revisionDraft = this.recognitionRevisionForm.getRawValue();
    const entryDraft = this.entryScoreForm.getRawValue();
    return () => {
      this.currentCandidate.set(candidate);
      this.currentOffering.set(offering);
      this.currentAttempt.set(attempt);
      this.currentStructure.set(structure);
      this.participationEvaluations.set(evaluations);
      this.journeyForm.setValue(journey);
      this.placementForm.setValue(placement);
      this.additionsForm.setValue(additions);
      this.participationForm.setValue(participation);
      this.participationReason.setValue(reason);
      if (mode === 'reconhecimento') {
        const assessments = this.recognitionForm.controls.assessments;
        assessments.clear();
        fullDraft.assessments.forEach(() => assessments.push(externalAssessmentForm()));
        this.recognitionForm.setValue(fullDraft);
      } else if (mode === 'revisao-reconhecimento') {
        this.recognitionDetail.set(recognition);
        this.recognitionRevisionForm.setValue(revisionDraft);
      } else if (mode === 'nota-entrada') {
        this.entryScoreForm.setValue(entryDraft);
      }
      this.academicBaseline = baseline;
      this.academicDraft.captureBaseline(baseline);
      this.academicEditor.set(mode);
    };
  }

  async resumeAcademicDraft() {
    const draft = this.recoveredDraft();
    if (
      !draft ||
      !this.manager() ||
      this.open() ||
      this.academicEditor() ||
      this.academicPending() ||
      this.academicBusy()
    )
      return;
    const generation = this.generation;
    const message = this.academicMessage();
    if (draft.journeyId && this.journey()?.id !== draft.journeyId) {
      await this.selectJourney(draft.journeyId);
      if (generation !== this.generation || this.recoveredDraft() !== draft) return;
      if (this.journey()?.id !== draft.journeyId) {
        this.academicMessage.set('Consulte o percurso original para retomar o rascunho.');
        return;
      }
      this.academicMessage.set(message);
    }
    this.recoveredDraft.set(null);
    draft.restore();
  }

  private academicDraftValue(): DraftValue {
    switch (this.academicEditor()) {
      case 'ingresso':
        return this.journeyForm.getRawValue();
      case 'enquadramento':
        return this.placementForm.getRawValue();
      case 'inclusao':
        return this.additionsForm.getRawValue();
      case 'reconhecimento': {
        const draft = this.recognitionForm.getRawValue();
        return {
          ...draft,
          ...normalizedRevisionDraft(draft),
          source: normalizedSourceDraft(draft.source),
          originResult: draft.originResult.trim(),
          assessments: draft.assessments.map((assessment) => ({
            label: assessment.label.trim(),
            score: normalizedDecimalDraft(assessment.score),
            maximum: normalizedDecimalDraft(assessment.maximum),
          })),
        };
      }
      case 'revisao-reconhecimento':
        return normalizedRevisionDraft(this.recognitionRevisionForm.getRawValue());
      case 'nota-entrada': {
        const draft = this.entryScoreForm.getRawValue();
        return {
          source: normalizedSourceDraft(draft.source),
          score: normalizedDecimalDraft(draft.score),
          maximum: normalizedDecimalDraft(draft.maximum),
          reason: draft.reason.trim(),
        };
      }
      case 'matricula':
      case 'participacao':
        return { ...this.participationForm.getRawValue(), reason: this.participationReason.value };
      default:
        return undefined;
    }
  }

  closeAcademicEditor() {
    // A confirmed write can still be refreshing the list behind the editor.
    if (!this.academicSucceeded()) {
      this.academicEpoch++;
      if (!this.academicPending()) this.academicBusy.set(false);
    }
    this.academicSucceeded.set(false);
    this.academicEditor.set(null);
    this.academicReview.set(false);
    this.academicDraft.clear();
    this.academicBaseline = undefined;
    this.currentCandidate.set(null);
    this.currentOffering.set(null);
    this.currentAttempt.set(null);
    this.currentStructure.set(null);
    this.participationEvaluations.set([]);
    this.journeyForm.reset();
    this.placementForm.reset();
    this.additionsForm.reset();
    this.participationForm.reset();
    this.participationReason.reset();
    this.recognitionForm.controls.assessments.clear();
    this.recognitionForm.reset();
    this.recognitionRevisionForm.reset();
    this.entryScoreForm.reset();
    this.entryScoreHistory.set(null);
  }

  private academicCurrent(generation: number, epoch: number) {
    return generation === this.generation && epoch === this.academicEpoch;
  }
  async load() {
    if (!this.allowed()) return;
    const generation = this.generation,
      version = ++this.loadVersion;
    const observation = this.legacyObservationVersion;
    const request = ++this.latestListRequest;
    this.loading.set(true);
    this.error.set('');
    try {
      const manager = this.manager();
      const data = await firstValueFrom(
        forkJoin({
          schedules: this.api.all(),
          curricula: this.academic.all<Curriculum>('curricula'),
          subjects: this.academic.all<Subject>('subjects'),
          lessons: this.lessonsApi.all(),
          profiles: manager ? this.peopleApi.profiles('student') : of([] as Profile[]),
          members: manager ? this.peopleApi.memberships() : of([] as Membership[]),
        }),
      );
      if (generation !== this.generation || version !== this.loadVersion) return;
      const newerLessons = new Set<string>();
      const schedules = observation === this.legacyObservationVersion ? data.schedules :
        data.schedules.map(row => {
          const current = this.schedules().find(item => item.id === row.id &&
            item.studentId === row.studentId && item.state === row.state &&
            item.version > row.version);
          if (!current) return row;
          current.lessonIds.forEach(id => newerLessons.add(id));
          return current;
        });
      this.schedules.set(schedules);
      this.curricula.set(data.curricula);
      this.subjects.set(data.subjects);
      const listedLessons = new Map(data.lessons.map(row => [row.id, row]));
      for (const row of this.lessons()) {
        if (newerLessons.has(row.id) && (listedLessons.get(row.id)?.version ?? 0) < row.version)
          listedLessons.set(row.id, row);
      }
      this.lessons.set([...listedLessons.values()]);
      this.profiles.set(data.profiles);
      this.members.set(data.members);
      this.reconcileLegacyEnrollment(schedules);
    } catch (e) {
      if (generation === this.generation && request === this.latestListRequest) {
        if (this.status(e) === 401 || this.status(e) === 403) {
          this.forgetLegacyEnrollment(this.pending());
          this.clear();
          this.error.set(this.errorText(e));
        } else if (version === this.loadVersion) {
          this.error.set(this.errorText(e));
        }
      }
    } finally {
      if (generation === this.generation && version === this.loadVersion) this.loading.set(false);
    }
  }
  curriculum(id: string) {
    return this.curricula().find((x) => x.id === id);
  }
  journeyLesson(id: string) {
    return this.student() ? this.journeyLessons().find(row => row.id === id) : this.lesson(id);
  }

  lesson(id: string) {
    return this.lessons().find((x) => x.id === id);
  }
  subject(id: string) {
    return this.subjects().find((x) => x.id === id)?.name || id;
  }
  displayName(reference: DisplayReference | undefined) {
    return reference?.displayName || 'Nome indisponível';
  }
  name(id: string) {
    const schedule =
      this.record?.studentId === id
        ? this.record
        : this.schedules().find((x) => x.studentId === id);
    return this.displayName(
      schedule ? schedule.student : this.profiles().find((x) => x.id === id)?.person,
    );
  }
  students() {
    return this.profiles().filter(
      (p) =>
        p.state === 'active' &&
        this.members().some(
          (m) => m.personId === p.personId && m.role === 'student' && m.state === 'active',
        ),
    );
  }
  availableCurricula() {
    return this.curricula().filter(
      (x) => x.state === 'active' || x.id === this.record?.curriculumId,
    );
  }
  compositionLessons() {
    const curriculum = this.curriculum(
      this.mode === 'create'
        ? this.form.controls.curriculumId.value
        : this.record?.curriculumId || '',
    );
    return this.lessons().filter(
      (x) => x.state === 'active' && curriculum?.subjectIds.includes(x.subjectId),
    );
  }
  toggle(id: string, checked: boolean) {
    if (this.locked() || !this.manager() || !this.compositionLessons().some((x) => x.id === id))
      return;
    this.form.controls.lessonIds.setValue(
      checked
        ? [...new Set([...(this.form.controls.lessonIds.value || []), id])]
        : this.form.controls.lessonIds.value.filter((x) => x !== id),
    );
  }
  async begin(mode: Mode, record: Schedule | null = null) {
    if (
      this.pending() ||
      this.loading() ||
      (mode === 'enroll' ? !this.student() : !this.manager()) ||
      (record && record.state !== 'active')
    )
      return;
    const generation = this.generation,
      modal = ++this.modalVersion;
    this.catalogError.set(false);
    this.mode = mode;
    this.record = null;
    this.openingGrade = mode === 'enroll' ? record : null;
    this.form.reset();
    this.message.set('');
    this.state.set('ready');
    this.options.set([]);
    this.period.set(null);
    this.cursors = [undefined];
    this.pageIndex.set(0);
    this.next.set(null);
    this.localDraft.captureBaseline(this.draftValue());
    this.open.set(true);
    if (!record) return;
    this.modalLoading.set(true);
    try {
      const response = await firstValueFrom(this.api.get(record.id));
      if (generation !== this.generation || modal !== this.modalVersion) return;
      if (!this.valid(response?.data, record.id) ||
        (mode === 'enroll' && !this.isCurrentLegacyGrade(response, record)))
        throw new Error('Consulta sem grade válida.');
      this.record = response.data;
      this.fill(response.data);
      this.localDraft.captureBaseline(this.draftValue());
      if (mode === 'enroll') await this.catalog(0);
    } catch (e) {
      if (generation === this.generation && modal === this.modalVersion) {
        if (this.rejectAuthority(e, true, record?.id)) return;
        this.state.set('conflict');
        this.say(this.errorText(e));
      }
    } finally {
      if (generation === this.generation && modal === this.modalVersion)
        this.modalLoading.set(false);
    }
  }
  hasDraftChanges(): boolean {
    return this.state() !== 'success' && this.localDraft.hasChanges(this.draftValue());
  }

  private draftValue(): DraftValue {
    if (this.mode === 'edit') return this.form.controls.curriculumId.value;
    if (this.mode !== 'create') return undefined;
    const value = this.form.getRawValue();
    return { ...value, lessonIds: [...value.lessonIds].sort() };
  }

  private fill(record: Schedule): void {
    this.form.reset(
      {
        studentId: record.studentId,
        curriculumId: record.curriculumId,
        lessonIds: [...record.lessonIds],
      },
      { emitEvent: false },
    );
  }

  async catalog(index: number) {
    if (!this.record || !this.student() || !this.open()) return false;
    const generation = this.generation,
      modal = this.modalVersion,
      request = ++this.catalogVersion,
      id = this.record.id;
    const cursors = this.cursors;
    const current = () => generation === this.generation && modal === this.modalVersion &&
      request === this.catalogVersion;
    this.modalLoading.set(true);
    this.catalogError.set(false);
    try {
      let target = index;
      let page = await firstValueFrom(this.api.eligible(id, cursors[target]));
      while (current() && !page.data.length && target > 0) {
        target--;
        page = await firstValueFrom(this.api.eligible(id, cursors[target]));
      }
      if (!current()) return false;
      this.options.set(page.data);
      this.period.set(page.period);
      this.next.set(page.page.next);
      this.pageIndex.set(target);
      this.cursors = cursors.slice(0, target + 1);
      if (page.page.next) this.cursors[target + 1] = page.page.next;
      if (this.state() === 'success' && this.mode === 'enroll' && this.messageTone() === 'error') {
        this.say('Matrícula confirmada. Aulas disponíveis atualizadas.', 'success');
      }
      return true;
    } catch (e) {
      if (current()) {
        if (this.rejectAuthority(e, true)) return false;
        this.options.set([]);
        this.next.set(null);
        this.catalogError.set(true);
        this.say('Não foi possível consultar as aulas. ' + this.errorText(e), 'error');
      }
      return false;
    } finally {
      if (current()) this.modalLoading.set(false);
    }
  }
  async page(delta: number) {
    if (!this.canPageLegacy() || !(delta < 0 ? this.pageIndex() > 0 : this.next())) return;
    const updated = await this.catalog(this.pageIndex() + delta);
    if (this.observedAbsentLesson() && this.pending()) this.updateLegacyRetry(updated);
  }
  async submit() {
    this.form.markAllAsTouched();
    if (!this.manager() || this.locked()) return;
    if (this.form.invalid) {
      this.say('Selecione o aluno e o currículo para continuar.', 'error');
      return;
    }
    if (!this.form.controls.studentId.value || !this.form.controls.curriculumId.value) return;
    if (
      this.mode === 'create' &&
      !this.students().some((x) => x.id === this.form.controls.studentId.value)
    )
      return;
    if (!this.availableCurricula().some((x) => x.id === this.form.controls.curriculumId.value))
      return;
    if (
      this.mode === 'edit' &&
      this.form.controls.curriculumId.value === this.record?.curriculumId
    ) {
      this.say('Nenhuma alteração.');
      return;
    }
    await this.write({
      mode: this.mode,
      record: this.record,
      body: {
        ...this.form.getRawValue(),
        lessonIds: [...(this.form.controls.lessonIds.value || [])],
      },
      key: crypto.randomUUID(),
    });
  }
  async enroll(lesson: EligibleLesson) {
    if (
      !this.student() ||
      this.locked() ||
      !this.record ||
      (this.pending()?.target === lesson.id) ||
      !this.options().some((x) => x.id === lesson.id)
    )
      return;
    await this.write({
      mode: 'enroll',
      record: this.record,
      body: blank(),
      key: '',
      target: lesson.id,
      add: true,
    });
  }
  async relation(id: string, add: boolean) {
    if (
      !this.manager() ||
      this.locked() ||
      !this.record ||
      (add && !this.compositionLessons().some((x) => x.id === id))
    )
      return;
    await this.write({
      mode: 'compose',
      record: this.record,
      body: blank(),
      key: '',
      target: id,
      add,
    });
  }
  async deactivate() {
    if (!this.manager() || this.locked() || !this.record) return;
    await this.write({ mode: 'deactivate', record: this.record, body: blank(), key: '' });
  }
  private rememberLegacyEnrollment(pending: Pending): void {
    if (pending.mode !== 'enroll' || !pending.record || !pending.target) return;
    const key = this.recoveryKey(pending.record);
    if (key) this.recovery.legacy.set(key, { target: pending.target, acknowledged: !!pending.acknowledged });
  }

  private forgetLegacyEnrollment(pending: Pending | null): void {
    if (pending?.mode !== 'enroll' || !pending.record) return;
    const key = this.recoveryKey(pending.record);
    if (key) this.recovery.legacy.delete(key);
  }

  private reconcileLegacyEnrollment(schedules: Schedule[]): void {
    const pending = this.pending();
    const original = pending?.mode === 'enroll' ? pending.record :
      this.mode === 'enroll' && this.open() ? this.record ?? this.openingGrade : null;
    if (original && !schedules.some(row => row.id === original.id &&
      row.studentId === original.studentId && row.state === 'active')) {
      this.forgetLegacyEnrollment(pending);
      this.pending.set(null);
      this.canStopTracking.set(false);
      this.close();
      this.error.set('A grade não está disponível no contexto atual.');
      return;
    }
    if (!this.student() || this.pending() || this.open()) return;
    for (const record of schedules) {
      const key = this.recoveryKey(record);
      const stored = key && this.recovery.legacy.get(key);
      if (!stored || record.state !== 'active') continue;
      this.mode = 'enroll';
      this.pending.set({ mode: 'enroll', record, body: blank(), key: '', add: true, ...stored });
      this.state.set('unknown');
      this.say(stored.acknowledged
        ? 'Matrícula confirmada. Consulte a situação atual da grade.'
        : 'Resultado desconhecido. Consulte a situação vigente antes de repetir.');
      return;
    }
  }

  private async write(p: Pending) {
    this.canStopTracking.set(false);
    this.observedAbsentLesson.set(null);
    p = { ...p, acknowledged: false };
    let active = p;
    const generation = this.generation,
      modal = this.modalVersion;
    this.pending.set(p);
    this.rememberLegacyEnrollment(p);
    this.state.set('saving');
    this.say('Salvando…');
    let confirmed = false;
    try {
      if (p.mode === 'create' || p.mode === 'edit') {
        const result = await firstValueFrom(
          p.mode === 'create'
            ? this.api.create(p.body, p.key)
            : this.api.patch(p.record!.id, p.body.curriculumId, p.record!.version),
        );
        confirmed = true;
        if (!this.valid(result?.data, p.record?.id))
          throw new Error('Resposta sem confirmação válida.');
        p = { ...p, createdId: result.data.id };
      } else if (p.mode === 'deactivate') {
        await firstValueFrom(this.api.deactivate(p.record!.id, p.record!.version));
        confirmed = true;
      } else {
        await firstValueFrom(this.api.lesson(p.record!.id, p.target!, p.add!, p.record!.version));
        confirmed = true;
      }
      if (generation !== this.generation || this.pending() !== active) return;
      p = { ...p, acknowledged: true };
      active = p;
      this.pending.set(p);
      this.rememberLegacyEnrollment(p);
      await this.confirm(p, generation, modal);
    } catch (e) {
      if (generation !== this.generation || this.pending() !== active) return;
      if (this.rejectAuthority(e, confirmed)) return;
      const status = confirmed ? 0 : this.status(e);
      if (p.mode === 'enroll' && p.acknowledged) {
        this.state.set('unknown');
        this.say('Matrícula confirmada. Atualização da grade pendente.');
      } else if (status === 409) {
        this.state.set('conflict');
        this.say('Conflito. Consulte a situação vigente antes de repetir.');
      } else if (!status || status >= 500 || (status >= 200 && status < 300)) {
        this.state.set('unknown');
        this.say('Resultado desconhecido. Consulte a situação vigente antes de repetir.');
      } else if (status === 404) {
        this.state.set('conflict');
        this.say('Operação recusada. Consulte a situação vigente antes de continuar.');
      } else {
        this.forgetLegacyEnrollment(p);
        this.pending.set(null);
        this.state.set('ready');
        this.say('Operação recusada. ' + this.errorText(e));
      }
    }
  }
  private async readLegacyParticipation(p: Pending, current: Schedule): Promise<Lesson | null> {
    try {
      const lesson = await firstValueFrom(this.lessonsApi.get(p.target!));
      if (!lesson?.data || lesson.data.id !== p.target || !Array.isArray(lesson.data.studentIds))
        throw new Error('Consulta da participação inválida.');
      return lesson.data.studentIds.includes(current.studentId) ? lesson.data : null;
    } catch (error) {
      // A safe detail 404 leaves participation unknown across both recovery paths.
      if (this.status(error) === 404) return null;
      throw error;
    }
  }

  private async satisfied(p: Pending, current: Schedule): Promise<boolean> {
    if (p.mode === 'compose') return current.lessonIds.includes(p.target!) === p.add;
    if (p.mode === 'deactivate') return current.state === 'inactive';
    if (p.mode === 'edit') return current.curriculumId === p.body.curriculumId;
    return (
      current.studentId === p.body.studentId &&
      current.curriculumId === p.body.curriculumId &&
      current.lessonIds.length === (p.body.lessonIds || []).length &&
      (p.body.lessonIds || []).every((x) => current.lessonIds.includes(x))
    );
  }
  private async confirm(p: Pending, generation: number, modal: number) {
    const result = await firstValueFrom(this.api.get(p.createdId || p.record!.id));
    if (generation !== this.generation || this.pending() !== p) return;
    if (
      !this.valid(result?.data, p.createdId || p.record?.id) ||
      (p.mode === 'enroll' && !this.isCurrentLegacyGrade(result, p.record!))
    )
      throw new Error('A consulta não confirmou a operação.');
    if (p.mode === 'enroll') {
      const lesson = await this.readLegacyParticipation(p, result.data);
      if (generation !== this.generation || this.pending() !== p) return;
      await this.finishLegacyObservation(p, result.data, lesson, generation, modal);
      return;
    }
    if (!(await this.satisfied(p, result.data))) {
      throw new Error('A consulta não confirmou a operação.');
    }
    if (generation !== this.generation || this.pending() !== p) return;
    this.success(result.data, modal);
    await this.load();
  }
  private success(record: Schedule, modal: number): void {
    this.forgetLegacyEnrollment(this.pending());
    this.pending.set(null);
    if (this.open() && modal === this.modalVersion) {
      this.record = record;
      this.fill(record);
      this.localDraft.captureBaseline(this.draftValue());
    }
    this.state.set('success');
    this.say(
      'Operação confirmada. ' +
        (this.mode === 'enroll'
          ? 'Matrícula efetivada; você pode escolher outra aula ou fechar.'
          : 'Feche esta janela para continuar.'),
    );
  }
  private reportUnconfirmedObservation(): void {
    this.canStopTracking.set(true);
    this.state.set('unknown');
    this.say(
      'A consulta encontrou a situação esperada. O resultado do pedido segue sem confirmação.',
      'info',
    );
  }

  async check() {
    const p = this.pending();
    if (
      !p ||
      !['unknown', 'conflict', 'verified'].includes(this.state()) ||
      !(p.mode === 'enroll' ? this.student() : this.manager())
    )
      return;
    const generation = this.generation,
      modal = this.modalVersion;
    this.canStopTracking.set(false);
    this.observedAbsentLesson.set(null);
    this.state.set('checking');
    this.say('Consultando a situação vigente…');
    try {
      if (p.mode === 'create' && !p.createdId) {
        // Multiple schedules per student are permitted: matching rows do not identify this creation.
        await firstValueFrom(this.api.all());
        if (generation !== this.generation) return;
        this.state.set('verified');
        this.say('Consulta concluída. Retome com a mesma chave para recuperar a criação.');
        return;
      }
      const result = await firstValueFrom(this.api.get(p.createdId || p.record!.id));
      if (generation !== this.generation || this.pending() !== p) return;
      if (!this.valid(result?.data, p.createdId || p.record?.id) ||
        (p.mode === 'enroll' && !this.isCurrentLegacyGrade(result, p.record!)))
        throw new Error('Consulta sem grade válida.');
      if (p.mode === 'enroll') {
        const lesson = await this.readLegacyParticipation(p, result.data);
        if (generation !== this.generation || this.pending() !== p) return;
        await this.finishLegacyObservation(p, result.data, lesson, generation, modal);
        return;
      }
      const applied = await this.satisfied(p, result.data);
      if (generation !== this.generation || this.pending() !== p) return;
      if (applied) {
        if (p.acknowledged) this.success(result.data, modal);
        else this.reportUnconfirmedObservation();
      } else {
        this.pending.set({ ...p, record: result.data });
        if (this.open() && modal === this.modalVersion) this.record = result.data;
        this.state.set('verified');
        this.say(
          'Consulta concluída. Operação sem confirmação; revise e confirme sobre a versão atual.',
        );
      }
      await this.load();
    } catch (e) {
      if (generation === this.generation && this.pending() === p) {
        if (this.rejectAuthority(e, p.mode !== 'create' || !!p.createdId)) return;
        this.state.set('unknown');
        this.say(p.mode === 'enroll' && p.acknowledged
          ? 'Matrícula confirmada. Atualização da grade pendente. ' + this.errorText(e)
          : 'A consulta falhou. Resultado continua desconhecido. ' + this.errorText(e));
      }
    }
  }
  private async finishLegacyObservation(
    pending: Pending,
    current: Schedule,
    lesson: Lesson | null,
    generation: number,
    modal: number,
  ) {
    const present = current.lessonIds.includes(pending.target!);
    const applied = !!lesson;
    this.legacyObservationVersion++;
    this.lessons.update(rows => [
      ...rows.filter(row => row.id !== pending.target),
      ...(lesson ? [lesson] : []),
    ]);
    const observed = { ...pending, record: current };
    this.pending.set(observed);
    this.schedules.update((rows) => rows.map((row) => row.id === current.id ? current : row));
    const sameModal = this.open() && modal === this.modalVersion;
    if (sameModal) this.record = current;
    if (present && applied && pending.acknowledged) {
      this.success(current, modal);
      if (sameModal && !await this.catalog(this.pageIndex()) &&
        generation === this.generation && modal === this.modalVersion) {
        this.say('Matrícula confirmada. Não foi possível consultar as aulas disponíveis.', 'error');
      }
      return;
    }
    const catalogUpdated = sameModal && await this.catalog(this.pageIndex());
    if (generation !== this.generation || this.pending() !== observed) return;
    if (!catalogUpdated || modal !== this.modalVersion) {
      this.state.set('unknown');
      const prefix = pending.acknowledged ? 'Matrícula confirmada. ' : 'Consulta pendente. ';
      this.say(prefix + 'Não foi possível atualizar as aulas disponíveis.');
      return;
    }
    if (present) {
      this.options.update((rows) => rows.filter((row) => row.id !== pending.target));
      this.canStopTracking.set(true);
      this.state.set('unknown');
      if (pending.acknowledged) {
        this.say('Matrícula confirmada. A aula permanece na grade e a participação atual segue sem confirmação.', 'info');
      } else {
        this.say(applied
          ? 'Matrícula vigente. O resultado do pedido segue sem confirmação.'
          : 'A aula permanece na grade. A participação atual e o envio seguem sem confirmação.', 'info');
      }
      return;
    }
    this.observedAbsentLesson.set(pending.target!);
    this.updateLegacyRetry(true);
  }

  private updateLegacyRetry(updated: boolean) {
    const target = this.observedAbsentLesson();
    const prefix = this.pending()?.acknowledged ? 'Matrícula confirmada. ' : '';
    if (!updated) {
      this.state.set('unknown');
      this.say(prefix + 'Consulta pendente. Não foi possível atualizar as aulas disponíveis.');
    } else if (this.options().some((row) => row.id === target)) {
      this.state.set('verified');
      this.say(prefix + 'A aula está disponível na grade atual. Revise e confirme um novo pedido.');
    } else {
      this.state.set('unknown');
      this.say(prefix + 'A aula está ausente da grade e não consta nesta página de opções.');
    }
  }

  async review() {
    const p = this.pending();
    if (!p || this.state() !== 'verified') return;
    if (p.mode === 'enroll' && (!this.open() || this.modalLoading() || !this.student() ||
      !this.options().some((row) => row.id === p.target))) return;
    if (
      p.mode === 'create' ||
      p.mode === 'enroll' ||
      p.mode === 'compose' ||
      p.mode === 'deactivate'
    ) {
      await this.write(p);
      return;
    }
    if (!p.record) return;
    this.record = p.record;
    this.fill(p.record);
    this.localDraft.captureBaseline(this.draftValue());
    this.form.controls.curriculumId.setValue(p.body.curriculumId);
    this.pending.set(null);
    this.state.set('ready');
    this.say('', 'info');
  }
  resume() {
    const p = this.pending();
    if (!p || !this.canResumePending()) return;
    this.record = p.record;
    if (p.record) this.fill(p.record);
    this.localDraft.captureBaseline(this.draftValue());
    if (p.mode === 'create') {
      this.form.setValue(
        {
          studentId: p.body.studentId,
          curriculumId: p.body.curriculumId,
          lessonIds: [...(p.body.lessonIds ?? [])],
        },
        { emitEvent: false },
      );
    } else if (p.mode === 'edit') {
      this.form.controls.curriculumId.setValue(p.body.curriculumId);
    }
    this.open.set(true);
    if (p.mode === 'enroll' && this.state() === 'verified') void this.check();
  }
  close() {
    this.open.set(false);
    this.modalVersion++;
    this.catalogVersion++;
    this.modalLoading.set(false);
    this.localDraft.clear();
    this.record = null;
    this.openingGrade = null;
    this.form.reset();
    this.options.set([]);
    this.period.set(null);
    this.observedAbsentLesson.set(null);
    if (this.mode === 'enroll' && this.canStopTracking()) {
      this.forgetLegacyEnrollment(this.pending());
      this.pending.set(null);
      this.canStopTracking.set(false);
    }
    if (!this.pending()) {
      this.message.set('');
      this.state.set('ready');
    }
  }
  private say(message: string, tone?: 'info' | 'success' | 'error') {
    this.message.set(message);
    this.messageTone.set(
      tone ??
        (this.state() === 'success'
          ? 'success'
          : ['ready', 'unknown', 'conflict'].includes(this.state())
            ? 'error'
            : 'info'),
    );
  }
  private valid(data: Schedule | undefined, id?: string): data is Schedule {
    return (
      !!data &&
      (!id || data.id === id) &&
      !!data.id &&
      !!data.studentId &&
      !!data.curriculumId &&
      Array.isArray(data.lessonIds) &&
      Number.isInteger(data.version) &&
      data.version > 0
    );
  }
  private isCurrentLegacyGrade(response: Envelope<Schedule>, expected: Schedule): boolean {
    return response.data.studentId === expected.studentId &&
      response.data.state === 'active' && response.data.version === response.meta?.version;
  }

  stopTracking(): void {
    if (!this.canStopTracking() || this.state() !== 'unknown') return;
    this.forgetLegacyEnrollment(this.pending());
    this.pending.set(null);
    this.canStopTracking.set(false);
    this.close();
  }

  private rejectAuthority(error: unknown, readingResource = false, target?: string): boolean {
    const status = this.status(error);
    if (status !== 401 && status !== 403 && (status !== 404 || !readingResource)) return false;
    const id = target ?? this.record?.id ?? this.pending()?.record?.id;
    this.loadVersion++;
    this.loading.set(false);
    if (status === 401) {
      this.clear();
    } else {
      if (id) this.schedules.update((rows) => rows.filter((row) => row.id !== id));
      this.forgetLegacyEnrollment(this.pending());
      this.pending.set(null);
      this.canStopTracking.set(false);
      this.close();
    }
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
