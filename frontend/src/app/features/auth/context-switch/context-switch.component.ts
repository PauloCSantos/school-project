import { Component, OnInit, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../../../core/services/auth.service';
import { ContextTransitionService } from '../../../core/services/context-transition.service';
import { Role } from '../../../domain/users/role.type';

@Component({
  selector: 'app-context-switch',
  standalone: true,
  template: `
    <main class="selector" aria-labelledby="context-title">
      <section>
        <h1 id="context-title">Trocar contexto</h1>
        @if (transition.phase() === 'selecting') {
          <p>Escolha a escola e o papel para continuar.</p>
          @for (option of transition.options(); track option.organizationId) {
            <fieldset>
              <legend>{{ option.organizationId }}</legend>
              @for (role of option.roles; track role) {
                <label>
                  <input
                    type="radio"
                    name="destination"
                    [checked]="isSelected(option.organizationId, role)"
                    (change)="select(option.organizationId, role)"
                  />
                  {{ labels[role] }}
                </label>
              }
            </fieldset>
          } @empty {
            <p>Nenhum vínculo disponível.</p>
            <button type="button" (click)="transition.loadOptions()">Consultar vínculos</button>
          }
          <button type="button" [disabled]="!selection()" (click)="confirm()">Trocar contexto</button>
          <button type="button" (click)="transition.cancel()">Cancelar</button>
        } @else if (transition.phase() === 'unknown') {
          <button type="button" (click)="transition.recover()">Consultar resultado</button>
        } @else {
          <p role="status">Aguarde.</p>
        }
        @if (transition.message()) { <p role="status">{{ transition.message() }}</p> }
        <button type="button" (click)="logout()" [disabled]="leaving()">Sair</button>
      </section>
    </main>
  `,
  styles: `
    .selector { display: grid; align-content: start; justify-items: center; padding: 1.5rem 1rem; }
    section { width: min(100%, 36rem); }
    fieldset { margin: 1rem 0; }
    legend { overflow-wrap: anywhere; }
    label { display: flex; align-items: center; gap: .5rem; min-height: 44px; }
    button { min-height: 44px; margin: .5rem .75rem .5rem 0; }
  `,
})
export class ContextSwitchComponent implements OnInit {
  readonly transition = inject(ContextTransitionService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly selection = signal<{ organizationId: string; role: Role } | null>(null);
  readonly leaving = signal(false);
  readonly labels: Record<Role, string> = {
    master: 'Master',
    administrator: 'Administrador',
    teacher: 'Professor',
    student: 'Aluno',
    worker: 'Colaborador',
  };

  constructor() {
    effect(() => {
      const context = this.auth.context();
      if (!context) return;
      const manager = context.role === 'master' || context.role === 'administrator';
      void this.router.navigate([manager ? '/users' : '/profile'], { replaceUrl: true });
    });
  }

  ngOnInit(): void {
    this.transition.loadOptions();
  }

  select(organizationId: string, role: Role): void {
    this.selection.set({ organizationId, role });
  }

  isSelected(organizationId: string, role: Role): boolean {
    const current = this.selection();
    return current?.organizationId === organizationId && current.role === role;
  }

  confirm(): void {
    const destination = this.selection();
    if (destination) this.transition.select(destination);
  }

  logout(): void {
    if (this.leaving()) return;
    this.leaving.set(true);
    this.transition.logout().subscribe({
      next: () => { void this.router.navigate(['/login'], { replaceUrl: true }); },
    });
  }
}
