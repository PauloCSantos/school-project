import { Component, input, ChangeDetectionStrategy } from '@angular/core';

type RecordListState = 'ready' | 'loading' | 'empty' | 'error' | 'denied' | 'expired';

const stateMessage: Record<RecordListState, string> = {
  ready: '',
  loading: 'Carregando registros…',
  empty: 'Nenhum registro encontrado.',
  error: 'Não foi possível consultar os registros.',
  denied: 'Consulta aos registros recusada.',
  expired: 'A consulta expirou.',
};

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
      }
    </section>
    <div
      [class.list-state]="state() !== 'ready'"
      [attr.data-state]="state()"
      role="status"
      aria-atomic="true"
    >
      @if (state() !== 'ready') {
        <ng-content select="[listState]">{{ messages[state()] }}</ng-content>
      }
    </div>
    <div class="list-pagination"><ng-content select="[listPagination]" /></div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      :host,
      section {
        display: block;
        min-inline-size: 0;
        max-inline-size: 100%;
      }
      .record-scroll {
        max-inline-size: 100%;
        overflow-x: auto;
        overscroll-behavior-inline: contain;
        border: 1px solid var(--color-border);
        border-radius: var(--radii-sm);
        background: var(--color-surface);
        margin: calc(var(--spacing-md) + var(--spacing-xs)) 0;
      }
      .record-scroll:focus-visible {
        outline: var(--focus-width, 3px) solid var(--color-focus);
        outline-offset: var(--focus-offset, 3px);
      }
      .list-state {
        padding: var(--spacing-lg) 0;
        overflow-wrap: anywhere;
        color: var(--color-muted);
      }
      .list-pagination {
        display: flex;
        flex-wrap: wrap;
        gap: calc(var(--spacing-sm) + var(--spacing-xs));
      }
    `,
  ],
})
export class RecordListComponent {
  readonly label = input.required<string>();
  readonly state = input<RecordListState>('ready');
  protected readonly messages = stateMessage;
}
