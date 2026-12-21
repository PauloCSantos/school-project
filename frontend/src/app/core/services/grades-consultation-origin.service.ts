import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService } from './auth.service';

type ConsultationTarget = { journeyId: string; obligationId: string };

@Injectable({ providedIn: 'root' })
export class GradesConsultationOriginService {
  private readonly auth = inject(AuthService);
  private readonly origins = new Map<string, ConsultationTarget>();

  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed()).subscribe(() => this.origins.clear());
  }

  remember(target: ConsultationTarget): string | null {
    if (!this.hasCurrentSession()) return null;
    const id = crypto.randomUUID();
    this.origins.set(id, target);
    return id;
  }

  matches(id: string, target: ConsultationTarget): boolean {
    const origin = this.origins.get(id);
    return this.hasCurrentSession() &&
      origin?.journeyId === target.journeyId && origin.obligationId === target.obligationId;
  }

  forget(id: string): void {
    this.origins.delete(id);
  }

  private hasCurrentSession(): boolean {
    return !!this.auth.context() && this.auth.isCurrent(this.auth.sessionSelection());
  }
}
