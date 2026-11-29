import { Component, input, output } from '@angular/core';

/** Controls and validation are projected by the feature's typed Reactive Form. */
@Component({
  selector: 'app-list-filter',
  standalone: true,
  template: `
    <form class="list-filter" [attr.aria-label]="label()" (submit)="submit($event)">
      <fieldset [disabled]="disabled()">
        <ng-content />
        <div class="filter-actions">
          <button type="submit">Filtrar</button>
          <button type="button" (click)="clearRequested.emit()">Limpar filtros</button>
        </div>
      </fieldset>
    </form>
  `,
  styles: [
    `
      :host {
        display: block;
      }
      fieldset {
        display: flex;
        flex-wrap: wrap;
        gap: 16px;
        align-items: end;
        border: 0;
        padding: 0;
        margin: 16px 0;
        min-width: 0;
      }
      .filter-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      button {
        min-height: 44px;
        padding: 8px 14px;
        border: 1px solid var(--color-control-border);
        border-radius: var(--radii-sm);
        background: var(--color-surface);
        color: var(--color-text);
        font: inherit;
        cursor: pointer;
      }
      button:focus-visible {
        outline: 3px solid var(--color-focus);
        outline-offset: 3px;
      }
      button[type='submit'] {
        background: var(--color-primary);
        color: var(--color-on-primary);
        border-color: var(--color-primary);
      }
      button:disabled {
        opacity: 0.6;
        cursor: default;
      }
    `,
  ],
})
export class ListFilterComponent {
  readonly label = input('Filtros da listagem');
  readonly disabled = input(false);
  readonly filterSubmitted = output<void>();
  readonly clearRequested = output<void>();
  submit(event: Event): void {
    event.preventDefault();
    if (!this.disabled()) this.filterSubmitted.emit();
  }
}
