import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

type Theme = 'light' | 'dark';
const preferenceKey = 'schoolproject.theme';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly window = this.document.defaultView;
  private readonly systemTheme = this.window?.matchMedia?.('(prefers-color-scheme: dark)');
  private readonly preference = signal(this.readPreference());
  private readonly systemDark = signal(this.systemTheme?.matches ?? false);
  readonly theme = computed(() => this.preference() ?? (this.systemDark() ? 'dark' : 'light'));

  constructor() {
    const refresh = (event: MediaQueryListEvent) => {
      this.systemDark.set(event.matches);
      this.apply();
    };
    this.systemTheme?.addEventListener('change', refresh);
    inject(DestroyRef).onDestroy(() => this.systemTheme?.removeEventListener('change', refresh));
    this.apply();
  }

  setPreference(theme: Theme | null): void {
    this.preference.set(theme);
    try {
      if (theme === null) this.window?.localStorage.removeItem(preferenceKey);
      else this.window?.localStorage.setItem(preferenceKey, theme);
    } catch {
      // The current document still honors the choice when storage is unavailable.
    }
    this.apply();
  }

  private readPreference(): Theme | null {
    try {
      const value = this.window?.localStorage.getItem(preferenceKey);
      return value === 'light' || value === 'dark' ? value : null;
    } catch {
      return null;
    }
  }

  private apply(): void {
    this.document.documentElement.dataset['theme'] = this.theme();
  }
}
