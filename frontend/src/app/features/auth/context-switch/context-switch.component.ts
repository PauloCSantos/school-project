import {
  Component, DestroyRef, ElementRef, Injector, OnInit, afterNextRender, computed, effect, inject,
  signal,
  ChangeDetectionStrategy,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { takeUntil } from 'rxjs';
import { AuthService } from '../../../core/services/auth.service';
import { ContextTransitionService } from '../../../core/services/context-transition.service';
import { ContextReturnService } from '../../../core/services/context-return.service';
import { Role } from '../../../domain/users/role.type';
import { ThemeToggleComponent } from '../../../shared/ui/theme-toggle/theme-toggle.component';

@Component({
  selector: 'app-context-switch',
  standalone: true,
  imports: [ThemeToggleComponent],
  template: `
    <main class="selector" aria-labelledby="context-title" tabindex="-1">
      <section>
        <header class="context-header">
          <h1 id="context-title">Trocar contexto</h1>
          <app-theme-toggle descriptionId="context-switch-theme-action" />
        </header>
        @if (routeState() === 'checking') {
          <p role="status">Verificando acesso à área.</p>
        } @else if (routeState() === 'retry') {
          @if (confirmedContext(); as destination) {
            <p>Destino confirmado: {{ destination.organizationId }} · {{ labels[destination.role] }}</p>
          }
          <p class="feedback" role="status">Ainda não foi possível verificar o acesso à área.</p>
          <button type="button" data-phase-focus (click)="verifyRoute()">Verificar acesso novamente</button>
        } @else if (transition.phase() === 'selecting') {
          @if (transition.origin(); as origin) {
            <p class="origin">Origem: {{ origin.organizationId }} · {{ labels[origin.role] }}</p>
          }
          @if (destinations().length) {
            <p>Escolha a escola e o papel para continuar.</p>
            @for (option of destinations(); track option.organizationId) {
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
            }
            <button type="button" [disabled]="!selection()" (click)="confirm()">Trocar contexto</button>
          } @else {
            <p>Nenhum vínculo disponível.</p>
          }
          @if (transition.origin()) {
            <button type="button" data-phase-focus (click)="transition.cancel()">Cancelar</button>
          }
        } @else if (transition.phase() === 'unknown') {
          <button type="button" data-phase-focus (click)="transition.recover()">Consultar resultado</button>
        } @else if (transition.phase() === 'committed') {
          <button type="button" data-phase-focus (click)="transition.resume()">Retomar destino confirmado</button>
        } @else if (transition.phase() === 'revalidating') {
          <button type="button" data-phase-focus (click)="transition.retryRevalidation()">Revalidar vínculos</button>
        } @else if (transition.phase() === 'another-tab') {
          <button type="button" data-phase-focus (click)="transition.resumeAnotherTab()">Revalidar vínculo atual</button>
        } @else {
          <p role="status">Aguarde.</p>
        }
        @if (transition.message()) { <p class="feedback" role="status">{{ transition.message() }}</p> }
        <button
          type="button"
          [attr.data-phase-focus]="transition.phase() === 'selecting' && !destinations().length && !transition.origin() ? '' : null"
          (click)="logout()"
          [disabled]="leaving()"
        >Sair</button>
      </section>
    </main>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: `
    .selector {
      display: grid;
      align-content: start;
      justify-items: center;
      min-block-size: 100dvh;
      padding: var(--spacing-lg) var(--spacing-md);
      color: var(--color-text);
      background: var(--color-background);
      overflow-wrap: anywhere;
    }
    section {
      box-sizing: border-box;
      inline-size: min(100%, 36rem);
      min-inline-size: 0;
      padding: var(--spacing-lg);
      border: 1px solid var(--color-border);
      border-radius: var(--radii-lg);
      background: var(--color-surface);
    }
    .context-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--spacing-sm);
    }
    h1 { margin: 0; min-inline-size: 0; line-height: 1.2; }
    fieldset { min-inline-size: 0; margin: var(--spacing-md) 0; }
    legend { max-inline-size: 100%; }
    label { display: flex; align-items: center; gap: var(--spacing-sm); min-block-size: 44px; }
    input { flex: none; accent-color: var(--color-primary); }
    button {
      min-block-size: 44px;
      margin: var(--spacing-xs) var(--spacing-xs) var(--spacing-xs) 0;
      padding: var(--spacing-xs) var(--spacing-sm);
      border: 1px solid var(--color-border);
      border-radius: var(--radii-sm);
      color: var(--color-text);
      background: var(--color-surface);
      font: inherit;
      overflow-wrap: anywhere;
    }
    button[data-phase-focus] { background: var(--color-selected); }
    button:focus-visible, input:focus-visible { outline: 3px solid var(--color-focus); }
    button:disabled { opacity: .5; }
    .feedback { padding: var(--spacing-sm); background: var(--color-selected); }
  `,
})
export class ContextSwitchComponent implements OnInit {
  readonly transition = inject(ContextTransitionService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly routeReturn = inject(ContextReturnService);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private readonly originGeneration = this.auth.generation;
  private readonly originPath = this.routeReturn.originPath(
    (this.router.currentNavigation()?.extras.info as { originUrl?: unknown } | undefined)?.originUrl,
  );
  private handledGeneration?: number;
  readonly confirmedContext = this.auth.context;
  readonly routeState = signal<'idle' | 'checking' | 'retry'>('idle');
  readonly selection = signal<{ organizationId: string; role: Role } | null>(null);
  readonly leaving = signal(false);
  readonly destinations = computed(() => {
    const origin = this.transition.origin();
    return this.transition.options()
      .map((option) => ({
        ...option,
        roles: option.roles.filter((role) =>
          option.organizationId !== origin?.organizationId || role !== origin.role),
      }))
      .filter((option) => option.roles.length > 0);
  });
  readonly labels: Record<Role, string> = {
    master: 'Master',
    administrator: 'Administrador',
    teacher: 'Professor',
    student: 'Aluno',
    worker: 'Colaborador',
  };

  constructor() {
    this.destroy.onDestroy(() => this.routeReturn.release());
    effect(() => {
      const returnState = this.routeState();
      const phase = returnState === 'idle' ? this.transition.phase() : returnState;
      if (phase !== 'selecting') this.selection.set(null);
      const focusTarget = phase === 'selecting' && this.destinations().length
        ? 'input[name="destination"]' : '[data-phase-focus]';
      afterNextRender({ mixedReadWrite: () => {
        const root = this.element.nativeElement;
        const focus = root.querySelector<HTMLElement>(focusTarget);
        (focus ?? root.querySelector('main'))?.focus();
      } }, { injector: this.injector });
    });
    effect(() => {
      if (!this.auth.contextRestoration() || this.routeState() === 'idle') return;
      this.routeReturn.release();
      this.routeState.set('idle');
      this.transition.enter().pipe(takeUntilDestroyed(this.destroy)).subscribe((allowed) => {
        if (allowed) this.transition.loadOptions();
        else this.auth.expire();
      });
    });
    effect(() => {
      const context = this.auth.context();
      if (!context || this.handledGeneration === this.auth.generation) return;
      this.handledGeneration = this.auth.generation;
      if (!this.originPath) {
        this.open(this.routeReturn.fallback(context.role));
      } else if (this.originGeneration === this.auth.generation) {
        this.open(this.originPath);
      } else this.verifyRoute();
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
    if (!destination) return;
    this.selection.set(null);
    this.transition.select(destination);
  }

  verifyRoute(): void {
    const context = this.auth.context();
    if (!context || !this.originPath || this.leaving() || this.routeState() === 'checking') return;
    this.routeState.set('checking');
    this.routeReturn.verify(this.originPath, context).pipe(
      takeUntil(this.auth.contextChanged),
      takeUntilDestroyed(this.destroy),
    )
      .subscribe((decision) => {
        if (decision.kind === 'open') this.open(decision.path, decision.outsideScope);
        else if (decision.kind === 'retry') this.routeState.set('retry');
        else if (decision.kind === 'select') {
          this.auth.markOriginIneligible(decision.selection, decision.options);
        } else {
          this.routeReturn.release();
          this.auth.expire();
        }
      });
  }

  private open(path: string, outsideScope = false): void {
    this.routeReturn.release();
    void this.router.navigateByUrl(path, { replaceUrl: true, info: { outsideScope } });
  }

  logout(): void {
    if (this.leaving()) return;
    this.leaving.set(true);
    this.transition.logout().pipe(takeUntilDestroyed(this.destroy))
      .subscribe(() => this.open('/login'));
  }
}
