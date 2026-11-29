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
import { AcademicRoutinePanelComponent } from './academic-routine-panel.component';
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
    AcademicRoutinePanelComponent,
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
            this.model.confirmingApplication()
              ? 'dialog[open] input[name="assessedOn"]:not(:disabled)'
              : 'dialog[open] input:not(:disabled):not([readonly]),dialog[open] select:not(:disabled)',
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
  readonly closurePresentation = computed<PresentationState>(() => {
    const state = this.model.closureState();
    return state === 'saving' ? 'loading' : state === 'success' ? 'ready' : state;
  });

  correctionValue(value: string | boolean) {
    return typeof value === 'boolean' ? value ? 'Presente' : 'Ausente' : value;
  }

  availableActions(kind: Kind, item: AcademicRecord): RecordAction[] {
    if (!this.model.writer() || item.state !== 'active') return [];
    const disabled = this.model.loading() || this.model.modalLoading() || !!this.model.pending() || !!this.model.closureCommand();
    if (this.model.routineOffering()?.state === 'concluded') {
      return this.model.canCorrectConcluded(item)
        ? [{ id: 'correctConcluded', label: isGrade(item) ? 'Corrigir nota concluída' : 'Corrigir presença concluída',
             disabled: disabled || !!this.model.closureCommand() }]
        : [];
    }
    const planned = isEvaluation(item) && item.applicationStatus === 'planned';
    return [
      {
        id: 'edit',
        label:
          kind === 'evaluations'
            ? planned ? 'Editar avaliação planejada' : 'Editar avaliação'
            : kind === 'grades'
              ? 'Corrigir nota'
              : 'Corrigir presença',
        disabled,
      },
      ...(planned ? [{ id: 'confirmApplication', label: 'Confirmar aplicação', disabled }] : []),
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
    if (action === 'confirmApplication') {
      this.focusField = true;
      void this.model.begin('evaluations', 'edit', item, { confirmingApplication: true });
    }
    if (action === 'correctConcluded') void this.model.beginConcludedCorrection(item);
    if (action === 'edit' || action === 'deactivate') void this.begin(kind, action, item);
  }
  begin(kind: Kind, mode: Mode, record: AcademicRecord | null = null) {
    this.focusField = mode !== 'deactivate';
    return this.model.begin(kind, mode, record);
  }
  beginHistoricalGrade(evaluationId: string) {
    this.focusField = true;
    void this.model.beginHistoricalGrade(evaluationId);
  }

  applicationStatusLabel(status?: 'planned' | 'applied') {
    return status === 'planned' ? 'Planejada' : status === 'applied' ? 'Aplicada' : '';
  }

  requirementLabel(status?: 'exempt' | 'required_pending' | 'required_recorded') {
    return status === 'exempt' ? 'Dispensada nesta tentativa'
      : status === 'required_pending' ? 'Pendente'
      : status === 'required_recorded' ? 'Registrada'
      : 'Sem classificação';
  }

  editorFocusFallback(defaultTarget: HTMLElement) {
    return this.model.confirmingApplication()
      ? this.element.nativeElement.querySelector<HTMLElement>('#routine-distribution-title') ?? defaultTarget
      : defaultTarget;
  }

  modalTitle() {
    const { mode, kind } = this.model;
    if (this.model.confirmingApplication()) return 'Confirmar aplicação';
    if (mode === 'edit' && this.model.record && isEvaluation(this.model.record)
      && this.model.record.applicationStatus === 'planned') return 'Editar avaliação planejada';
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
