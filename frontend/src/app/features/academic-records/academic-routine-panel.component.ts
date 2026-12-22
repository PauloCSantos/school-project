import { MatButtonModule } from '@angular/material/button';
import { Component, computed, effect, inject, input, output, untracked, ChangeDetectionStrategy } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import {
  RecordAction,
  RecordActionsComponent,
} from '../../shared/ui/record-actions/record-actions.component';
import { RecordModalComponent } from '../../shared/ui/record-modal/record-modal.component';
import { StateBannerComponent } from '../../shared/ui/state-banner/state-banner.component';
import type { AcademicAttempt } from '../../core/services/academic-participation-api.service';
import type { Offering } from '../academic-structure';
import type { Lesson } from '../lessons';
import type {
  AcademicOccurrence,
  Evaluation,
  Grade,
} from './academic-records.models';
import { AcademicRoutineResultsComponent } from './academic-routine-results.component';
import { AcademicRoutineCoordinator } from './academic-routine.coordinator';

const weekdays: Record<string, string> = {
  monday: 'Segunda-feira',
  tuesday: 'Terça-feira',
  wednesday: 'Quarta-feira',
  thursday: 'Quinta-feira',
  friday: 'Sexta-feira',
  saturday: 'Sábado',
  sunday: 'Domingo',
};

@Component({
  selector: 'app-academic-routine-panel',
  imports: [
    MatButtonModule,
    ReactiveFormsModule,
    StateBannerComponent,
    RecordActionsComponent,
    RecordModalComponent,
    AcademicRoutineResultsComponent,
  ],
  providers: [AcademicRoutineCoordinator],
  templateUrl: './academic-routine-panel.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './academic-routine-panel.component.scss',
})
export class AcademicRoutinePanelComponent {
  readonly lesson = input<Lesson | null>(null);
  readonly entryOffering = input<Offering | null>(null);
  readonly entryUnavailable = output<void>();
  readonly scopeUnavailable = output<string>();
  readonly role = input<string | null>(null);
  readonly evaluations = input<readonly Evaluation[]>([]);
  readonly grades = input<readonly Grade[]>([]);
  readonly routineScope = output<{
    lessonId: string | null;
    offering: Offering | null;
    attempts: readonly AcademicAttempt[];
    occurrences: readonly AcademicOccurrence[];
  }>();
  readonly routineWritable = output<boolean>();
  readonly recordsVersion = input(0);
  readonly administrationPending = input(false);
  readonly pendingEvaluationId = input<string>();
  readonly routineBusy = output<boolean>();
  readonly routineCommitted = output<void>();
  readonly evaluationAction = output<{
    evaluation: Evaluation;
    action: 'edit' | 'confirmApplication';
  }>();
  protected readonly routine = inject(AcademicRoutineCoordinator);
  protected readonly sharedClosure = computed(() =>
    this.routine.writer() &&
    this.routine.offering()?.state === 'open' &&
    this.routine.offeringDetails().some(({ state }) => state === 'concluded'),
  );

  constructor() {
    effect(() => {
      const lessonId = this.routine.inaccessibleLesson();
      if (lessonId) this.scopeUnavailable.emit(lessonId);
    });
    effect(() => this.routine.administrationPending.set(this.administrationPending()));
    effect(() => this.routineBusy.emit(this.routine.state() !== 'ready' || this.routine.recoveryOpen()));
    effect(() => {
      const lesson = this.lesson();
      const entryOffering = this.entryOffering();
      if (this.routine.canSwitchScope() && (!lesson || lesson.id !== this.routine.inaccessibleLesson())) {
        untracked(() => {
          void this.routine.selectLesson(lesson, entryOffering).then(() => {
            if (entryOffering && lesson && lesson.id === this.lesson()?.id &&
                entryOffering.id === this.entryOffering()?.id &&
                !this.routine.offering()) this.entryUnavailable.emit();
          });
        });
      }
    });
    effect(() => {
      const evaluations = this.evaluations();
      const grades = this.grades();
      untracked(() => this.routine.setRecords(evaluations, grades));
    });
    effect(() => {
      if (this.recordsVersion() > 0) {
        untracked(() => void this.routine.refresh());
      }
    });
    effect(() => {
      const offering = this.routine.offering();
      const attempts = this.routine.attempts();
      this.routineScope.emit({
        lessonId: this.routine.lesson()?.id ?? null,
        offering,
        attempts,
        occurrences: this.routine.occurrences(),
      });
    });
    effect(() => this.routineWritable.emit(this.routine.canWrite()));
    effect(() => {
      if (this.routine.committed() > 0) this.routineCommitted.emit();
    });
  }

  protected studentName(id: string) {
    return (
      this.lesson()?.students.find((student) => student.id === id)?.displayName ??
      this.grades().find((grade) => grade.studentId === id)?.student.displayName ??
      id
    );
  }

  protected evaluationName(id: string) {
    return this.evaluations().find((evaluation) => evaluation.id === id)?.type ?? id;
  }

  protected weekday(day: string) {
    return weekdays[day] ?? day;
  }

  protected occurrenceTime(occurrence: AcademicOccurrence) {
    const { startMinute } = occurrence;
    return (
      Math.floor(startMinute / 60)
        .toString()
        .padStart(2, '0') +
      ':' +
      (startMinute % 60).toString().padStart(2, '0')
    );
  }

  protected readonly resultAttempts = computed(() =>
    this.routine.attempts().map(({ id, studentId, participationFrom, state }) => ({
      id,
      studentName: this.studentName(studentId),
      participationFrom,
      state,
    })),
  );

  protected readonly resultRecoveryAction = computed(() => {
    if (!this.routine.writer() || !this.routine.selectedAttempt()) return null;
    if (!this.routine.canResumeRecovery()) {
      return { label: 'Recuperação', disabled: !this.routine.canOpenRecovery() };
    }
    if (this.routine.state() !== 'unknown') {
      return { label: 'Recarregar e revisar', disabled: false };
    }
    return {
      label: this.routine.currentReadPending() ? 'Atualizar dados vigentes' : 'Consultar recibo',
      disabled: false,
    };
  });

  protected requestResultRecovery(): void {
    if (this.routine.canResumeRecovery()) {
      void this.routine.recover();
    } else {
      void this.routine.openRecovery();
    }
  }

  protected evaluation(id: string) {
    return this.evaluations().find((evaluation) => evaluation.id === id);
  }

  protected evaluationActions(evaluationId: string): RecordAction[] {
    return this.pendingEvaluationId() === evaluationId
      ? this.plannedActions.map(action => ({ ...action, disabled: true }))
      : this.plannedActions;
  }

  private readonly plannedActions: RecordAction[] = [
    { id: 'edit', label: 'Editar avaliação planejada' },
    { id: 'confirmApplication', label: 'Confirmar aplicação' },
  ];

  protected civilDate(date: string) {
    const [year, month, day] = date.split('-');
    return [day, month, year].join('/');
  }

  protected emitEvaluationAction(evaluation: Evaluation, action: string) {
    if (action === 'edit' || action === 'confirmApplication') {
      this.evaluationAction.emit({ evaluation, action });
    }
  }
}
