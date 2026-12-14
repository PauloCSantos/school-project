import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { FormControl } from '@angular/forms';
import { HttpResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, firstValueFrom, forkJoin, of, Observable, throwError } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import {
  AcademicCommand,
  AcademicOperationReceipts,
} from '../../core/services/academic-operation-receipts.service';
import {
  AcademicParticipationApi,
  type AcademicAttempt,
} from '../../core/services/academic-participation-api.service';
import { DraftCloseState, DraftValue } from '../../shared/ui/record-modal/draft-close.state';
import { AcademicApi, Curriculum, Offering, Subject } from '../academic-structure';
import { PeopleApi, Profile, Membership, DisplayReference } from '../users';
import {
  Lesson,
  Envelope,
  LessonWrite,
  LessonPatch,
  MeetingWrite,
  LessonEvaluation,
  LessonsApi,
  AcademicLessonSchedule,
  MeetingSlot,
} from './lessons-api.service';
import { lessonForm, meetingForm, meetingStart } from './lessons.forms';
export type Mode = 'create' | 'edit' | 'relations' | 'deactivate' | 'routine';
const canonicalId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
type State = 'ready' | 'saving' | 'unknown' | 'checking' | 'conflict' | 'verified' | 'success';
type Pending = {
  mode: Mode | 'student' | 'addMeeting' | 'removeMeeting' | 'endParticipation' | 'replaceSchedule';
  record: Lesson | null;
  body: Partial<LessonWrite>;
  key: string;
  target?: string;
  add?: boolean;
  meeting?: MeetingWrite;
  acknowledged?: boolean;
  confirmedVersion?: number;
  receiptId?: string;
  receiptRequired?: boolean;
  resultId?: string;
  academic?: {
    command: AcademicCommand;
    operationId: string;
    resource: AcademicAttempt | AcademicLessonSchedule;
    confirmed?: AcademicAttempt | AcademicLessonSchedule;
  };
};

/** Owns contextual writes, stale-response guards and explicit recovery. */
@Injectable()
export class LessonsCoordinator {
  readonly api = inject(LessonsApi);
  private readonly router = inject(Router);
  private readonly academic = inject(AcademicApi);
  private readonly participation = inject(AcademicParticipationApi);
  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly peopleApi = inject(PeopleApi);
  readonly auth = inject(AuthService);
  readonly allowed = computed(() =>
    ['master', 'administrator', 'teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly writer = computed(() => this.manager() || this.auth.context()?.role === 'teacher');
  readonly lessons = signal<Lesson[]>([]);
  readonly evaluations = signal<LessonEvaluation[]>([]);
  readonly subjects = signal<Subject[]>([]);
  readonly profiles = signal<Profile[]>([]);
  readonly members = signal<Membership[]>([]);
  readonly loading = signal(false);
  readonly listState = signal<'loading' | 'ready' | 'error' | 'denied'>('loading');
  readonly modalLoading = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly open = signal(false);
  readonly state = signal<State>('ready');
  readonly canStopTracking = signal(false);
  readonly pending = signal<Pending | null>(null);
  readonly offerings = signal<Offering[]>([]);
  readonly offeringsLoaded = signal(false);
  readonly routineLegacy = signal(false);
  private readonly allOfferingsOpen = computed(
    () => this.offeringsLoaded() && this.offerings().every((row) => row.state === 'open'),
  );
  private readonly inRelations = computed(() => this.open() && this.mode === 'relations');
  private readonly legacyLesson = computed(
    () => this.inRelations() && this.offeringsLoaded() && !this.offerings().length,
  );
  readonly legacyParticipation = computed(() => this.manager() && this.legacyLesson());
  readonly canChangeMappedSchedule = computed(
    () =>
      this.inRelations() && this.manager() && this.allOfferingsOpen() && this.offerings().length > 0,
  );
  readonly canChangeOrdinaryMeetings = computed(
    () =>
      this.legacyLesson() ||
      (this.inRelations() && this.auth.context()?.role === 'teacher' && this.allOfferingsOpen()),
  );
  readonly curricula = signal<Curriculum[]>([]);
  readonly selectedOffering = signal('');
  readonly roster = signal<AcademicAttempt[]>([]);
  readonly rosterLoaded = signal(false);
  readonly canShowRoster = computed(() => this.legacyLesson() || this.rosterLoaded());
  readonly loadingRoster = signal(false);
  readonly withdrawal = signal<AcademicAttempt | null>(null);
  readonly slots = signal<MeetingSlot[]>([]);
  readonly slotCursor = signal<string | null>(null);
  readonly canResumePending = computed(
    () => !!this.pending() && this.state() !== 'saving' && this.state() !== 'checking',
  );
  readonly locked = computed(() => this.modalLoading() || this.state() !== 'ready');
  readonly days = [
    { id: 'monday', name: 'Segunda-feira' },
    { id: 'tuesday', name: 'Terça-feira' },
    { id: 'wednesday', name: 'Quarta-feira' },
    { id: 'thursday', name: 'Quinta-feira' },
    { id: 'friday', name: 'Sexta-feira' },
    { id: 'saturday', name: 'Sábado' },
    { id: 'sunday', name: 'Domingo' },
  ];
  mode: Mode = 'create';
  record: Lesson | null = null;
  readonly form = lessonForm();
  readonly meetingForm = meetingForm();
  readonly studentControl = new FormControl('', { nonNullable: true });
  readonly selectedControl = new FormControl<string[]>([], { nonNullable: true });
  readonly meetingsControl = new FormControl<MeetingWrite[]>([], { nonNullable: true });
  get selected(): string[] {
    return this.selectedControl.value;
  }
  set selected(value: string[]) {
    this.selectedControl.setValue(value);
  }
  get meetings(): MeetingWrite[] {
    return this.meetingsControl.value;
  }
  set meetings(value: MeetingWrite[]) {
    this.meetingsControl.setValue(value);
  }
  private readonly draft = new DraftCloseState();
  private generation = 0;
  private loadVersion = 0;
  private modalVersion = 0;
  private operationModal = 0;
  private operationRevision = 0;
  private editBase: Lesson | null = null;
  private detachedFeedback: { state: State; message: string } | null = null;
  private submittedDraft: DraftValue;

  private ownsOperationEditor(): boolean {
    return this.open() && this.modalVersion === this.operationModal;
  }

  operationAvailableHere(): boolean {
    return !this.open() || this.ownsOperationEditor();
  }

  private operationFeedback(state: State, message: string, operation = this.pending()): void {
    if (!this.ownsOperationEditor() && operation?.record)
      message = operation.record.name + ' · ' + operation.record.id + ' — ' + message;
    if (this.open() && !this.ownsOperationEditor()) {
      this.detachedFeedback = { state, message };
    } else {
      this.state.set(state);
      this.message.set(message);
    }
  }

  canEditWhileRecovering(id: string): boolean {
    const pending = this.pending();
    return !pending || pending.mode === 'create' ||
      (pending.mode === 'edit' && pending.record?.id !== id);
  }

  editorFieldsLocked(): boolean {
    return this.modalLoading() || this.state() === 'success' ||
      (this.state() !== 'ready' && !this.ownsOperationEditor());
  }
  constructor() {
    const destroy = inject(DestroyRef);
    destroy.onDestroy(() => this.generation++);
    this.form.valueChanges.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      if (this.state() === 'ready' && this.message().startsWith('Operação confirmada.')) this.message.set('');
    });
    this.auth.contextChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      this.generation++;
      this.loadVersion++;
      this.modalVersion++;
      this.lessons.set([]);
      this.evaluations.set([]);
      this.subjects.set([]);
      this.profiles.set([]);
      this.members.set([]);
      this.draft.clear();
      this.open.set(false);
      this.detachedFeedback = null;
      this.pending.set(null);
      this.canStopTracking.set(false);
      this.record = null;
      this.form.reset();
      this.selected = [];
      this.meetings = [];
      this.meetingForm.reset();
      this.studentControl.reset();
      this.clearAcademicSelection();
      this.state.set('ready');
      this.message.set('');
      this.error.set('');
      this.loading.set(false);
      this.listState.set('denied');
      this.modalLoading.set(false);
    });
  }
  private clearAcademicSelection() {
    this.offeringsLoaded.set(false);
    this.routineLegacy.set(false);
    this.offerings.set([]);
    this.curricula.set([]);
    this.selectedOffering.set('');
    this.roster.set([]);
    this.rosterLoaded.set(false);
    this.loadingRoster.set(false);
    this.withdrawal.set(null);
    this.slots.set([]);
    this.slotCursor.set(null);
  }

  rosterIds() {
    const enrolled = this.record?.studentIds ?? [];
    if (this.legacyLesson()) return enrolled;
    return [
      ...new Set(
        this.roster()
          .filter((row) => row.state === 'active' && enrolled.includes(row.studentId))
          .map((row) => row.studentId),
      ),
    ];
  }

  offeringLabel(offering: Offering) {
    const name = this.curricula().find((item) => item.id === offering.curriculumId)?.name;
    return [
      name ?? 'Currículo',
      offering.cohort,
      `${offering.ordinal}º período`,
      `${offering.calendar.year}/${offering.calendar.calendarPeriod}`,
      offering.state === 'concluded' ? 'Concluída' : 'Aberta',
    ].join(' · ');
  }

  async openRoutine(lesson: Lesson) {
    if (!canonicalId.test(lesson.id) || !this.lessons().some(({ id }) => id === lesson.id))
      return;
    const generation = this.generation;
    const modal = this.modalVersion + 1;
    await this.begin('routine', lesson);
    if (this.currentModal(generation, modal) && this.mode === 'routine')
      await this.loadOfferings();
  }

  goToRoutine(offeringId?: string) {
    const lessonId = this.record?.id;
    if (
      !this.allowed() ||
      this.mode !== 'routine' ||
      !this.open() ||
      this.locked() ||
      this.loadingRoster() ||
      !this.offeringsLoaded() ||
      !lessonId ||
      !canonicalId.test(lessonId)
    )
      return;
    const offerings = this.offerings();
    if (
      offeringId === undefined
        ? !this.routineLegacy()
        : !canonicalId.test(offeringId) || !offerings.some(({ id }) => id === offeringId)
    )
      return;
    this.close();
    void this.router.navigate(['/academic-records'], {
      queryParams: offeringId === undefined ? { lessonId } : { lessonId, offeringId },
    });
  }

  async loadOfferings() {
    const lesson = this.record;
    if (
      !lesson ||
      !(this.mode === 'routine' ? this.allowed() : this.writer()) ||
      this.loadingRoster() ||
      this.locked()
    )
      return;
    const generation = this.generation,
      modal = this.modalVersion;
    this.clearAcademicSelection();
    this.loadingRoster.set(true);
    try {
      const { offerings, curricula } = await firstValueFrom(
        forkJoin({
          offerings: this.academic.offerings(),
          curricula: this.academic.all<Curriculum>('curricula'),
        }),
      );
      if (!this.currentModal(generation, modal)) return;
      const memberships =
        offerings.length === 0
          ? []
          : await firstValueFrom(
              forkJoin(offerings.map((offering) => this.academic.offeringLessons(offering.id))),
            );
      if (!this.currentModal(generation, modal)) return;
      this.curricula.set(curricula);
      this.offerings.set(
        offerings.filter((_, index) =>
          memberships[index].some((row) => row.lessonId === lesson.id),
        ),
      );
      if (this.mode === 'routine' && !this.offerings().length) {
        try {
          const { data } = await firstValueFrom(this.api.academicDistribution(lesson.id));
          if (!this.currentModal(generation, modal)) return;
          this.routineLegacy.set(data?.lessonId === lesson.id &&
            Array.isArray(data.offerings) && data.offerings.length === 0);
        } catch (error) {
          if (!this.currentModal(generation, modal)) return;
          if (error instanceof ApiError && error.envelope.body.code === 'ACADEMIC_SCALE_MAPPING_REQUIRED') {
            const mapped = await this.lessonHasOffering(lesson.id);
            if (!this.currentModal(generation, modal)) return;
            this.routineLegacy.set(!mapped);
          } else if (this.status(error) !== 404) {
            throw error;
          }
        }
      }
      this.offeringsLoaded.set(true);
      if (this.mode === 'routine' && !this.routineLegacy() && !this.offerings().length) {
        this.message.set('Nenhuma realização disponível para abrir a rotina desta aula.');
        return;
      }
      this.message.set(
        this.offerings().length || this.mode === 'routine'
          ? ''
          : 'A aula ainda não está vinculada a uma realização.',
      );
    } catch (error) {
      if (this.currentModal(generation, modal) && !this.rejectAuthority(error, true))
        this.message.set(this.errorText(error));
    } finally {
      if (this.currentModal(generation, modal)) this.loadingRoster.set(false);
    }
  }

  async selectOffering(id: string) {
    if (this.mode !== 'relations' || !this.record || !this.offeringsLoaded() || this.loadingRoster() || this.locked()) return;
    if (id && !this.offerings().some((offering) => offering.id === id)) return;
    this.selectedOffering.set(id);
    this.roster.set([]);
    this.rosterLoaded.set(false);
    this.withdrawal.set(null);
    this.slots.set([]);
    this.slotCursor.set(null);
    this.message.set('');
    if (!id) return;
    const generation = this.generation,
      modal = this.modalVersion;
    const lessonId = this.record.id;
    this.loadingRoster.set(true);
    try {
      const rows = await firstValueFrom(
        this.participation.attempts({
          lessonId,
          offeringId: id,
          ...(this.manager() ? { state: 'active' as const } : {}),
        }),
      );
      if (this.currentModal(generation, modal)) {
        this.roster.set(rows.filter((row) => row.lessonId === lessonId && row.offeringId === id));
        this.rosterLoaded.set(true);
      }
    } catch (error) {
      if (this.currentModal(generation, modal) && !this.rejectAuthority(error, true))
        this.message.set(this.errorText(error));
    } finally {
      if (this.currentModal(generation, modal)) this.loadingRoster.set(false);
    }
  }

  async prepareWithdrawal(studentId: string) {
    const lessonId = this.record?.id,
      offeringId = this.selectedOffering();
    if (
      !this.manager() ||
      !lessonId ||
      !this.canWithdraw() ||
      this.locked() ||
      this.loadingRoster()
    )
      return;
    if (!this.rosterIds().includes(studentId)) return;
    const generation = this.generation,
      modal = this.modalVersion;
    this.loadingRoster.set(true);
    this.withdrawal.set(null);
    try {
      const rows = await firstValueFrom(
        this.participation.attempts({ lessonId, offeringId, studentId, state: 'active' }),
      );
      if (!this.currentModal(generation, modal)) return;
      const [attempt] = rows;
      if (
        rows.length !== 1 ||
        attempt.state !== 'active' ||
        attempt.studentId !== studentId ||
        attempt.lessonId !== lessonId ||
        attempt.offeringId !== offeringId
      ) {
        this.message.set('A tentativa ativa mudou. Consulte novamente a realização.');
        return;
      }
      this.withdrawal.set(attempt);
    } catch (error) {
      if (this.currentModal(generation, modal) && !this.rejectAuthority(error, true))
        this.message.set(this.errorText(error));
    } finally {
      if (this.currentModal(generation, modal)) this.loadingRoster.set(false);
    }
  }

  canWithdraw() {
    return (
      this.mode === 'relations' &&
      this.manager() &&
      this.rosterLoaded() &&
      this.offeringsLoaded() &&
      !!this.selectedOffering() &&
      this.offerings().every((row) => row.state === 'open')
    );
  }

  async confirmWithdrawal() {
    const attempt = this.withdrawal();
    if (
      !attempt ||
      this.locked() ||
      !this.canWithdraw() ||
      attempt.lessonId !== this.record?.id ||
      attempt.offeringId !== this.selectedOffering()
    )
      return;
    const prepared = this.participation.endParticipation(attempt);
    await this.academicWrite('endParticipation', 'endAcademicParticipation', attempt, prepared);
  }

  async loadSlots(more = false) {
    const lesson = this.record;
    const offerings = this.offerings();
    if (!this.canChangeMappedSchedule() || !lesson || this.loadingRoster() || this.locked())
      return;
    const cursor = more ? this.slotCursor() ?? undefined : undefined;
    const generation = this.generation,
      modal = this.modalVersion;
    this.loadingRoster.set(true);
    try {
      const page = await firstValueFrom(
        this.api.meetingOptions(
          lesson.teacherId,
          lesson.durationMinutes,
          offerings.map((row) => row.id),
          lesson.id,
          cursor,
        ),
      );
      if (!this.currentModal(generation, modal)) return;
      this.slots.update((slots) => (more ? [...slots, ...page.data] : page.data));
      this.slotCursor.set(page.page.next);
      this.message.set(page.data.length ? '' : 'Nenhum encontro compatível no recorte consultado.');
    } catch (error) {
      if (this.currentModal(generation, modal) && !this.rejectAuthority(error, true))
        this.message.set(this.errorText(error));
    } finally {
      if (this.currentModal(generation, modal)) this.loadingRoster.set(false);
    }
  }

  async addAcademicSlot(slot: MeetingSlot) {
    if (!this.slots().includes(slot)) return;
    await this.changeMappedMeetings(slot);
  }

  private async changeMappedMeetings(change: MeetingSlot | string) {
    const lesson = this.record;
    const offerings = this.offerings();
    if (!this.canChangeMappedSchedule() || !lesson || this.loadingRoster() || this.locked())
      return;
    const generation = this.generation,
      modal = this.modalVersion;
    this.loadingRoster.set(true);
    try {
      const { data: schedule, meta } = await firstValueFrom(this.api.academicSchedule(lesson.id));
      if (!this.currentModal(generation, modal)) return;
      if (
        schedule.id !== lesson.id ||
        schedule.lessonId !== lesson.id ||
        meta.version !== schedule.version ||
        !Array.isArray(schedule.meetings) ||
        schedule.version !== lesson.version ||
        schedule.teacherId !== lesson.teacherId ||
        schedule.durationMinutes !== lesson.durationMinutes
      ) {
        this.message.set('O horário mudou. Reabra a aula e consulte as opções vigentes.');
        return;
      }
      const meetings = [...schedule.meetings];
      if (typeof change === 'string') {
        const index = meetings.findIndex((row) => row.meetingId === change);
        if (index < 0) {
          this.message.set('O encontro não consta no horário vigente.');
          return;
        }
        meetings.splice(index, 1);
      } else {
        if (
          meetings.some(
            (row) =>
              row.weekday === change.weekday &&
              row.startMinute < change.endMinute &&
              change.startMinute < row.endMinute,
          )
        ) {
          this.message.set('Este encontro se sobrepõe a um encontro da aula.');
          return;
        }
      }
      const prepared = this.api.replaceAcademicSchedule(schedule, {
        teacherId: schedule.teacherId,
        durationMinutes: schedule.durationMinutes,
        meetings: typeof change === 'string' ? meetings : [...meetings, change],
        offeringVersions: offerings.map((row) => ({ resourceId: row.id, version: row.version })),
      });
      await this.academicWrite(
        'replaceSchedule',
        'replaceAcademicLessonSchedule',
        schedule,
        prepared,
      );
    } catch (error) {
      if (this.currentModal(generation, modal) && !this.rejectAuthority(error, true))
        this.message.set(this.errorText(error));
    } finally {
      if (this.currentModal(generation, modal)) this.loadingRoster.set(false);
    }
  }

  private async academicWrite(
    mode: 'endParticipation' | 'replaceSchedule',
    operationId: string,
    resource: AcademicAttempt | AcademicLessonSchedule,
    prepared: {
      command: AcademicCommand;
      response: Observable<
        HttpResponse<{ data: AcademicAttempt | AcademicLessonSchedule; meta: { version: number } }>
      >;
    },
  ) {
    const generation = this.generation,
      modal = this.modalVersion;
    const p: Pending = {
      mode,
      record: this.record,
      body: {},
      key: prepared.command.key,
      academic: {
        command: prepared.command,
        operationId,
        resource,
      },
    };
    this.operationModal = modal;
    this.pending.set(p);
    this.state.set('saving');
    this.message.set('Salvando…');
    let received = false;
    try {
      const response = await firstValueFrom(prepared.response);
      received = true;
      if (generation !== this.generation || this.pending() !== p) return;
      const version = resource.version + 1;
      const etag = response.headers.get('ETag');
      if (
        response.status !== 200 ||
        response.body?.meta?.version !== version ||
        etag !== '"' + version + '"' ||
        !prepared.command.receiptId
      )
        throw new Error('Resposta sem confirmação válida.');
      await this.confirmAcademic(p, response.body.data, generation, modal);
    } catch (error) {
      if (
        generation !== this.generation ||
        this.pending() !== p ||
        this.rejectAuthority(error, true)
      ) return;
      const status = received ? 0 : this.status(error);
      const operationPending =
        error instanceof ApiError && error.envelope.body.code === 'OPERATION_PENDING';
      if (!status || status >= 500 || operationPending) {
        this.state.set('unknown');
        this.message.set('Resultado desconhecido. Consulte o recibo para confirmar.');
      } else {
        this.pending.set(null);
        this.withdrawal.set(null);
        this.state.set('ready');
        this.message.set(
          status === 409
            ? 'Os dados mudaram. Consulte a realização antes de tentar novamente.'
            : this.errorText(error),
        );
      }
    }
  }

  private async confirmAcademic(
    p: Pending,
    result: AcademicAttempt | AcademicLessonSchedule | undefined,
    generation: number,
    modal: number,
  ) {
    const target = p.academic?.resource;
    if (
      !target ||
      !result ||
      result.id !== target.id ||
      result.version !== target.version + 1 ||
      result.lessonId !== target.lessonId ||
      ('state' in target &&
        (!('state' in result) ||
          result.state !== 'ended' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(result.endedOn) ||
          result.journeyId !== target.journeyId ||
          result.offeringId !== target.offeringId ||
          result.studentId !== target.studentId)) ||
      (!('state' in target) &&
        ('state' in result || !Array.isArray(result.meetings) ||
          result.teacherId !== target.teacherId || result.durationMinutes !== target.durationMinutes))
    )
      throw new Error('Resposta sem confirmação válida.');
    p.academic!.confirmed = result;
    const offeringId = this.selectedOffering();
    try {
      const lesson = await firstValueFrom(this.api.get(p.record!.id));
      if (generation !== this.generation || this.pending() !== p) return;
      if (!this.valid(lesson.data, p.record!.id))
        throw new Error('Consulta de aula sem confirmação.');
      if (this.open() && modal === this.modalVersion && 'state' in result && offeringId === result.offeringId) {
        const rows = await firstValueFrom(this.participation.attempts({
          lessonId: result.lessonId,
          offeringId,
          state: 'active',
        }).pipe(
          catchError(error => [403, 404].includes(this.status(error)) ? of(null) : throwError(() => error)),
        ));
        if (generation !== this.generation || this.pending() !== p) return;
        if (this.open() && modal === this.modalVersion && this.selectedOffering() === offeringId) {
          if (rows) this.roster.set(rows.filter(row => row.lessonId === result.lessonId && row.offeringId === offeringId));
          else this.clearAcademicSelection();
        }
      }
      if (this.open() && modal === this.modalVersion) {
        this.withdrawal.set(null);
        this.slots.set([]);
        this.slotCursor.set(null);
      }
      this.success(lesson.data, modal);
      await this.load();
    } catch (error) {
      if (
        generation !== this.generation ||
        this.pending() !== p ||
        this.rejectAuthority(error, true)
      ) return;
      this.state.set('unknown');
      this.message.set('Operação confirmada. Atualização dos dados vigentes pendente.');
    }
  }

  private currentModal(generation: number, modal: number) {
    return generation === this.generation && modal === this.modalVersion;
  }

  slotLabel(slot: MeetingSlot) {
    const hhmm = (minute: number) =>
      `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    return `${this.day(slot.weekday)} ${hhmm(slot.startMinute)}–${hhmm(slot.endMinute)}`;
  }
  displayName(reference: DisplayReference | undefined) {
    return reference?.displayName || 'Nome indisponível';
  }
  name(id: string) {
    const lesson =
      this.record?.teacherId === id || this.record?.studentIds.includes(id)
        ? this.record
        : this.lessons().find((item) => item.teacherId === id || item.studentIds.includes(id));
    if (lesson)
      return this.displayName(
        lesson.teacherId === id
          ? lesson.teacher
          : lesson.students.find((student) => student.id === id),
      );
    return this.displayName(this.profiles().find((profile) => profile.id === id)?.person);
  }
  subject(id: string) {
    return this.subjects().find((x) => x.id === id);
  }
  day(id: string) {
    return this.days.find((x) => x.id === id)?.name || id;
  }
  eligible(role: 'teacher' | 'student') {
    return this.profiles().filter(
      (p) =>
        p.role === role &&
        p.state === 'active' &&
        (!this.manager() ||
          this.members().some(
            (m) => m.personId === p.personId && m.role === role && m.state === 'active',
          )),
    );
  }
  studentOptions() {
    return this.manager()
      ? this.eligible('student').map((p) => p.id)
      : [...new Set(this.lessons().flatMap((x) => x.studentIds))];
  }
  async load() {
    if (!this.allowed()) return;
    this.cancelRoutine();
    const generation = this.generation,
      version = ++this.loadVersion;
    this.loading.set(true);
    this.listState.set('loading');
    this.error.set('');
    try {
      const manager = this.manager(),
        teacher = this.auth.context()?.role === 'teacher';
      const data = await firstValueFrom(
        forkJoin({
          lessons: this.api.all(),
          subjects: this.academic.all<Subject>('subjects'),
          teachers: manager || teacher ? this.peopleApi.profiles('teacher') : of([] as Profile[]),
          students: manager ? this.peopleApi.profiles('student') : of([] as Profile[]),
          members: manager ? this.peopleApi.memberships() : of([] as Membership[]),
        }),
      );
      if (generation !== this.generation || version !== this.loadVersion) return;
      this.lessons.set(data.lessons);
      this.subjects.set(data.subjects);
      this.profiles.set([...data.teachers, ...data.students]);
      this.members.set(data.members);
      this.listState.set('ready');
      const pending = this.pending();
      if (pending?.record && !data.lessons.some(row => row.id === pending.record?.id))
        this.rejectAuthority({ status: 404 }, true, pending.record.id, pending);
    } catch (e) {
      if (generation === this.generation && version === this.loadVersion) {
        this.lessons.set([]);
        this.evaluations.set([]);
        this.subjects.set([]);
        this.profiles.set([]);
        this.members.set([]);
        const denied = [401, 403, 404].includes(this.status(e));
        this.listState.set(denied ? 'denied' : 'error');
        if (denied) {
          this.pending.set(null);
          this.canStopTracking.set(false);
          this.close();
        }
        this.error.set(denied ? 'A consulta de aulas foi recusada no contexto atual.' : this.errorText(e));
      }
    } finally {
      if (generation === this.generation && version === this.loadVersion) this.loading.set(false);
    }
  }
  async begin(mode: Mode, record: Lesson | null = null) {
    if (
      !(mode === 'routine' ? this.allowed() : this.writer()) ||
      (mode === 'deactivate' && !this.manager()) ||
      (this.pending() && (mode !== 'edit' || !record || !this.canEditWhileRecovering(record.id))) ||
      this.loading() ||
      this.listState() === 'denied' ||
      this.modalLoading()
    )
      return;
    const generation = this.generation,
      modal = ++this.modalVersion;
    if (this.pending()) this.detachedFeedback = { state: this.state(), message: this.message() };
    this.mode = mode;
    this.record = null;
    this.editBase = null;
    this.clearAcademicSelection();
    this.form.reset();
    if (this.manager()) this.form.controls.teacherId.enable();
    else this.form.controls.teacherId.disable();
    this.selected = [];
    this.meetings = [];
    this.meetingForm.reset();
    this.studentControl.reset();
    if (!this.manager())
      this.form.controls.teacherId.setValue(this.eligible('teacher')[0]?.id || '');
    this.message.set('');
    this.state.set('ready');
    this.draft.captureBaseline(this.draftValue());
    this.open.set(true);
    if (!record) return;
    this.modalLoading.set(true);
    try {
      const current = await firstValueFrom(this.api.get(record.id));
      if (generation !== this.generation || modal !== this.modalVersion) return;
      if (!this.valid(current?.data, record.id)) throw new Error('Consulta sem registro válido.');
      this.record = current.data;
      this.fill(current.data);
      this.draft.captureBaseline(this.draftValue());
    } catch (e) {
      if (generation === this.generation && modal === this.modalVersion) {
        if (this.detachedFeedback && [403, 404].includes(this.status(e))) {
          this.lessons.update(rows => rows.filter(row => row.id !== record.id));
          this.close();
          this.error.set('A aula solicitada não está disponível no contexto atual.');
          return;
        }
        if (this.rejectAuthority(e, true, record.id)) return;
        this.message.set(this.errorText(e));
        this.state.set('conflict');
      }
    } finally {
      if (generation === this.generation && modal === this.modalVersion)
        this.modalLoading.set(false);
    }
  }
  hasDraftChanges(): boolean {
    const draft = this.draftValue();
    const edited = this.ownsOperationEditor() &&
      JSON.stringify(draft) !== JSON.stringify(this.submittedDraft);
    return this.draft.hasChanges(draft, edited);
  }

  private draftValue(): DraftValue {
    if (this.mode === 'deactivate' || this.mode === 'routine') return undefined;
    const meeting = this.meetingForm.getRawValue();
    if (this.mode === 'relations') return { meeting, student: this.studentControl.value };
    const value = this.form.getRawValue();
    const lesson = { ...value, name: value.name.trim(), semester: value.semester || null };
    if (this.mode === 'edit') return lesson;
    return {
      ...lesson,
      students: [...this.selected].sort(),
      meetings: this.meetings.map((item) => item.weekday + ' ' + item.startTime).sort(),
      meeting,
    };
  }

  private fill(data: Lesson) {
    this.form.reset({
      name: data.name,
      subjectId: data.subjectId,
      teacherId: data.teacherId,
      durationMinutes: data.durationMinutes,
      semester: String(data.semester),
    });
    this.selected = [...data.studentIds];
    this.meetings = data.meetings.map((x) => ({ weekday: x.weekday, startTime: x.startTime }));
  }
  toggle(id: string, checked: boolean) {
    if (!this.studentOptions().includes(id)) return;
    this.selected = checked
      ? [...new Set([...this.selected, id])]
      : this.selected.filter((x) => x !== id);
  }
  addDraftMeeting() {
    if (!this.writer() || this.locked() || (this.mode !== 'create' && !this.canChangeOrdinaryMeetings())) return;
    const { weekday, startTime } = this.meetingForm.getRawValue();
    if (
      !this.days.some((x) => x.id === weekday) ||
      !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(startTime)
    ) {
      this.message.set('Informe o dia e o horário inicial do encontro.');
      return;
    }
    const meetings = this.mode === 'create' ? this.meetings : this.record?.meetings || [];
    if (meetings.some((x) => x.weekday === weekday && x.startTime === startTime)) {
      this.message.set('Este par dia/horário já existe na aula.');
      return;
    }
    const duration =
      this.mode === 'create'
        ? this.form.controls.durationMinutes.value
        : this.record?.durationMinutes;
    if (duration) {
      const start = meetingStart(startTime);
      if (
        start + duration > 1440 ||
        meetings.some((row) => {
          const other = meetingStart(row.startTime);
          return row.weekday === weekday && start < other + duration && other < start + duration;
        })
      ) {
        this.message.set('Os encontros devem terminar no mesmo dia e não podem se sobrepor.');
        return;
      }
    }
    if (this.mode === 'create') {
      this.meetings = [...this.meetings, { weekday, startTime }];
      this.meetingForm.reset();
      this.message.set('Encontro incluído no rascunho.');
    } else if (this.record)
      void this.write({
        mode: 'addMeeting',
        record: this.record,
        body: {},
        key: crypto.randomUUID(),
        meeting: { weekday, startTime },
      });
  }
  removeDraftMeeting(index: number) {
    if (!this.locked()) this.meetings = this.meetings.filter((_, i) => i !== index);
  }
  async submit() {
    if (!this.writer() || this.pending() || this.locked() || (this.mode !== 'create' && this.mode !== 'edit')) return;
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      this.message.set('Preencha os campos obrigatórios com valores válidos.');
      return;
    }
    const draft = this.form.getRawValue();
    const name = draft.name.trim(),
      duration = Number(draft.durationMinutes),
      semester = Number(draft.semester);
    if (
      !name ||
      !Number.isInteger(duration) ||
      duration < 1 ||
      duration > 1440 ||
      ![1, 2].includes(semester)
    ) {
      this.message.set('Informe nome, duração inteira de 1 a 1440 minutos e semestre.');
      return;
    }
    const subject = this.subject(draft.subjectId);
    if (!subject || (subject.state !== 'active' && draft.subjectId !== this.record?.subjectId)) {
      this.message.set('Selecione uma disciplina ativa pertinente.');
      return;
    }
    if (
      !this.eligible('teacher').some((p) => p.id === draft.teacherId) &&
      draft.teacherId !== this.record?.teacherId
    ) {
      this.message.set('Selecione um professor elegível no contexto.');
      return;
    }
    if (!this.manager() && draft.teacherId !== this.eligible('teacher')[0]?.id) return;
    const body: LessonWrite = {
      name,
      durationMinutes: duration,
      semester,
      teacherId: draft.teacherId,
      subjectId: draft.subjectId,
    };
    if (this.mode === 'create') {
      body.studentIds = this.manager() ? [...this.selected] : [];
      body.meetings = this.meetings.map((x) => ({ ...x }));
    } else if (this.record) {
      const base = this.editBase ?? this.record;
      for (const key of Object.keys(body) as (keyof LessonPatch)[])
        if (body[key] === base[key]) delete body[key];
      if (!Object.keys(body).length) {
        this.message.set('Nenhuma alteração. Nenhum pedido enviado.');
        return;
      }
    } else return;
    await this.write({ mode: this.mode, record: this.record, body, key: crypto.randomUUID() });
  }
  async student(id: string, add: boolean) {
    if (
      !this.legacyParticipation() ||
      this.loadingRoster() ||
      this.locked() ||
      !this.record ||
      !id ||
      (add && !this.studentOptions().includes(id))
    )
      return;
    await this.write({
      mode: 'student',
      record: this.record,
      body: {},
      key: crypto.randomUUID(),
      target: id,
      add,
    });
  }
  async removeMeeting(id: string) {
    if (
      !this.writer() ||
      this.locked() ||
      this.loadingRoster() ||
      this.mode !== 'relations' ||
      !this.record ||
      !this.record.meetings.some((x) => x.id === id)
    )
      return;
    if (this.canChangeMappedSchedule()) {
      await this.changeMappedMeetings(id);
      return;
    }
    if (!this.canChangeOrdinaryMeetings()) return;
    await this.write({
      mode: 'removeMeeting',
      record: this.record,
      body: {},
      key: crypto.randomUUID(),
      target: id,
    });
  }
  async deactivate() {
    if (!this.manager() || this.locked() || !this.record) return;
    await this.write({
      mode: 'deactivate',
      record: this.record,
      body: {},
      key: crypto.randomUUID(),
    });
  }
  private valid(data: Lesson | undefined, id?: string): data is Lesson {
    return (
      !!data &&
      (!id || data.id === id) &&
      !!data.id &&
      Number.isInteger(data.version) &&
      data.version > 0 &&
      Array.isArray(data.meetings) &&
      Array.isArray(data.studentIds)
    );
  }
  private async write(p: Pending) {
    this.canStopTracking.set(false);
    p = { ...p, acknowledged: false };
    const generation = this.generation,
      modal = this.modalVersion;
    const operation = ++this.operationRevision;
    const currentOperation = () => generation === this.generation &&
      operation === this.operationRevision && this.pending() !== null;
    this.operationModal = modal;
    this.submittedDraft = this.draftValue();
    this.pending.set(p);
    this.state.set('saving');
    this.message.set('Salvando…');
    let confirmed = false;
    let editorBase: Lesson | undefined;
    try {
      if (p.mode === 'edit') {
        const response = await firstValueFrom(
          this.api.patch(p.record!.id, p.body, p.record!.version, p.key),
        );
        if (!currentOperation()) return;
        const result = response.body;
        const receipt = response.headers.get('Operation-Receipt');
        const receiptId = /^\/(?:api\/v1\/)?operation-receipts\/([0-9a-f-]+)$/i.exec(receipt ?? '')?.[1];
        const validReceipt = !!receiptId && canonicalId.test(receiptId);
        if (validReceipt) p.receiptId = receiptId;
        const validResult = response.status === 200 && result?.data?.version === result?.meta?.version &&
          this.matchesPatchResult(p, result?.data);
        const validVersion = validResult && response.headers.get('ETag') === `"${result?.data.version}"`;
        p.receiptRequired = receipt !== null || (validVersion && await this.lessonHasOffering(p.record!.id));
        if (!validVersion || (p.receiptRequired && !validReceipt))
          throw new Error('Resposta sem confirmação válida.');
        if (!currentOperation()) return;
        confirmed = true;
        editorBase = result!.data;
        p = { ...p, resultId: editorBase.id, confirmedVersion: editorBase.version };
      } else if (p.mode === 'create') {
        const result = await firstValueFrom(this.api.create(p.body as LessonWrite, p.key));
        if (!currentOperation()) return;
        confirmed = true;
        if (!this.valid(result?.data)) throw new Error('Resposta sem confirmação válida.');
        p = { ...p, resultId: result.data.id };
      } else {
        const request: Observable<unknown> =
          p.mode === 'student'
            ? this.api.student(p.record!.id, p.target!, p.add!, p.record!.version)
            : p.mode === 'addMeeting'
              ? this.api.meeting(p.record!.id, p.meeting!, p.key, p.record!.version)
              : p.mode === 'removeMeeting'
                ? this.api.removeMeeting(p.record!.id, p.target!, p.record!.version, p.key)
                : this.api.deactivate(p.record!.id, p.record!.version);
        await firstValueFrom(request);
        confirmed = true;
      }
      if (!currentOperation()) return;
      p = { ...p, acknowledged: true };
      this.pending.set(p);
      // Always read the published relationship after a mutation, including teacher transfer.
      const id = p.resultId ?? p.record?.id;
      if (!id) throw new Error('Resultado sem identificação.');
      const current = await firstValueFrom(this.api.get(id));
      if (!currentOperation()) return;
      if (!this.valid(current?.data, id) || current.data.version < (p.confirmedVersion ?? 0) ||
        (p.mode !== 'edit' && !this.satisfied(p, current.data)))
        throw new Error('A consulta não confirmou a operação.');
      await this.refreshEvaluations(p, current.data, generation);
      if (!currentOperation()) return;
      this.success(current.data, modal, editorBase);
      await this.load();
    } catch (e) {
      if (!currentOperation()) return;
      if (this.rejectAuthority(e, confirmed, p.record?.id, p)) return;
      const status = confirmed ? 0 : this.status(e);
      const operationPending =
        e instanceof ApiError && e.envelope.body.code === 'OPERATION_PENDING';
      if (p.acknowledged && p.mode === 'edit') {
        if (this.ownsOperationEditor()) this.draft.markBaselinePending();
        this.operationFeedback('unknown', 'Operação confirmada. Atualização dos dados vigentes pendente.');
      } else if (status === 409 && !operationPending) {
        if (this.open() && !this.ownsOperationEditor()) this.pending.set(null);
        this.operationFeedback(this.pending() ? 'conflict' : 'ready',
          'Conflito. Consulte a situação vigente antes de revisar o rascunho.', p);
      } else if (operationPending || !status || status >= 500 || (status >= 200 && status < 300)) {
        this.operationFeedback('unknown', p.receiptRequired
          ? 'Resultado desconhecido. Consulte o recibo da operação.'
          : 'Resultado desconhecido. Consulte a situação vigente antes de repetir.');
      } else if (status === 404) {
        this.operationFeedback('conflict', 'Operação recusada. Consulte a situação vigente antes de continuar.');
      } else {
        this.pending.set(null);
        this.operationFeedback('ready', 'Operação recusada. ' + this.errorText(e), p);
      }
    }
  }

  private async lessonHasOffering(lessonId: string): Promise<boolean> {
    const offerings = await firstValueFrom(this.academic.offerings());
    if (!offerings.length) return false;
    const links = await firstValueFrom(forkJoin(offerings.map(row => this.academic.offeringLessons(row.id))));
    return links.some(rows => rows.some(row => row.lessonId === lessonId));
  }

  private async refreshEvaluations(p: Pending, lesson: Lesson, generation: number) {
    if (p.mode !== 'edit' || !Object.prototype.hasOwnProperty.call(p.body, 'teacherId')) return;
    const data = await firstValueFrom(this.api.evaluations());
    if (generation !== this.generation) return;
    const affected = data.filter((x) => x.lesson === lesson.id);
    if (affected.some((x) => x.teacher !== lesson.teacherId))
      throw new Error('Relação do professor ainda sem confirmação.');
    this.evaluations.set(affected);
  }
  private matchesPatchResult(p: Pending, data: Lesson | undefined): boolean {
    const original = p.record;
    return !!original && this.valid(data, original.id) && this.satisfied(p, data) &&
      (data.version === original.version + 1 ||
        (data.version === original.version && this.satisfied(p, original)));
  }
  private satisfied(p: Pending, data: Lesson) {
    if (p.mode === 'deactivate') return data.state === 'inactive';
    if (p.mode === 'student') return data.studentIds.includes(p.target!) === p.add;
    if (p.mode === 'removeMeeting') return !data.meetings.some((x) => x.id === p.target);
    if (p.mode === 'addMeeting')
      return data.meetings.some(
        (x) => x.weekday === p.meeting?.weekday && x.startTime === p.meeting?.startTime,
      );
    return Object.entries(p.body).every(([key, value]) =>
      key === 'studentIds'
        ? (value as string[]).length === data.studentIds.length &&
          (value as string[]).every((id) => data.studentIds.includes(id))
        : key === 'meetings'
          ? (value as MeetingWrite[]).length === data.meetings.length &&
            (value as MeetingWrite[]).every((m) =>
              data.meetings.some((x) => x.weekday === m.weekday && x.startTime === m.startTime),
            )
          : data[key as keyof Lesson] === value,
    );
  }
  private captureLaterDraft(): () => void {
    const values = this.form.getRawValue();
    const current = this.draftValue() as Record<string, DraftValue> | undefined;
    const submitted = this.submittedDraft as Record<string, DraftValue> | undefined;
    const selected = this.selected;
    const meetings = this.meetings;
    const meeting = this.meetingForm.getRawValue();
    const changed = (field: string) => JSON.stringify(current?.[field]) !== JSON.stringify(submitted?.[field]);
    return () => {
      if (changed('name')) this.form.controls.name.setValue(values.name);
      if (changed('subjectId')) this.form.controls.subjectId.setValue(values.subjectId);
      if (changed('teacherId')) this.form.controls.teacherId.setValue(values.teacherId);
      if (changed('durationMinutes')) this.form.controls.durationMinutes.setValue(values.durationMinutes);
      if (changed('semester')) this.form.controls.semester.setValue(values.semester);
      if (changed('students')) this.selected = selected;
      if (changed('meetings')) this.meetings = meetings;
      if (changed('meeting')) this.meetingForm.setValue(meeting);
    };
  }

  private success(record: Lesson, modal: number, editorBase = record): void {
    const pending = this.pending();
    const visibleInModal = this.ownsOperationEditor() && modal === this.modalVersion;
    if (visibleInModal) {
      const restoreLaterDraft = this.captureLaterDraft();
      this.record = record;
      this.editBase = editorBase;
      this.fill(editorBase);
      this.meetingForm.reset();
      this.studentControl.reset();
      this.draft.captureBaseline(this.draftValue());
      if (pending?.mode === 'edit' || pending?.mode === 'create') restoreLaterDraft();
    }
    this.pending.set(null);
    const dirty = visibleInModal && this.draft.hasChanges(this.draftValue());
    this.operationFeedback(dirty && pending?.mode !== 'create' ? 'ready' : 'success',
      dirty ? 'Operação confirmada. Há alterações posteriores no rascunho.' :
        visibleInModal ? 'Operação confirmada. Feche esta janela para continuar.' : 'Operação confirmada.', pending);
  }
  private reportUnconfirmedObservation(): void {
    this.canStopTracking.set(true);
    this.operationFeedback('unknown',
      'A consulta encontrou a situação esperada. O resultado do pedido segue sem confirmação.',
    );
  }

  async check() {
    const p = this.pending();
    if (!p || !this.operationAvailableHere() || !this.writer() || !['unknown', 'conflict', 'verified'].includes(this.state())) return;
    const previousState = this.state();
    const unknown = previousState === 'unknown';
    const generation = this.generation,
      modal = this.modalVersion;
    this.canStopTracking.set(false);
    this.state.set('checking');
    this.message.set('Consultando a situação vigente…');
    if (p.academic) {
      try {
        if (p.academic.confirmed) {
          await this.confirmAcademic(p, p.academic.confirmed, generation, modal);
          return;
        }
        const receipt = await firstValueFrom(
          this.receipts.lookup<AcademicAttempt | AcademicLessonSchedule>(p.academic.command),
        );
        if (generation !== this.generation || this.pending() !== p) return;
        if (receipt.operationId !== p.academic.operationId ||
          !receipt.resourceIds.includes(p.academic.resource.id))
          throw new Error('Recibo incompatível.');
        await this.confirmAcademic(p, receipt.result, generation, modal);
      } catch (error) {
        if (
          generation !== this.generation ||
          this.pending() !== p ||
          this.rejectAuthority(error)
        ) return;
        if (this.status(error) === 404 && p.record) {
          try {
            const lesson = await this.readPendingAcademicLesson(p);
            if (generation !== this.generation || this.pending() !== p) return;
            if (!lesson) {
              this.clearPendingAcademicTarget();
              return;
            }
          } catch (readError) {
            if (generation !== this.generation || this.pending() !== p) return;
            if (this.rejectAuthority(readError, true, p.record.id)) return;
            this.message.set('A releitura da aula está pendente.');
            this.state.set('unknown');
            return;
          }
        }
        if (generation !== this.generation || this.pending() !== p) return;
        this.state.set('unknown');
        this.message.set('O recibo ainda não confirmou a operação. Consulte novamente.');
      }
      return;
    }
    try {
      if (
        unknown &&
        !p.acknowledged &&
        p.record &&
        ['edit', 'addMeeting', 'removeMeeting'].includes(p.mode) &&
        (await this.recoverLinkedLesson(p, generation, modal))
      )
        return;
      if (generation !== this.generation || this.pending() !== p) return;
      let current: Lesson | undefined;
      // Once the POST identified a lesson, consultation follows that identity.
      const id = p.resultId ?? p.record?.id;
      if (id) {
        const result = await firstValueFrom(this.api.get(id));
        if (!this.valid(result?.data, id) || result.data.version < (p.confirmedVersion ?? 0))
          throw new Error('Consulta inválida.');
        current = result.data;
      } else {
        await firstValueFrom(this.api.all());
      }
      if (generation !== this.generation || this.pending() !== p) return;
      if (current) await this.refreshEvaluations(p, current, generation);
      if (generation !== this.generation || this.pending() !== p) return;
      if (current && ((p.acknowledged && p.mode === 'edit') || (unknown && this.satisfied(p, current)))) {
        if (p.acknowledged) this.success(current, modal);
        else this.reportUnconfirmedObservation();
        await this.load();
        return;
      }
      if (p.mode === 'create' && p.resultId) {
        this.state.set('unknown');
        this.message.set(
          'A aula foi localizada, mas a consulta não confirmou os dados publicados.',
        );
        await this.load();
        return;
      }
      if (current) this.pending.set({ ...p, record: current });
      this.operationFeedback('verified',
        p.mode === 'create'
          ? 'Consulta concluída. Criação sem confirmação; retome com a mesma chave para recuperar o resultado.'
          : 'Consulta concluída. Revise o rascunho antes de confirmar sobre a versão atual.',
      );
      await this.load();
    } catch (e) {
      if (generation === this.generation && this.pending() === p) {
        if (this.rejectAuthority(e, !!(p.resultId || p.record), p.record?.id, p)) return;
        if (p.acknowledged && p.mode === 'edit' && this.ownsOperationEditor()) this.draft.markBaselinePending();
        this.operationFeedback(unknown ? 'unknown' : 'conflict',
          !unknown ? 'A releitura após o conflito está pendente. ' + this.errorText(e) :
            p.acknowledged && p.mode === 'edit'
              ? 'Operação confirmada. Atualização dos dados vigentes pendente.'
              : 'A consulta falhou. A operação continua sem confirmação. ' + this.errorText(e));

      }
    }
  }

  private async recoverLinkedLesson(p: Pending, generation: number, modal: number) {
    const lesson = p.record;
    if (!lesson || !['edit', 'addMeeting', 'removeMeeting'].includes(p.mode)) return false;
    const base = '/api/v1/lessons/' + encodeURIComponent(lesson.id);
    const address =
      p.mode === 'edit'
        ? ({ method: 'PATCH', path: base, operationId: 'updateLesson' } as const)
        : p.mode === 'addMeeting'
          ? ({ method: 'POST', path: base + '/meetings', operationId: 'addLessonMeeting' } as const)
          : ({
              method: 'DELETE',
              path: base + '/meetings/' + encodeURIComponent(p.target!),
              operationId: 'removeLessonMeeting',
            } as const);
    let receipt;
    try {
      receipt = await firstValueFrom(this.receipts.lookup({ ...address, key: p.key, receiptId: p.receiptId }));
    } catch (error) {
      if (generation !== this.generation || this.pending() !== p) return true;
      if (this.status(error) !== 404) throw error;
      if (!p.receiptRequired) {
        const mapped = await this.lessonHasOffering(lesson.id);
        if (generation !== this.generation || this.pending() !== p) return true;
        if (!mapped) return false;
      }
      const response = await firstValueFrom(this.api.get(lesson.id));
      if (generation !== this.generation || this.pending() !== p) return true;
      if (!this.valid(response.data, lesson.id)) throw new Error('Consulta de aula incompatível.');
      this.operationFeedback('unknown', 'O recibo ainda não confirmou a operação. Consulte novamente.');
      return true;
    }
    if (generation !== this.generation || this.pending() !== p) return true;
    if (receipt.operationId !== address.operationId || !receipt.resourceIds.includes(lesson.id) ||
      (p.mode === 'edit' && !this.matchesPatchResult(p, receipt.result as Lesson)))
      throw new Error('Recibo incompatível.');
    p.acknowledged = true;
    if (p.mode === 'edit') p.confirmedVersion = (receipt.result as Lesson).version;
    const { data } = await firstValueFrom(this.api.get(lesson.id));
    if (generation !== this.generation || this.pending() !== p) return true;
    if (!this.valid(data, lesson.id) || data.version < (p.confirmedVersion ?? 0))
      throw new Error('Consulta de aula sem confirmação.');
    await this.refreshEvaluations(p, data, generation);
    if (generation !== this.generation || this.pending() !== p) return true;
    this.success(data, modal);
    await this.load();
    return true;
  }
  async review() {
    const p = this.pending();
    if (!p || !this.ownsOperationEditor() || this.state() !== 'verified') return;
    if (p.mode === 'create') {
      if (!p.resultId) await this.write(p);
      return;
    }
    this.record = p.record;
    if (p.mode === 'edit' && p.record) {
      const restoreLaterDraft = this.captureLaterDraft();
      this.editBase = p.record;
      this.fill(p.record);
      this.draft.captureBaseline(this.draftValue());
      this.restoreIntent(p);
      restoreLaterDraft();
    }
    this.pending.set(null);
    this.state.set('ready');
    this.message.set('Base vigente consultada. Revise e confirme novamente.');
  }
  private restoreIntent(p: Pending): void {
    if (p.mode === 'create' || p.mode === 'edit') {
      this.form.patchValue({
        ...p.body,
        semester: String(p.body.semester ?? p.record?.semester ?? ''),
      });
      if (p.mode === 'create') {
        this.selected = p.body.studentIds ?? [];
        this.meetings = p.body.meetings ?? [];
      }
    } else if (p.mode === 'addMeeting' && p.meeting) {
      this.meetingForm.setValue(p.meeting);
    } else if (p.mode === 'student' && p.add) {
      this.studentControl.setValue(p.target ?? '');
    }
  }

  private async readPendingAcademicLesson(p: Pending): Promise<Lesson | null> {
    const lessonId = p.record!.id;
    const resource = p.academic!.resource;
    const authorization: Observable<Envelope<AcademicAttempt | AcademicLessonSchedule>> = p.mode === 'endParticipation'
      ? this.participation.attempt(resource.id)
      : this.api.academicSchedule(lessonId);
    const [lesson, target] = await firstValueFrom(forkJoin([
      this.api.get(lessonId),
      authorization.pipe(catchError(error => [403, 404].includes(this.status(error)) ? of(null) : throwError(() => error))),
    ]));
    if (!this.valid(lesson.data, lessonId)) throw new Error('Consulta de aula incompatível.');
    if (!target) return null;
    const current = target.data;
    if (
      !current || current.id !== resource.id || current.lessonId !== lessonId ||
      current.version !== target.meta?.version ||
      ('state' in resource && (
        !('state' in current) || current.offeringId !== resource.offeringId ||
        current.journeyId !== resource.journeyId || current.studentId !== resource.studentId
      ))
    )
      throw new Error('Consulta incompatível com a operação original.');
    return lesson.data;
  }

  private clearPendingAcademicTarget(): void {
    this.pending.set(null);
    this.canStopTracking.set(false);
    this.close();
    this.error.set('O alvo da operação não está disponível no contexto atual.');
  }

  async resume() {
    const p = this.pending();
    if (!p || !this.canResumePending() || this.open()) return;
    let record = p.record;
    if (record && (p.academic || p.mode === 'edit')) {
      const generation = this.generation;
      const modal = this.modalVersion;
      const state = this.state();
      this.state.set('checking');
      this.modalLoading.set(true);
      try {
        const current = p.academic
          ? await this.readPendingAcademicLesson(p)
          : (await firstValueFrom(this.api.get(record.id))).data;
        if (generation !== this.generation || this.pending() !== p || modal !== this.modalVersion) return;
        if (!current) {
          this.clearPendingAcademicTarget();
          return;
        }
        if (!this.valid(current, record.id) || current.version < (p.confirmedVersion ?? 0))
          throw new Error('Consulta de aula incompatível.');
        record = current;
        if (state === 'verified') this.pending.set({ ...p, record: current });
        this.state.set(state);
      } catch (error) {
        if (generation !== this.generation || this.pending() !== p || modal !== this.modalVersion) return;
        if (this.rejectAuthority(error, true, p.record?.id, p)) return;
        this.state.set(state === 'unknown' ? 'unknown' : 'conflict');
        this.message.set('A releitura da aula está pendente.');
        return;
      } finally {
        if (generation === this.generation && modal === this.modalVersion) this.modalLoading.set(false);
      }
    }
    this.operationModal = this.modalVersion;
    this.mode = p.mode === 'create' || p.mode === 'edit' || p.mode === 'deactivate' ? p.mode : 'relations';
    this.record = record;
    this.editBase = record;
    if (record) this.fill(record);
    else if (!this.manager())
      this.form.controls.teacherId.setValue(this.eligible('teacher')[0]?.id || '');
    this.draft.captureBaseline(this.draftValue());
    this.restoreIntent(p);
    this.submittedDraft = this.draftValue();
    if (p.acknowledged && p.mode === 'edit') this.draft.markBaselinePending();
    this.open.set(true);
  }
  cancelRoutine() {
    if (this.open() && this.mode === 'routine') this.close();
  }

  close() {
    this.open.set(false);
    this.modalVersion++;
    this.modalLoading.set(false);
    this.draft.clear();
    this.record = null;
    this.form.reset();
    this.selected = [];
    this.meetings = [];
    this.meetingForm.reset();
    this.studentControl.reset();
    this.clearAcademicSelection();
    if (this.detachedFeedback) {
      this.state.set(this.detachedFeedback.state);
      this.message.set(this.detachedFeedback.message);
      this.detachedFeedback = null;
      return;
    }
    if (!this.pending()) {
      this.message.set('');
      this.state.set('ready');
    }
  }
  stopTracking(): void {
    if (!this.canStopTracking() || this.state() !== 'unknown') return;
    this.pending.set(null);
    this.canStopTracking.set(false);
    this.close();
  }

  private rejectAuthority(error: unknown, readingResource = false, target?: string, operation?: Pending): boolean {
    const status = this.status(error);
    if (status !== 401 && status !== 403 && (status !== 404 || !readingResource)) return false;
    const id = target ?? this.record?.id ?? this.pending()?.record?.id;
    if (id || status === 401) {
      this.loadVersion++;
      this.loading.set(false);
      this.lessons.update(rows => status === 401 ? [] : rows.filter(row => row.id !== id));
      if (status === 401) this.listState.set('denied');
      else if (this.listState() === 'loading') this.listState.set('ready');
    }
    if (operation && status !== 401 && this.open() && !this.ownsOperationEditor()) {
      this.pending.set(null);
      this.operationFeedback('ready', 'A edição anterior não está autorizada no contexto atual.');
      return true;
    }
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
