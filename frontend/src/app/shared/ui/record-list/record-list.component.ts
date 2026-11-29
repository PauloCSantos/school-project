import { Component, input } from '@angular/core';

/** Projects a feature's semantic table/cards without interpreting entities or pagination. */
@Component({
  selector: 'app-record-list',
  standalone: true,
  template: `
    <section [attr.aria-label]="label()" [attr.aria-busy]="state() === 'loading'">
      <ng-content select="[listHeader]" />
      @if (state() === 'ready') {
        <div
          class="record-scroll"
          tabindex="0"
          role="region"
          [attr.aria-label]="label() + ': registros'"
        >
          <ng-content />
        </div>
      } @else {
        <div class="list-state" role="status"><ng-content select="[listState]" /></div>
      }
      <div class="list-pagination"><ng-content select="[listPagination]" /></div>
    </section>
  `,
  styles: [
    `
      :host,
      section {
        display: block;
        min-width: 0;
      }
      .record-scroll {
        overflow-x: auto;
        border: 1px solid var(--color-border);
        border-radius: var(--radii-md);
        background: var(--color-surface);
        margin: 20px 0;
      }
      .record-scroll:focus-visible {
        outline: 3px solid var(--color-focus);
        outline-offset: 3px;
      }
      .list-state {
        padding: 24px 0;
        color: var(--color-muted);
      }
      .list-pagination {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
      }
    `,
  ],
})
export class RecordListComponent {
  readonly label = input.required<string>();
  readonly state = input<'ready' | 'loading' | 'empty' | 'error' | 'denied' | 'expired'>('ready');
}
