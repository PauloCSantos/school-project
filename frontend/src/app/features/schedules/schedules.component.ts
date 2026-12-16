import {
  Component, DestroyRef, ElementRef, Injector, OnInit, afterNextRender, afterRenderEffect, computed, inject, signal,
} from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService } from '../../core/services/auth.service';
import { ContextBadgeComponent } from '../../shared/ui/context-badge/context-badge.component';
import { RecordListComponent } from '../../shared/ui/record-list/record-list.component';
import { RecordModalComponent } from '../../shared/ui/record-modal/record-modal.component';
import {
  RecordAction,
  RecordActionsComponent,
} from '../../shared/ui/record-actions/record-actions.component';
import {
  PresentationState,
  StateBannerComponent,
} from '../../shared/ui/state-banner/state-banner.component';
import { DisplayReference } from '../users';
import { SchedulesCoordinator, Mode } from './schedules.coordinator';
import { Schedule, EligibleLesson } from './schedules-api.service';
import { ScheduleHoursComponent } from './schedule-hours.component';

type ConsultationOrigin = { journeyId: string; obligationId: string; authorityId: string };
type ConsultationAuthority = { id: string; generation: number; organizationId: string; role: string };
// An entry must belong to this live session. A reload has no authority to restore an old selection.
const consultationAuthorities = new WeakMap<AuthService, ConsultationAuthority>();
const canonicalId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function consultationOrigin(state: unknown): ConsultationOrigin | null {
  if (!state || typeof state !== 'object' || !('gradesConsultationOrigin' in state)) return null;
  const origin = state.gradesConsultationOrigin;
  if (!origin || typeof origin !== 'object' || !('journeyId' in origin) || !('obligationId' in origin) ||
      !('authorityId' in origin) || typeof origin.authorityId !== 'string' ||
      typeof origin.journeyId !== 'string' || typeof origin.obligationId !== 'string' ||
      !canonicalId.test(origin.journeyId) || !canonicalId.test(origin.obligationId) ||
      !canonicalId.test(origin.authorityId)) return null;
  return { journeyId: origin.journeyId, obligationId: origin.obligationId, authorityId: origin.authorityId };
}

@Component({
  selector: 'app-schedules',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    ContextBadgeComponent,
    RecordListComponent,
    RecordModalComponent,
    RecordActionsComponent,
    StateBannerComponent,
    ScheduleHoursComponent,
  ],
  providers: [SchedulesCoordinator],
  templateUrl: './schedules.component.html',
  styleUrl: './schedules.component.scss',
})
export class SchedulesComponent implements OnInit {
  readonly model = inject(SchedulesCoordinator);
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  readonly restoredConsultation = signal(false);
  readonly hoursScheduleId = signal<string | null>(null);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private focusEditField = false;
  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed(this.destroy)).subscribe(() => {
      consultationAuthorities.delete(this.auth);
      this.clearConsultationOrigin();
      this.restoredConsultation.set(false);
      this.hoursScheduleId.set(null);
    });
    // Detail arrives after the shared shell opens with disabled fields. Apply the
    // feature's initial field focus once it becomes available, once per opening.
    afterRenderEffect(() => {
      if (this.open() && !this.modalLoading() && this.focusEditField) {
        queueMicrotask(() => {
          if (!this.focusEditField || !this.open() || this.modalLoading() || this.mode !== 'edit')
            return;
          const field = this.element.nativeElement.querySelector<HTMLSelectElement>(
            'dialog[open] select[name="curriculumId"]',
          );
          if (field && !field.matches(':disabled')) {
            field.focus();
            this.focusEditField = document.activeElement !== field;
          }
        });
      }
    });
  }
  readonly manager = this.model.manager;
  readonly student = this.model.student;
  readonly allowed = this.model.allowed;
  readonly schedules = this.model.schedules;
  readonly curricula = this.model.curricula;
  readonly subjects = this.model.subjects;
  readonly lessons = this.model.lessons;
  readonly profiles = this.model.profiles;
  readonly catalogError = this.model.catalogError;
  readonly members = this.model.members;
  readonly loading = this.model.loading;
  readonly modalLoading = this.model.modalLoading;
  readonly error = this.model.error;
  readonly message = this.model.message;
  readonly messageTone = this.model.messageTone;
  readonly open = this.model.open;
  readonly state = this.model.state;
  readonly pending = this.model.pending;
  readonly options = this.model.options;
  readonly period = this.model.period;
  readonly next = this.model.next;
  readonly pageIndex = this.model.pageIndex;
  readonly locked = this.model.locked;
  readonly days = this.model.days;
  readonly form = this.model.form;
  readonly presentation = computed<PresentationState>(() =>
    this.modalLoading() || ['saving', 'checking'].includes(this.state())
      ? 'loading'
      : this.state() === 'unknown'
        ? 'unknown'
        : this.state() === 'conflict'
          ? 'conflict'
          : 'ready',
  );
  ngOnInit() {
    void this.load();
    const origin = consultationOrigin(this.location.getState());
    if (origin) void this.restoreConsultation(origin);
    else this.clearConsultationOrigin();
  }

  consultObligation(obligationId: string) {
    const journeyId = this.model.journey()?.id;
    if (!journeyId || !this.allowed() || this.model.academicBusy() ||
        !this.model.obligations().some(({ id }) => id === obligationId)) return;
    const context = this.auth.context();
    if (!context || !this.auth.isCurrent(this.auth.sessionSelection())) return;
    let authority = this.currentConsultationAuthority();
    if (!authority) {
      authority = {
        id: crypto.randomUUID(),
        generation: this.auth.generation,
        organizationId: context.organizationId,
        role: context.role,
      };
      consultationAuthorities.set(this.auth, authority);
    }
    const state = this.location.getState();
    this.location.replaceState(this.location.path(true), '', {
      ...(state && typeof state === 'object' ? state : {}),
      gradesConsultationOrigin: { journeyId, obligationId, authorityId: authority.id },
    });
    void this.router.navigate(['/consulta-academica'], { queryParams: { journeyId, obligationId } });
  }

  private currentConsultationAuthority(): ConsultationAuthority | null {
    const authority = consultationAuthorities.get(this.auth);
    const context = this.auth.context();
    return authority && context && authority.generation === this.auth.generation &&
      authority.organizationId === context.organizationId && authority.role === context.role &&
      this.auth.isCurrent(this.auth.sessionSelection()) ? authority : null;
  }

  private clearConsultationOrigin(): void {
    const state = this.location.getState();
    if (state && typeof state === 'object' && 'gradesConsultationOrigin' in state) {
      const cleaned = { ...state };
      delete cleaned.gradesConsultationOrigin;
      this.location.replaceState(this.location.path(true), '', cleaned);
    }
  }

  private async restoreConsultation(origin: ConsultationOrigin) {
    const generation = this.auth.generation;
    const active = () => !this.destroy.destroyed && generation === this.auth.generation;
    const current = () => active() && this.currentConsultationAuthority()?.id === origin.authorityId;
    if (!current()) {
      this.clearConsultationOrigin();
      this.focusAfterConsultation(active);
      return;
    }
    await this.model.loadJourneys();
    if (!current()) return;
    const authorized = await this.model.selectJourney(origin.journeyId, {
      obligationId: origin.obligationId,
      isCurrent: current,
    });
    if (!current()) return;
    this.restoredConsultation.set(authorized === true);
    if (!authorized) this.clearConsultationOrigin();
    this.focusAfterConsultation(current, authorized ? origin : undefined);
  }

  private focusAfterConsultation(current: () => boolean, origin?: ConsultationOrigin): void {
    afterNextRender(() => {
      if (!current()) return;
      const root = this.element.nativeElement;
      const trigger = origin && this.model.journey()?.id === origin.journeyId &&
        this.model.obligations().some(({ id }) => id === origin.obligationId)
        ? root.querySelector<HTMLElement>('[data-grade-obligation="' + origin.obligationId + '"]:not(:disabled)')
        : null;
      (trigger ?? root.querySelector<HTMLElement>('[data-schedules-title]'))?.focus();
    }, { injector: this.injector });
  }
  scheduleLessons(schedule: Schedule) {
    return schedule.lessonIds.flatMap((id) => {
      const lesson = this.lesson(id);
      return lesson ? [lesson] : [];
    });
  }
  changeContext() {
    this.auth.logout().subscribe();
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  get mode() {
    return this.model.mode;
  }
  get record() {
    return this.model.record;
  }
  availableActions(item: Schedule): RecordAction[] {
    if (item.state !== 'active') return [];
    const disabled = this.loading() || this.modalLoading() || !!this.pending();
    if (this.student()) return [{ id: 'enroll', label: 'Ver aulas disponíveis', disabled }];
    if (!this.manager()) return [];
    return [
      { id: 'edit', label: 'Editar grade', disabled },
      { id: 'compose', label: 'Compor aulas', disabled },
      { id: 'deactivate', label: 'Inativar grade', tone: 'danger', disabled },
    ];
  }
  actionLabel(item: Schedule) {
    return this.displayName(item.student) + ' · ' + item.id;
  }
  runAction(action: string, item: Schedule) {
    if (!this.availableActions(item).some((x) => x.id === action && !x.disabled)) return;
    if (action === 'edit' || action === 'compose' || action === 'enroll' || action === 'deactivate')
      void this.begin(action, item);
  }
  title() {
    return this.mode === 'enroll'
      ? 'Aulas disponíveis'
      : this.mode === 'create'
        ? 'Criar grade'
        : this.mode === 'edit'
          ? 'Editar grade'
          : this.mode === 'compose'
            ? 'Compor aulas da grade'
            : 'Inativar grade';
  }
  academicTitle(mode: NonNullable<ReturnType<SchedulesCoordinator['academicEditor']>>) {
    return {
      ingresso: 'Registrar ingresso',
      enquadramento: 'Ajustar enquadramento',
      inclusao: 'Incluir disciplina futura',
      matricula: 'Criar tentativa',
      participacao: 'Revisar participação',
      reconhecimento: 'Registrar reconhecimento integral',
      'revisao-reconhecimento': 'Revisar reconhecimento',
      'nota-entrada': 'Nota de entrada parcial',
    }[mode];
  }
  curriculum(id: string) {
    return this.model.curriculum(id);
  }
  lesson(id: string) {
    return this.model.lesson(id);
  }
  subject(id: string) {
    return this.model.subject(id);
  }
  displayName(reference: DisplayReference | undefined) {
    return this.model.displayName(reference);
  }
  name(id: string) {
    return this.model.name(id);
  }
  students() {
    return this.model.students();
  }
  availableCurricula() {
    return this.model.availableCurricula();
  }
  compositionLessons() {
    return this.model.compositionLessons();
  }
  load() {
    return this.model.load();
  }
  begin(mode: Mode, record: Schedule | null = null) {
    this.focusEditField = mode === 'edit';
    return this.model.begin(mode, record);
  }
  catalog(index: number) {
    return this.model.catalog(index);
  }
  page(delta: number) {
    return this.model.page(delta);
  }
  enroll(lesson: EligibleLesson) {
    return this.model.enroll(lesson);
  }
  relation(id: string, add: boolean) {
    return this.model.relation(id, add);
  }
  deactivate() {
    return this.model.deactivate();
  }
  check() {
    return this.model.check();
  }
  review() {
    return this.model.review();
  }
  resume() {
    return this.model.resume();
  }
  close() {
    return this.model.close();
  }
  submit() {
    return this.model.submit();
  }
  toggle(id: string, event: Event) {
    if (event.target instanceof HTMLInputElement) this.model.toggle(id, event.target.checked);
  }
}
