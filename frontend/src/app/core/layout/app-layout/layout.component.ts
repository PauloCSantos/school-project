import { DOCUMENT } from '@angular/common';
import {
  Component, ElementRef, Injectable, Injector, afterNextRender, computed, inject, viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, PRIMARY_OUTLET, Router, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { SidebarComponent, navigationLabels } from '../sidebar/sidebar.component';
import { HeaderComponent } from '../header/header.component';
import { AuthService } from '../../services/auth.service';

// Keep the focus request alive when the router destroys the suspended layout.
@Injectable({ providedIn: 'root' })
class ContextNavigationFocus {
  private readonly document = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly injector = inject(Injector);
  private pending = false;
  private previousUrl = this.router.url;

  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed()).subscribe(() => {
      if (!this.auth.context() && this.document.querySelector('app-layout .shell')) {
        this.pending = true;
      }
    });

    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      takeUntilDestroyed(),
    ).subscribe(({ urlAfterRedirects: url }) => {
      const changed = url !== this.previousUrl;
      this.previousUrl = url;
      if (!this.pending || !changed) return;

      const primary = this.router.parseUrl(url).root.children[PRIMARY_OUTLET];
      this.pending = primary?.segments[0]?.path === 'context-switch';
      afterNextRender({ mixedReadWrite: () => {
        if (this.router.url !== url || this.document.activeElement !== this.document.body) return;
        const main = this.document.querySelector<HTMLElement>('main');
        if (!main) return;
        if (!main.hasAttribute('tabindex')) main.tabIndex = -1;
        main.focus();
      } }, { injector: this.injector });
    });
  }
}


@Component({
  selector: 'app-layout',
  standalone: true,
  imports: [RouterOutlet, SidebarComponent, HeaderComponent],
  templateUrl: './layout.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./layout.component.scss'],
})
export class AppLayoutComponent {
  private readonly router = inject(Router);
  protected readonly authorizedContext = inject(AuthService).context;
  private readonly main = viewChild<ElementRef<HTMLElement>>('main');
  private readonly arrival = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => ({
        url: event.urlAfterRedirects,
        outsideScope: (this.router.currentNavigation()?.extras.info as { outsideScope?: boolean })?.outsideScope,
      })),
    ),
    { initialValue: { url: this.router.url, outsideScope: false } },
  );

  readonly areaAnnouncement = computed(() => {
    const { url, outsideScope } = this.arrival();
    const primary = this.router.parseUrl(url).root.children[PRIMARY_OUTLET];
    const path = primary?.segments.map((segment) => segment.path).join('/');
    const label = path && navigationLabels[path];
    if (!label) return '';
    const notice = outsideScope ? 'A área anterior está fora do escopo deste vínculo. ' : '';
    return notice + 'Área atual: ' + label;
  });

  constructor() {
    inject(ContextNavigationFocus);
  }

  skipToContent(event: MouseEvent): void {
    event.preventDefault();
    this.focusMainContent();
  }

  focusMainContent(): void {
    this.main()?.nativeElement.focus();
  }
}
