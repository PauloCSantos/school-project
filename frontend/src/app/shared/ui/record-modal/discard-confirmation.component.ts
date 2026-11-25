import { Component, ElementRef, input, output, viewChild } from '@angular/core';

@Component({
  selector: 'app-discard-confirmation',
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
  styles: `
    button.danger {
      border-color: var(--color-error);
      color: var(--color-error);
    }
  `,
})
export class DiscardConfirmationComponent {
  readonly identity = input.required<string>();
  readonly context = input('');
  readonly keepEditing = output<void>();
  readonly discard = output<void>();
  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');
  private readonly keepButton = viewChild<ElementRef<HTMLButtonElement>>('keepButton');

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
