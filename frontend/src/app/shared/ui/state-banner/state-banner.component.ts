import { Component, computed, input, output } from '@angular/core';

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
          <button type="button" (click)="recoveryRequested.emit()">{{ recoveryLabel() }}</button>
        }
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: block;
      }
      .notice {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px;
        border: 1px solid var(--color-border);
        border-left: 4px solid var(--color-primary);
        border-radius: var(--radii-sm);
        padding: 12px 16px;
        background: var(--color-surface);
        font-size: 0.875rem;
        margin: 16px 0;
        color: var(--color-muted);
        overflow-wrap: anywhere;
      }
      .notice span {
        flex: 1;
        min-width: min(100%, 16rem);
      }
      .notice[data-tone='error'] {
        border-left-color: var(--color-error);
        color: var(--color-error);
      }
      .notice[data-tone='warning'] {
        border-left-color: var(--color-warning);
        color: var(--color-warning);
      }
      .notice[data-tone='success'] {
        border-left-color: var(--color-success);
        color: var(--color-success);
      }
      button {
        min-height: 44px;
        padding: 8px 14px;
        border: 1px solid var(--color-control-border);
        border-radius: var(--radii-sm);
        background: var(--color-surface);
        color: var(--color-primary);
        font: inherit;
        cursor: pointer;
      }
      button:focus-visible {
        outline: 3px solid var(--color-focus);
        outline-offset: 3px;
      }
    `,
  ],
})
export class StateBannerComponent {
  readonly state = input<PresentationState>('ready');
  readonly message = input('');
  readonly tone = input<NoticeTone>();
  readonly recoveryLabel = input('');
  readonly recoveryRequested = output<void>();
  readonly urgent = computed(
    () => this.tone() === 'error' || ['error', 'denied', 'expired'].includes(this.state()),
  );
  readonly resolvedTone = computed<NoticeTone>(
    () =>
      this.tone() ??
      (this.urgent()
        ? 'error'
        : ['conflict', 'unknown', 'partial'].includes(this.state())
          ? 'warning'
          : 'info'),
  );
}
