import { Component, ElementRef, HostListener, inject, signal, viewChild, ChangeDetectionStrategy } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { ContextBadgeComponent } from '../../../shared/ui/context-badge/context-badge.component';
import { ThemeToggleComponent } from '../../../shared/ui/theme-toggle/theme-toggle.component';
import { AuthService } from '../../services/auth.service';
import { Role } from '../../../domain/users/role.type';

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [RouterModule, ContextBadgeComponent, ThemeToggleComponent],
  templateUrl: './header.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./header.component.scss'],
})
export class HeaderComponent {
  readonly menuOpen = signal(false);
  readonly roleLabels: Record<Role, string> = {
    master: 'Master',
    administrator: 'Administrador',
    teacher: 'Professor',
    student: 'Aluno',
    worker: 'Colaborador',
  };
  private readonly menuToggle = viewChild<ElementRef<HTMLButtonElement>>('accountToggle');

  private readonly router = inject(Router);
  readonly authService = inject(AuthService);

  toggleMenu() {
    this.menuOpen.update((v) => !v);
  }

  closeMenu() {
    this.menuOpen.set(false);
  }

  // Fecha ao clicar fora
  @HostListener('document:click', ['$event'])
  onDocClick(event: MouseEvent) {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (!target.closest('.user-menu')) this.closeMenu();
  }

  // Acessibilidade: tecla Esc fecha
  @HostListener('document:keydown.escape', ['$event'])
  onEsc(event: Event) {
    if (event.defaultPrevented || !this.menuOpen()) return;
    event.preventDefault();
    this.closeMenu();
    this.menuToggle()?.nativeElement.focus();
  }

  goProfile() {
    this.closeMenu();
    this.router.navigate(['/profile']);
  }

  changeContext() {
    this.closeMenu();
    void this.router.navigate(['/context-switch'], { info: { originUrl: this.router.url } });
  }

  logout() {
    this.closeMenu();
    this.authService.logout().subscribe();
    this.router.navigate(['/login'], { replaceUrl: true });
  }
}
