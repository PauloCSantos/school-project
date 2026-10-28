import {
  Component,
  ElementRef,
  OnDestroy,
  afterRenderEffect,
  input,
  output,
  viewChild,
} from '@angular/core';
import {
  NoticeTone,
  PresentationState,
  StateBannerComponent,
} from '../state-banner/state-banner.component';

export type ModalVariant = 'confirmation' | 'create' | 'edit' | 'wizard';
export type ModalCloseOrigin = 'button' | 'escape' | 'native';

@Component({
  selector: 'app-record-modal',
  standalone: true,
  imports: [StateBannerComponent],
  template: `
    <dialog
      #dialog
      class="record-modal"
      [id]="identity()"
      [attr.data-variant]="variant()"
      [attr.aria-labelledby]="identity() + '-title'"
      [attr.aria-describedby]="context() ? identity() + '-context' : null"
      (cancel)="cancel($event)"
      (close)="didClose()"
    >
      <div class="modal-heading">
        <h2 [id]="identity() + '-title'">{{ title() }}</h2>
        <button type="button" class="close-button" (click)="closeRequested.emit('button')">
          Fechar
        </button>
      </div>
      @if (context()) {
        <p class="modal-context" [id]="identity() + '-context'">{{ context() }}</p>
      }
      <ng-content select="[modalSteps]" />
      <ng-content />
      <app-state-banner
        [state]="state()"
        [tone]="tone()"
        [message]="message()"
        [recoveryLabel]="recoveryLabel()"
        (recoveryRequested)="recoveryRequested.emit()"
      />
      <div class="modal-actions"><ng-content select="[modalActions]" /></div>
    </dialog>
  `,
  styleUrl: './record-modal.component.scss',
})
export class RecordModalComponent implements OnDestroy {
  readonly identity = input.required<string>();
  readonly title = input.required<string>();
  readonly context = input('');
  readonly variant = input<ModalVariant>('edit');
  readonly opened = input(false);
  readonly state = input<PresentationState>('ready');
  readonly message = input('');
  readonly tone = input<NoticeTone>();
  readonly recoveryLabel = input('');
  readonly closeRequested = output<ModalCloseOrigin>();
  readonly closed = output<void>();
  readonly recoveryRequested = output<void>();
  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');
  private opener: HTMLElement | null = null;
  private wasOpen = false;

  constructor() {
    afterRenderEffect(() => {
      const element = this.dialog()?.nativeElement;
      if (!element) return;
      if (this.opened() && !element.open) {
        this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        this.wasOpen = true;
        element.showModal();
        const selector =
          this.variant() === 'confirmation'
            ? '[data-modal-cancel]'
            : '[data-modal-initial-focus], [autofocus]';
        const initial = element.querySelector<HTMLElement>(selector);
        initial?.focus();
      } else if (!this.opened() && element.open) {
        element.close();
        this.restoreFocus();
      }
    });
  }

  cancel(event: Event): void {
    event.preventDefault();
    this.closeRequested.emit('escape');
  }

  didClose(): void {
    if (!this.wasOpen) return;
    this.wasOpen = false;
    // Native form method=dialog is a consumer close, not a business success signal.
    if (this.opened()) this.closeRequested.emit('native');
    this.restoreFocus();
    this.closed.emit();
  }

  private restoreFocus(): void {
    if (this.opener?.isConnected) this.opener.focus();
  }

  ngOnDestroy(): void {
    const element = this.dialog()?.nativeElement;
    if (element?.open) {
      element.close();
      this.restoreFocus();
    }
  }
}
