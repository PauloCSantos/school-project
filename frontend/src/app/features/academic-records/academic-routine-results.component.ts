import { MatButtonModule } from '@angular/material/button';
import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';
import type { AcademicAttempt } from '../../core/services/academic-participation-api.service';
import type { AcademicResult } from './academic-records.models';

type ResultAttempt = Pick<AcademicAttempt, 'id' | 'participationFrom' | 'state'> & {
  studentName: string;
};

@Component({
  selector: 'app-academic-routine-results',
  imports: [MatButtonModule],
  templateUrl: './academic-routine-results.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './academic-routine-results.component.scss',
})
export class AcademicRoutineResultsComponent {
  readonly attempts = input.required<readonly ResultAttempt[]>();
  readonly results = input.required<readonly AcademicResult[]>();
  readonly selectedAttemptId = input.required<string>();
  readonly selectionDisabled = input.required<boolean>();
  readonly hasOffering = input.required<boolean>();
  readonly recoveryAction = input.required<{ label: string; disabled: boolean } | null>();
  readonly attemptSelected = output<string>();
  readonly recoveryRequested = output<void>();

  protected attendanceLabel(result: AcademicResult): string {
    if (result.attendanceStatus === 'not_assessable') return 'Não apurável';
    if (result.attendanceStatus === 'pending') return 'Pendente';
    return result.attendancePercent === null ? 'Não informada' : result.attendancePercent + '%';
  }
}
