import { DOCUMENT } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  output,
  signal,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import { IsActiveMatchOptions, RouterModule } from '@angular/router';
import { AuthService } from '../../services/auth.service';
export const navigationLabels: Readonly<Record<string, string>> = {
  'consulta-academica': 'Consulta acadêmica',
  'academic-records': 'Avaliações, notas e presenças',
  schedules: 'Grades e horários',
  lessons: 'Aulas e participantes',
  'academic-structure': 'Disciplinas e currículos',
  users: 'Pessoas e vínculos',
  eventos: 'Eventos',
  profile: 'Meu perfil',
};

const pinKey = 'schoolproject.navigation-pinned';

@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [RouterModule],
  host: { '(keydown.escape)': 'closeCompactMenu($event)' },
  templateUrl: './sidebar.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './sidebar.component.scss',
})
export class SidebarComponent {
  readonly compactLinkSelected = output<void>();
  readonly labels = navigationLabels;
  readonly pageMatch: IsActiveMatchOptions = {
    paths: 'exact',
    queryParams: 'ignored',
    matrixParams: 'ignored',
    fragment: 'ignored',
  };

  private readonly window = inject(DOCUMENT).defaultView;
  private readonly compactQuery = this.window?.matchMedia?.('(max-width: 48rem)');
  private readonly menuToggle = viewChild<ElementRef<HTMLButtonElement>>('menuToggle');
  private readonly auth = inject(AuthService);

  readonly compact = signal(this.compactQuery?.matches ?? false);
  readonly compactOpen = signal(false);
  readonly pinned = signal(this.readPin());
  readonly academicReader = computed(() =>
    ['master', 'administrator', 'teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );

  constructor() {
    const updateMode = (event: MediaQueryListEvent) => {
      this.compact.set(event.matches);
      this.compactOpen.set(false);
    };
    this.compactQuery?.addEventListener('change', updateMode);
    inject(DestroyRef).onDestroy(() => this.compactQuery?.removeEventListener('change', updateMode));
  }

  toggleMenu(): void {
    if (this.compact()) {
      this.compactOpen.update((open) => !open);
      return;
    }
    this.pinned.update((pinned) => !pinned);
    try {
      this.window?.sessionStorage.setItem(pinKey, String(this.pinned()));
    } catch {
      // The current shell still honors its pinned state when storage is unavailable.
    }
  }

  selectCompactLink(event: MouseEvent): void {
    if (
      !this.compactOpen() || event.button !== 0 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    ) return;

    this.compactOpen.set(false);
    this.compactLinkSelected.emit();
  }

  closeCompactMenu(event: Event): void {
    if (event.defaultPrevented || !this.compactOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    this.compactOpen.set(false);
    this.menuToggle()?.nativeElement.focus();
  }

  private readPin(): boolean {
    try {
      return this.window?.sessionStorage.getItem(pinKey) === 'true';
    } catch {
      return false;
    }
  }
}
