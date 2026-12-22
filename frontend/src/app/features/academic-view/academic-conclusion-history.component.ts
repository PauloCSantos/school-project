import { MatButtonModule } from '@angular/material/button';
import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';
import { StateBannerComponent } from '../../shared/ui/state-banner/state-banner.component';
import type { PresentationState } from '../../shared/ui/state-banner/state-banner.component';
import type { ConclusionEvent, ConclusionState } from './academic-view-api.service';

@Component({
  selector: 'app-academic-conclusion-history',
  imports: [MatButtonModule, StateBannerComponent],
  templateUrl: './academic-conclusion-history.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './academic-conclusion-history.component.scss',
})
export class AcademicConclusionHistoryComponent {
  readonly validity = input.required<string | null>();
  readonly decisionPending = input.required<boolean>();
  readonly decisionDisabled = input.required<boolean>();
  readonly decisionFeedback = input.required<string>();
  readonly entries = input.required<readonly ConclusionEvent[]>();
  readonly labels = input.required<Readonly<Record<ConclusionState, string>>>();
  readonly notice = input.required<{ state: PresentationState; message: string }>();
  readonly next = input.required<string | null>();
  readonly decisionRequested = output<void>();
  readonly historyRequested = output<string | undefined>();
}
