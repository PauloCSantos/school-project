import { Component, input, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: 'app-context-badge',
  standalone: true,
  template: `<span class="context-badge" aria-label="Contexto atual"
    >{{ organization() }} · {{ role() }}</span
  >`,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      :host {
        display: inline-block;
        min-width: 0;
      }
      .context-badge {
        display: inline-block;
        max-width: 100%;
        overflow-wrap: anywhere;
        padding: 6px 12px;
        border: 1px solid var(--color-border);
        border-radius: var(--radii-pill);
        background: var(--context-badge-background, var(--color-surface));
        color: var(--color-text);
        font-size: var(--context-badge-font-size, var(--font-caption));
      }
    `,
  ],
})
export class ContextBadgeComponent {
  readonly organization = input.required<string>();
  readonly role = input.required<string>();
}
