import {
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  input,
  output,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';

export type PresentationState =
  | 'ready'
  | 'loading'
  | 'empty'
  | 'error'
  | 'denied'
  | 'conflict'
  | 'unknown'
  | 'partial'
  | 'expired';
export type NoticeTone = 'info' | 'success' | 'warning' | 'error';

/** A single presentation for notices and state banners; recovery policy belongs to the consumer. */
@Component({
  selector: 'app-state-banner',
  standalone: true,
  template: `
    @if (message()) {
      <div
        class="notice"
        [attr.data-tone]="resolvedTone()"
        [attr.data-state]="state()"
        [attr.role]="urgent() ? 'alert' : 'status'"
        [attr.aria-live]="urgent() ? 'assertive' : 'polite'"
        aria-atomic="true"
      >
        <span>{{ message() }}</span>
        @if (recoveryLabel()) {
          <button #recoveryButton type="button" [disabled]="recoveryUnavailable()" (click)="requestRecovery()">
            {{ recoveryLabel() }}
          </button>
        }
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      :host {
        display: block;
        min-inline-size: 0;
      }
      .notice {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: calc(var(--spacing-sm) + var(--spacing-xs));
        border: 1px solid var(--color-border);
        border-inline-start: .25rem solid var(--color-primary);
        border-radius: var(--radii-sm);
        padding: calc(var(--spacing-sm) + var(--spacing-xs)) var(--spacing-md);
        background: var(--color-background);
        font-size: var(--font-caption);
        margin: var(--spacing-md) 0;
        color: var(--color-muted);
        overflow-wrap: anywhere;
      }
      .notice span {
        flex: 1;
        min-width: min(100%, 16rem);
      }
      .notice[data-tone='error'] {
        border-inline-start-color: var(--color-error);
        color: var(--color-error);
      }
      .notice[data-tone='warning'] {
        border-inline-start-color: var(--color-warning);
        color: var(--color-warning);
      }
      .notice[data-tone='success'] {
        border-inline-start-color: var(--color-success);
        color: var(--color-success);
      }
      button {
        box-sizing: border-box;
        min-block-size: var(--target-min, 44px);
        min-inline-size: var(--target-min, 44px);
        max-inline-size: 100%;
        padding: var(--spacing-sm) var(--spacing-md);
        border: 1px solid var(--color-control-border);
        border-radius: var(--radii-sm);
        background: var(--color-surface);
        color: var(--color-primary);
        font: inherit;
        font-weight: var(--weight-semibold);
        cursor: pointer;
        overflow-wrap: anywhere;
      }
      button:disabled {
        background: var(--color-background);
        color: var(--color-muted);
        border-color: var(--color-border);
        cursor: default;
      }
      button:focus-visible {
        outline: var(--focus-width, 3px) solid var(--color-focus);
        outline-offset: var(--focus-offset, 3px);
      }
    `,
  ],
})
export class StateBannerComponent {
  readonly state = input<PresentationState>('ready');
  readonly message = input('');
  readonly tone = input<NoticeTone>();
  readonly recoveryLabel = input('');
  readonly recoveryDisabled = input(false);
  readonly focusRecovery = input(false);
  private readonly recoveryButton = viewChild<ElementRef<HTMLButtonElement>>('recoveryButton');
  readonly recoveryRequested = output<void>();
  protected readonly recoveryUnavailable = computed(
    () => this.recoveryDisabled() || this.state() === 'loading',
  );
  readonly urgent = computed(
    () => this.tone() === 'error' || ['error', 'denied', 'expired'].includes(this.state()),
  );
  readonly resolvedTone = computed<NoticeTone>(() => {
    const state = this.state();
    const tone = this.tone();
    if (tone && (tone !== 'success' || state === 'ready')) return tone;
    if (this.urgent()) return 'error';
    return ['conflict', 'unknown', 'partial'].includes(state) ? 'warning' : 'info';
  });

  constructor() {
    afterRenderEffect(() => {
      const button = this.recoveryButton()?.nativeElement;
      if (!button || !this.focusRecovery() || this.recoveryUnavailable()) return;
      const editor = button.closest('dialog');
      if (editor?.open && !editor.querySelector('dialog[open]')) button.focus();
    });
  }

  protected requestRecovery(): void {
    if (this.message() && this.recoveryLabel() && !this.recoveryUnavailable()) {
      this.recoveryRequested.emit();
    }
  }
}
