import { HttpBackend, HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { ApiError } from '../../../core/interceptors/api-error.interceptor';
import { mapHttpError } from '../../../core/mappers/http-error.mapper';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import type { AssistedRegistrationInput } from './dto/assisted-registration.dto';

export type FirstAccessAttempt = {
  attemptId: string;
  attemptProof: string;
  expiresAt: string;
};

export type FirstAccessReview = {
  submitted: AssistedRegistrationInput;
  reviewProof: string;
  accountAction: 'define-password' | 'reuse-account';
};

type ReviewResult = FirstAccessReview | { action: 'authenticate-account' };
export type FirstAccessConfirmation = { confirmed: true; reviewProof: string; newAccountPassword?: string };
type Eligibility = { membershipId: string; eligible: true };

@Injectable({ providedIn: 'root' })
export class AssistedFirstAccessApi {
  private readonly http = new HttpClient(inject(HttpBackend));
  private readonly attempts = inject(API_BASE_URL).replace(/\/$/, '') + '/api/v1/auth/assisted-first-access/attempts';

  start() {
    return this.post<FirstAccessAttempt>(this.attempts, null);
  }

  review(attempt: FirstAccessAttempt, input: { temporaryPassword: string; accountPassword?: string }) {
    return this.post<ReviewResult>(this.attemptUrl(attempt) + '/review', input, this.proofHeader(attempt));
  }

  confirm(attempt: FirstAccessAttempt, input: FirstAccessConfirmation, key: string, replayOnly = false) {
    return this.post<Eligibility>(this.attemptUrl(attempt) + '/confirmation', input, {
      ...this.proofHeader(attempt),
      'Idempotency-Key': key,
      ...(replayOnly ? { 'Idempotency-Mode': 'replay-only' } : {}),
    });
  }

  private attemptUrl(attempt: FirstAccessAttempt): string {
    return this.attempts + '/' + encodeURIComponent(attempt.attemptId);
  }

  private proofHeader(attempt: FirstAccessAttempt) {
    return { 'X-Assisted-First-Access-Proof': attempt.attemptProof };
  }

  private post<T>(url: string, input: object | null, headers?: Record<string, string>) {
    return this.http.post<{ data: T }>(url, input, {
      headers,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
    }).pipe(catchError((error: unknown) => throwError(() =>
      error instanceof HttpErrorResponse ? new ApiError(mapHttpError(error)) : error,
    )));
  }
}
