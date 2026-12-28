import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';
import { RecordListComponent } from '../../shared/ui/record-list/record-list.component';
import { StateBannerComponent } from '../../shared/ui/state-banner/state-banner.component';
import type { Offering, OfferingLesson } from './academic.models';

type OfferingRow = { offering: Offering; label: string };
type OfferingDetails = OfferingRow & { policyStatus: string; policySummary: string | null };

@Component({
  selector: 'app-academic-offerings-list',
  imports: [RecordListComponent, StateBannerComponent],
  templateUrl: './academic-offerings-list.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './academic-offerings-list.component.scss',
})
export class AcademicOfferingsListComponent {
  readonly rows = input.required<readonly OfferingRow[]>();
  readonly state = input.required<'loading' | 'error' | 'ready' | 'empty'>();
  readonly selection = input.required<OfferingDetails | null>();
  readonly lessons = input.required<readonly OfferingLesson[]>();
  readonly lessonsLoading = input.required<boolean>();
  readonly canManage = input.required<boolean>();
  readonly canCreate = input.required<boolean>();

  readonly offeringSelected = output<Offering>();
  readonly createRequested = output<void>();
  readonly associationRequested = output<void>();
}
