import { Component, OnInit, ElementRef, afterRenderEffect, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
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
  ],
  providers: [SchedulesCoordinator],
  templateUrl: './schedules.component.html',
  styleUrl: './schedules.component.scss',
})
export class SchedulesComponent implements OnInit {
  readonly model = inject(SchedulesCoordinator);
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private focusEditField = false;
  constructor() {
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
