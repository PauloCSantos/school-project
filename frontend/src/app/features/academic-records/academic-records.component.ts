import { Component, OnInit, ElementRef, afterRenderEffect, computed, inject } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { ContextBadgeComponent } from '../../shared/ui/context-badge/context-badge.component';
import { RecordListComponent } from '../../shared/ui/record-list/record-list.component';
import { ListFilterComponent } from '../../shared/ui/list-filter/list-filter.component';
import { RecordModalComponent } from '../../shared/ui/record-modal/record-modal.component';
import {
  RecordAction,
  RecordActionsComponent,
} from '../../shared/ui/record-actions/record-actions.component';
import {
  PresentationState,
  StateBannerComponent,
} from '../../shared/ui/state-banner/state-banner.component';
import { AcademicRecordsCoordinator, Mode } from './academic-records.coordinator';
import {
  AcademicRecord,
  Kind,
  isAttendance,
  isEvaluation,
  isGrade,
} from './academic-records.models';

@Component({
  selector: 'app-academic-records',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    ContextBadgeComponent,
    RecordListComponent,
    ListFilterComponent,
    RecordModalComponent,
    RecordActionsComponent,
    StateBannerComponent,
  ],
  providers: [AcademicRecordsCoordinator],
  templateUrl: './academic-records.component.html',
  styleUrl: './academic-records.component.scss',
})
export class AcademicRecordsComponent implements OnInit {
  readonly model = inject(AcademicRecordsCoordinator);
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly kinds: Kind[] = ['evaluations', 'grades', 'attendance-occurrences'];
  readonly isEvaluation = isEvaluation;
  readonly isGrade = isGrade;
  readonly isAttendance = isAttendance;
  private focusField = false;
  readonly presentation = computed<PresentationState>(() =>
    this.model.modalLoading() || ['saving', 'checking'].includes(this.model.state())
      ? 'loading'
      : this.model.state() === 'unknown'
        ? 'unknown'
        : this.model.state() === 'conflict'
          ? 'conflict'
          : 'ready',
  );
  constructor() {
    afterRenderEffect(() => {
      if (this.model.open() && !this.model.modalLoading() && this.focusField) {
        queueMicrotask(() => {
          if (!this.focusField || !this.model.open() || this.model.modalLoading()) return;
          const field = this.element.nativeElement.querySelector<HTMLElement>(
            'dialog[open] input:not(:disabled):not([readonly]),dialog[open] select:not(:disabled)',
          );
          if (field) {
            field.focus();
            this.focusField = document.activeElement !== field;
          }
        });
      }
    });
  }
  ngOnInit() {
    void this.model.load();
  }
  changeContext() {
    this.auth.logout().subscribe();
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  availableActions(kind: Kind, item: AcademicRecord): RecordAction[] {
    if (!this.model.writer() || item.state !== 'active') return [];
    const disabled = this.model.loading() || this.model.modalLoading() || !!this.model.pending();
    return [
      {
        id: 'edit',
        label:
          kind === 'evaluations'
            ? 'Editar avaliação'
            : kind === 'grades'
              ? 'Corrigir nota'
              : 'Corrigir presença',
        disabled,
      },
      ...(kind === 'attendance-occurrences'
        ? []
        : [
            {
              id: 'deactivate',
              label: 'Inativar ' + (kind === 'evaluations' ? 'avaliação' : 'nota'),
              tone: 'danger' as const,
              disabled,
            },
          ]),
    ];
  }
  actionLabel(_kind: Kind, item: AcademicRecord) {
    return (
      (isEvaluation(item)
        ? item.type + ' · ' + this.model.displayName(item.teacher)
        : this.model.displayName(item.student) +
          (isAttendance(item) ? ' · ' + item.occurredOn + ' · ' + item.startTime : '')) +
      ' · ' +
      item.id
    );
  }
  runAction(kind: Kind, action: string, item: AcademicRecord) {
    if (!this.availableActions(kind, item).some((x) => x.id === action && !x.disabled)) return;
    if (action === 'edit' || action === 'deactivate') void this.begin(kind, action, item);
  }
  begin(kind: Kind, mode: Mode, record: AcademicRecord | null = null) {
    this.focusField = mode !== 'deactivate';
    return this.model.begin(kind, mode, record);
  }
  modalTitle() {
    const { mode, kind } = this.model;
    return mode === 'create'
      ? kind === 'grades'
        ? 'Lançar nota'
        : kind === 'evaluations'
          ? 'Criar avaliação'
          : 'Registrar presença'
      : mode === 'edit'
        ? kind === 'grades'
          ? 'Corrigir nota'
          : kind === 'evaluations'
            ? 'Editar avaliação'
            : 'Corrigir presença'
        : mode === 'entries'
          ? 'Corrigir presença'
          : 'Inativar ' + this.model.title();
  }
}
