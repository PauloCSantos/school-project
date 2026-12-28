import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  effect,
  input,
  inject,
  output,
  signal,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';

export type RecordAction = {
  id: string;
  label: string;
  disabled?: boolean;
  pending?: boolean;
  pressed?: boolean;
  tone?: 'neutral' | 'danger';
};

/** The consumer supplies already-authorized actions; this component controls presentation only. */
@Component({
  selector: 'app-record-actions',
  standalone: true,
  imports: [MatButtonModule],
  template: `
    @if (actions().length === 1) {
      <button
        matButton="outlined"
        type="button"
        class="record-action"
        [attr.data-tone]="actions()[0].tone ?? 'neutral'"
        [disabled]="actions()[0].disabled || actions()[0].pending"
        [attr.aria-busy]="actions()[0].pending || null"
        [attr.aria-pressed]="actions()[0].pressed ?? null"
        [attr.aria-label]="actions()[0].label + ': ' + recordLabel()"
        (click)="choose(actions()[0])"
      >
        {{ actions()[0].label }}
      </button>
    } @else if (actions().length > 1) {
      <button
        #trigger
        matButton="outlined"
        type="button"
        class="record-action action-trigger"
        aria-haspopup="menu"
        [attr.aria-expanded]="menuOpen()"
        [attr.aria-controls]="identity() + '-menu'"
        [attr.aria-label]="'Ações de ' + recordLabel()"
        (click)="toggle()"
        (keydown)="triggerKey($event)"
      >
        ⋯
      </button>
      <div
        #menu
        class="action-menu"
        popover="auto"
        role="menu"
        tabindex="-1"
        [id]="identity() + '-menu'"
        [attr.aria-label]="'Ações de ' + recordLabel()"
        (toggle)="toggled()"
        (keydown)="menuKey($event)"
      >
        @for (action of actions(); track action.id) {
          <button
            type="button"
            [attr.role]="action.pressed === undefined ? 'menuitem' : 'menuitemcheckbox'"
            tabindex="-1"
            [disabled]="action.disabled || action.pending"
            [attr.aria-busy]="action.pending || null"
            [attr.aria-checked]="action.pressed ?? null"
            [attr.data-tone]="action.tone ?? 'neutral'"
            (click)="choose(action)"
          >
            {{ action.label }}
          </button>
        }
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './record-actions.component.scss',
})
export class RecordActionsComponent {
  readonly identity = input.required<string>();
  readonly recordLabel = input.required<string>();
  readonly actions = input<readonly RecordAction[]>([]);
  readonly actionSelected = output<string>();
  readonly menuOpen = signal(false);
  private readonly trigger = viewChild('trigger', { read: ElementRef<HTMLButtonElement> });
  private readonly menu = viewChild<ElementRef<HTMLDivElement>>('menu');

  constructor() {
    const reposition = () => this.position();
    // Scroll does not bubble; capture also observes scrolling within a projected list.
    document.addEventListener('scroll', reposition, true);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('scroll', reposition, true));
    effect(() => {
      // Remove a menu that no longer has multiple available actions after a context change.
      if (this.actions().length < 2) this.close(false);
    });
  }

  toggle(): void {
    if (this.menu()?.nativeElement.matches(':popover-open')) this.close(false);
    else this.open();
  }

  private open(last = false): void {
    const menu = this.menu()?.nativeElement;
    if (!menu) return;
    if (!menu.matches(':popover-open')) menu.showPopover();
    this.menuOpen.set(true);
    this.position();
    const buttons = this.buttons();
    (buttons[last ? buttons.length - 1 : 0] ?? menu).focus();
  }

  close(returnFocus = true): void {
    const menu = this.menu()?.nativeElement;
    if (menu?.matches(':popover-open')) menu.hidePopover();
    this.menuOpen.set(false);
    if (returnFocus) this.trigger()?.nativeElement.focus();
  }

  toggled(): void {
    this.menuOpen.set(this.menu()?.nativeElement.matches(':popover-open') ?? false);
  }

  choose(action: RecordAction): void {
    if (action.disabled || action.pending) return;
    this.close();
    this.actionSelected.emit(action.id);
  }

  triggerKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.open(event.key === 'ArrowUp');
    }
  }

  menuKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    if (event.key === 'Tab') {
      this.close(false);
      return;
    }
    const buttons = this.buttons();
    if (!buttons.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  private buttons(): HTMLButtonElement[] {
    return Array.from(
      this.menu()?.nativeElement.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [],
    );
  }

  @HostListener('window:resize')
  position(): void {
    const menu = this.menu()?.nativeElement;
    const trigger = this.trigger()?.nativeElement;
    if (!menu?.matches(':popover-open') || !trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(menu.offsetWidth, window.innerWidth - 16);
    menu.style.left = `${Math.max(
      8,
      Math.min(rect.right - width, window.innerWidth - width - 8),
    )}px`;
    const below = rect.bottom + 4;
    menu.style.top = `${Math.max(
      8,
      below + menu.offsetHeight > window.innerHeight - 8 ? rect.top - menu.offsetHeight - 4 : below,
    )}px`;
  }
}
