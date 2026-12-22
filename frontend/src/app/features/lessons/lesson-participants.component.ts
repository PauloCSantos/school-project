import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

type Participant = { id: string; name: string };
type OfferingOption = { id: string; label: string };
type LegacyEnrollment = { control: FormControl<string>; options: readonly Participant[] };

@Component({
  selector: 'app-lesson-participants',
  imports: [ReactiveFormsModule],
  templateUrl: './lesson-participants.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './lesson-participants.component.scss',
})
export class LessonParticipantsComponent {
  readonly offerings = input.required<readonly OfferingOption[]>();
  readonly selectedOffering = input.required<string>();
  readonly roster = input.required<readonly Participant[] | null>();
  readonly showParticipantIds = input.required<boolean>();
  readonly rosterAction = input.required<'withdraw' | 'remove' | null>();
  readonly withdrawalName = input.required<string | null>();
  readonly legacyEnrollment = input.required<LegacyEnrollment | null>();

  readonly offeringsRequested = output<void>();
  readonly offeringSelected = output<string>();
  readonly withdrawalRequested = output<string>();
  readonly withdrawalCancelled = output<void>();
  readonly withdrawalConfirmed = output<void>();
  readonly studentAdded = output<string>();
  readonly studentRemoved = output<string>();
}
