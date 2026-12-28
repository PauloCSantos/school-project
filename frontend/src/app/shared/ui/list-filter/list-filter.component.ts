import { Component, ViewEncapsulation, computed, input, output, ChangeDetectionStrategy } from '@angular/core';

/** Controls and validation are projected by the feature's typed Reactive Form. */
@Component({
  selector: 'app-list-filter',
  standalone: true,
  // Match the feature-owned controls projected into this form.
  encapsulation: ViewEncapsulation.None,
  template: `
    <form
      class="list-filter"
      [attr.aria-label]="label()"
      [attr.aria-busy]="busy() || null"
      (submit)="submit($event)"
    >
      <fieldset [disabled]="unavailable()">
        <ng-content />
        <div class="filter-actions">
          <button type="submit">Filtrar</button>
          <button type="button" (click)="clear()">Limpar filtros</button>
        </div>
      </fieldset>
    </form>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      app-list-filter {
        display: block;
        min-inline-size: 0;
      }
      app-list-filter .list-filter fieldset {
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-md);
        align-items: flex-end;
        border: 0;
        padding: 0;
        margin: var(--spacing-md) 0;
        min-inline-size: 0;
      }
      app-list-filter .list-filter .filter-actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-sm);
        min-inline-size: 0;
      }
      app-list-filter .list-filter label {
        max-inline-size: 100%;
        overflow-wrap: anywhere;
      }
      app-list-filter .list-filter :is(input, select, textarea) {
        min-inline-size: 0;
      }
      app-list-filter .list-filter :is(input, textarea)[readonly],
      app-list-filter .list-filter :is(input, select, textarea):disabled {
        background: var(--color-background);
        color: var(--color-muted);
        border-color: var(--color-border);
      }
      app-list-filter .list-filter :is(input, textarea)[readonly] {
        border-style: dashed;
      }
      app-list-filter .list-filter :is(input, select, textarea)[aria-invalid='true']:enabled {
        border-color: var(--color-error);
        box-shadow: inset 0 0 0 1px var(--color-error);
      }
      app-list-filter .list-filter .filter-actions button {
        box-sizing: border-box;
        min-block-size: var(--target-min, 44px);
        min-inline-size: var(--target-min, 44px);
        max-inline-size: 100%;
        padding: var(--spacing-sm) var(--spacing-md);
        border: 1px solid var(--color-control-border);
        border-radius: var(--radii-sm);
        background: var(--color-surface);
        color: var(--color-text);
        font: inherit;
        font-weight: var(--weight-semibold);
        cursor: pointer;
        overflow-wrap: anywhere;
      }
      app-list-filter .list-filter .filter-actions button:focus-visible {
        outline: var(--focus-width, 3px) solid var(--color-focus);
        outline-offset: var(--focus-offset, 3px);
      }
      app-list-filter .list-filter .filter-actions button[type='submit']:enabled {
        background: var(--color-primary);
        color: var(--color-on-primary);
        border-color: var(--color-primary);
      }
      app-list-filter .list-filter .filter-actions button:enabled:hover {
        border-color: currentColor;
      }
      app-list-filter .list-filter .filter-actions button:enabled:active {
        box-shadow: inset 0 0 0 2px currentColor;
      }
      app-list-filter .list-filter .filter-actions button:disabled {
        background: var(--color-background);
        color: var(--color-muted);
        border-color: var(--color-border);
        cursor: default;
      }
      app-list-filter .list-filter[aria-busy='true'] .filter-actions button:disabled {
        cursor: progress;
      }
    `,
  ],
})
export class ListFilterComponent {
  readonly label = input('Filtros da listagem');
  readonly disabled = input(false);
  readonly busy = input(false);
  readonly unavailable = computed(() => this.disabled() || this.busy());
  readonly filterSubmitted = output<void>();
  readonly clearRequested = output<void>();
  submit(event: Event): void {
    event.preventDefault();
    if (!this.unavailable()) this.filterSubmitted.emit();
  }
  clear(): void {
    if (!this.unavailable()) this.clearRequested.emit();
  }
}
