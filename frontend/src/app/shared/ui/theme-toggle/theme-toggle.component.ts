import { Component, computed, inject, input, ChangeDetectionStrategy } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { ThemeService } from '../../../core/services/theme.service';

@Component({
  selector: 'app-theme-toggle',
  imports: [MatButtonModule],
  template: `
    <button
      matButton="outlined"
      type="button"
      [class.dark]="dark()"
      [attr.aria-describedby]="descriptionId()"
      (click)="toggle()"
    >
      <span class="symbol" aria-hidden="true" [class.dark]="dark()"></span>
      {{ dark() ? 'Modo escuro' : 'Modo claro' }}
    </button>
    <span [id]="descriptionId()" hidden>
      {{ dark() ? 'Alternar para o modo claro' : 'Alternar para o modo escuro' }}
    </span>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: `
    :host {
      display: inline-flex;
      min-inline-size: 0;
      max-inline-size: 100%;
    }
    button[matButton] {
      max-inline-size: 100%;
      min-block-size: var(--target-min);
      block-size: auto;
      padding-block: var(--spacing-xs);
      padding-inline: min(var(--spacing-md), 8vw);
      font-size: var(--font-body);
      color: var(--color-text);
      background-color: var(--color-surface);
      white-space: normal;
      overflow-wrap: anywhere;
    }
    button[matButton].dark {
      color: var(--color-on-selected);
      background-color: var(--color-selected);
    }
    .symbol {
      display: inline-grid;
      place-items: center;
      inline-size: 1.125em;
      block-size: 1.125em;
      margin-inline-end: var(--spacing-xs);
    }
    .symbol::before {
      inline-size: 0.45em;
      block-size: 0.45em;
      border-radius: 50%;
      background: currentColor;
      box-shadow:
        0 -0.4em 0 -0.15em currentColor,
        0.28em -0.28em 0 -0.15em currentColor,
        0.4em 0 0 -0.15em currentColor,
        0.28em 0.28em 0 -0.15em currentColor,
        0 0.4em 0 -0.15em currentColor,
        -0.28em 0.28em 0 -0.15em currentColor,
        -0.4em 0 0 -0.15em currentColor,
        -0.28em -0.28em 0 -0.15em currentColor;
      content: '';
    }
    .symbol.dark::before {
      inline-size: 0.72em;
      block-size: 0.72em;
      background: transparent;
      box-shadow: -0.25em 0.12em 0 currentColor;
      transform: translate(0.13em, -0.06em);
    }
  `,
})
export class ThemeToggleComponent {
  private readonly themeService = inject(ThemeService);
  readonly descriptionId = input.required<string>();
  protected readonly dark = computed(() => this.themeService.theme() === 'dark');

  protected toggle(): void {
    this.themeService.setPreference(this.dark() ? 'light' : 'dark');
  }
}
