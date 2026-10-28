import { Component, HostListener, inject, signal } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { CommonModule } from '@angular/common';
import { ContextBadgeComponent } from '../../../shared/ui/context-badge/context-badge.component';
import { AuthService } from '../../services/auth.service';

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [CommonModule, RouterModule, ContextBadgeComponent],
  templateUrl: './header.component.html',
  styleUrls: ['./header.component.scss'],
})
export class HeaderComponent {
  menuOpen = signal(false);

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
  @HostListener('document:keydown.escape')
  onEsc() {
    this.closeMenu();
  }

  goProfile() {
    this.closeMenu();
    this.router.navigate(['/profile']);
  }

  changeContext() {
    this.closeMenu();
    this.authService.logout().subscribe();
    this.router.navigate(['/login'], { replaceUrl: true });
  }

  logout() {
    this.closeMenu();
    this.authService.logout().subscribe();
    this.router.navigate(['/login'], { replaceUrl: true });
  }
}
