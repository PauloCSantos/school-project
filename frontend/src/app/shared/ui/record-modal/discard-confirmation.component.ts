import { Component, ElementRef, input, output, viewChild, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: 'app-discard-confirmation',
  host: { '(keydown)': 'wrapTab($event, dialog()?.nativeElement ?? undefined)' },
  template: `
    <dialog
      #dialog
      class="record-modal"
      data-variant="confirmation"
      [attr.aria-labelledby]="identity() + '-title'"
      [attr.aria-describedby]="identity() + '-description'"
      (cancel)="cancel($event)"
    >
      <h2 [id]="identity() + '-title'">Descartar alterações não salvas?</h2>
      @if (context()) {
        <p class="modal-context">{{ context() }}</p>
      }
      <p [id]="identity() + '-description'">
        Isso descarta somente a edição local. Um pedido já enviado não é cancelado.
      </p>
      <div class="modal-actions">
        <button
          #keepButton
          type="button"
          class="close-button keep-editing"
          (click)="keepEditing.emit()"
        >
          Continuar editando
        </button>
        <button type="button" class="close-button danger" (click)="discard.emit()">
          Descartar edição
        </button>
      </div>
    </dialog>
  `,
  styleUrl: './record-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: `
    button.danger {
      border-color: var(--color-error);
      background: var(--color-error);
      color: var(--color-on-danger);
    }
  `,
})
export class DiscardConfirmationComponent {
  readonly identity = input.required<string>();
  readonly context = input('');
  readonly keepEditing = output<void>();
  readonly discard = output<void>();
  protected readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');
  private readonly keepButton = viewChild<ElementRef<HTMLButtonElement>>('keepButton');

  protected readonly wrapTab = wrapDialogTab;

  show(): void {
    this.dialog()?.nativeElement.showModal();
    this.keepButton()?.nativeElement.focus();
  }

  close(): void {
    const element = this.dialog()?.nativeElement;
    if (element?.open) element.close();
  }

  cancel(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.keepEditing.emit();
  }
}

/** Keep native tab order inside the active dialog, wrapping only at its edges. */
export function wrapDialogTab(event: KeyboardEvent, dialog?: HTMLDialogElement): void {
  if (
    event.key !== 'Tab' ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.defaultPrevented ||
    !dialog?.open
  ) return;

  const active = dialog.ownerDocument.activeElement;
  if (active?.closest('dialog') !== dialog) return;

  const controls = [...dialog.querySelectorAll<HTMLElement>(
    'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]',
  )].filter((control) =>
    control.tabIndex >= 0 &&
    control.closest('dialog') === dialog &&
    !control.matches(':disabled') &&
    !control.closest('[inert]') &&
    control.getClientRects().length > 0 &&
    getComputedStyle(control).visibility === 'visible',
  ).sort((left, right) =>
    (left.tabIndex || Number.MAX_SAFE_INTEGER) - (right.tabIndex || Number.MAX_SAFE_INTEGER),
  );

  const edge = event.shiftKey ? controls[0] : controls.at(-1);
  if (edge !== active) return;

  event.preventDefault();
  (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
}
