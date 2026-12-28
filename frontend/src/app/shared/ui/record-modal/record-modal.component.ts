import {
  Component,
  ElementRef,
  OnDestroy,
  afterRenderEffect,
  input,
  output,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import {
  NoticeTone,
  PresentationState,
  StateBannerComponent,
} from '../state-banner/state-banner.component';
import { DiscardConfirmationComponent, wrapDialogTab } from './discard-confirmation.component';

export type ModalVariant = 'confirmation' | 'create' | 'edit' | 'wizard';
export type ModalCloseOrigin = 'button' | 'escape' | 'native';

@Component({
  selector: 'app-record-modal',
  standalone: true,
  imports: [DiscardConfirmationComponent, StateBannerComponent],
  host: { '(keydown)': 'wrapTab($event, dialog()?.nativeElement ?? undefined)' },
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
        <button type="button" class="close-button" (click)="requestClose()">Fechar</button>
      </div>
      @if (context()) {
        <p class="modal-context" [id]="identity() + '-context'">{{ context() }}</p>
      }
      <ng-content select="[modalSteps]" />
      <ng-content />
      <ng-content select="[modalValidation]" />
      <app-state-banner
        [state]="state()"
        [recoveryDisabled]="recoveryDisabled()"
        [focusRecovery]="focusRecovery()"
        [tone]="tone()"
        [message]="message()"
        [recoveryLabel]="recoveryLabel()"
        (recoveryRequested)="recoveryRequested.emit()"
      />
      <div class="modal-actions"><ng-content select="[modalActions]" /></div>
      <app-discard-confirmation
        [identity]="identity() + '-discard'"
        [context]="context()"
        (keepEditing)="keepEditing()"
        (discard)="confirmDiscard()"
      />
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './record-modal.component.scss',
})
export class RecordModalComponent implements OnDestroy {
  readonly identity = input.required<string>();
  readonly title = input.required<string>();
  readonly context = input('');
  readonly variant = input<ModalVariant>('edit');
  readonly opened = input(false);
  readonly deferInitialFocus = input(false);
  readonly draftChanged = input(false);
  readonly fallbackFocus = input<HTMLElement | null>(null);
  readonly restoreOpenerFocus = input(true);
  readonly state = input<PresentationState>('ready');
  readonly message = input('');
  readonly tone = input<NoticeTone>();
  readonly recoveryLabel = input('');
  readonly recoveryDisabled = input(false);
  readonly focusRecovery = input(false);
  readonly closeRequested = output<ModalCloseOrigin>();
  readonly closed = output<void>();
  readonly recoveryRequested = output<void>();
  protected readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');
  private readonly confirmation = viewChild(DiscardConfirmationComponent);
  protected readonly wrapTab = wrapDialogTab;
  private pendingClose: { origin: ModalCloseOrigin; trigger: HTMLElement | null } | null = null;
  private opener: HTMLElement | null = null;
  private wasOpen = false;
  private initialFocusDeferred = false;

  constructor() {
    afterRenderEffect(() => {
      const element = this.dialog()?.nativeElement;
      if (!element) return;
      const deferFocus = this.deferInitialFocus();
      if (this.opened() && !element.open && !this.wasOpen) {
        const activeElement = element.ownerDocument.activeElement;
        this.opener = activeElement instanceof HTMLElement ? activeElement : null;
        this.wasOpen = true;
        element.showModal();
        this.initialFocusDeferred = deferFocus;
        if (deferFocus) this.focus(element.querySelector<HTMLElement>('.close-button'));
        else this.focusInitialControl(element);
      } else if (this.opened() && element.open && this.initialFocusDeferred && !deferFocus) {
        this.initialFocusDeferred = false;
        if (element.ownerDocument.activeElement === element.querySelector('.close-button'))
          this.focusInitialControl(element);
      } else if (!this.opened() && this.wasOpen) {
        // Feche o editor antes que a confirmação possa devolver o foco para ele.
        this.closeDialog(element);
        this.dismissConfirmation();
        this.finishClose();
      }
    });
  }

  requestClose(origin: ModalCloseOrigin = 'button'): void {
    if (!this.opened() || this.pendingClose !== null) return;
    if (this.draftChanged()) {
      const dialog = this.dialog()?.nativeElement;
      const active = dialog?.ownerDocument.activeElement;
      this.pendingClose = {
        origin,
        trigger: active instanceof HTMLElement && active.closest('dialog') === dialog ? active : null,
      };
      this.confirmation()?.show();
    } else {
      this.closeRequested.emit(origin);
    }
  }

  keepEditing(): void {
    const trigger = this.pendingClose?.trigger ?? null;
    this.dismissConfirmation();
    const element = this.dialog()?.nativeElement;
    if (element?.open && !this.focus(trigger)) {
      this.focusInitialControl(element);
    }
  }

  confirmDiscard(): void {
    const origin = this.pendingClose?.origin;
    this.dismissConfirmation();
    if (origin !== undefined) this.closeRequested.emit(origin);
  }

  cancel(event: Event): void {
    event.preventDefault();
    this.requestClose('escape');
  }

  didClose(): void {
    // Native form method=dialog is a consumer close, not a business success signal.
    const element = this.dialog()?.nativeElement;
    if (!this.wasOpen || !element || element.open) return;
    if (this.opened() && this.draftChanged()) {
      element.showModal();
      this.focusInitialControl(element);
      this.requestClose('native');
      return;
    }
    if (this.opened()) this.closeRequested.emit('native');
    this.finishClose();
  }

  private finishClose(): void {
    this.wasOpen = false;
    this.initialFocusDeferred = false;
    this.restoreFocus();
    this.closed.emit();
  }

  private dismissConfirmation(): void {
    this.pendingClose = null;
    this.confirmation()?.close();
  }

  private focusInitialControl(element: HTMLDialogElement): void {
    const selector =
      this.variant() === 'confirmation'
        ? '[data-modal-cancel]'
        : '[data-modal-initial-focus], [autofocus]';
    if (!this.focus(element.querySelector<HTMLElement>(selector))) {
      this.focus(element.querySelector<HTMLElement>('.close-button'));
    }
  }

  private closeDialog(element: HTMLDialogElement): void {
    if (!element.open) return;
    const opener = this.opener;
    // Native close also restores focus. Keep an invalidated opener out of that focus step.
    if (!this.restoreOpenerFocus() && opener && !opener.inert) {
      opener.inert = true;
      element.close();
      opener.inert = false;
    } else {
      element.close();
    }
  }

  private restoreFocus(): void {
    if (!this.restoreOpenerFocus() || !this.focus(this.opener)) this.focus(this.fallbackFocus());
    this.opener = null;
  }

  private focus(target: HTMLElement | null): boolean {
    if (!target?.isConnected) return false;
    target.focus();
    return target.ownerDocument.activeElement === target;
  }

  ngOnDestroy(): void {
    const element = this.dialog()?.nativeElement;
    const wasOpen = element?.open;
    if (element) this.closeDialog(element);
    this.dismissConfirmation();
    if (wasOpen) this.restoreFocus();
  }
}
