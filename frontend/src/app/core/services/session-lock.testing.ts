import { SESSION_LOCKS, SessionLocks } from './auth.service';

const locks: SessionLocks = {
  run: (_name, _signal, operation) => operation(),
};

// HTTP fixtures assert synchronous dispatch. Cross-tab ordering is tested in AuthService.
export const synchronousSessionLocks = { provide: SESSION_LOCKS, useValue: locks };

export function clearBrowserSessionFixture(base: string): void {
  const storageKey = `schoolproject.session:${new URL(base, location.origin).href}`;
  localStorage.removeItem(storageKey);
  sessionStorage.removeItem(`${storageKey}:suspended`);
}
