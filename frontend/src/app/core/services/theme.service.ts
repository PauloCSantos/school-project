import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';

type Theme = 'light' | 'dark';
const preferenceKey = 'schoolproject.theme';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly window = this.document.defaultView;
  private readonly systemTheme = this.window?.matchMedia?.('(prefers-color-scheme: dark)');
  private preference = this.readPreference();

  constructor() {
    const refresh = () => this.apply();
    this.systemTheme?.addEventListener('change', refresh);
    inject(DestroyRef).onDestroy(() => this.systemTheme?.removeEventListener('change', refresh));
    this.apply();
  }

  setPreference(theme: Theme | null): void {
    this.preference = theme;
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
    const theme = this.preference ?? (this.systemTheme?.matches ? 'dark' : 'light');
    this.document.documentElement.dataset['theme'] = theme;
  }
}
