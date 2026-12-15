import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import type { Envelope, Page } from './dto/people.dto';
import type {
  AssistedRegistrationDetails,
  AssistedRegistrationInput,
  AssistedRegistrationListItem,
  AssistedRegistrationReceipt,
  AssistedRegistrationResult,
  AssistedRegistrationState,
  AssistedRegistrationUpdate,
  PreparationDraft,
  RegistrationPreparation,
} from './dto/assisted-registration.dto';

@Injectable({ providedIn: 'root' })
export class AssistedRegistrationApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL) + '/api/v1/people';
  private readonly profiles = this.base + '/assisted-registrations';
  private readonly preparations = this.base + '/pre-registrations';

  listPreparations(cursor?: string) {
    return this.http.get<Page<RegistrationPreparation>>(this.preparations, {
      params: this.pageParams(cursor),
    });
  }

  getPreparation(id: string) {
    return this.http.get<RegistrationPreparation>(this.preparations + '/' + encodeURIComponent(id));
  }

  createPreparation(draft: PreparationDraft, key: string) {
    return this.http.post<RegistrationPreparation>(this.preparations, draft, {
      headers: { 'Idempotency-Key': key },
    });
  }

  updatePreparation(preparation: Pick<RegistrationPreparation, 'id' | 'version'>, draft: PreparationDraft) {
    return this.http.put<RegistrationPreparation>(
      this.preparations + '/' + encodeURIComponent(preparation.id),
      draft,
      { headers: this.versionHeader(preparation.version) },
    );
  }

  listProfiles(cursor?: string, email?: string) {
    const page = this.pageParams(cursor);
    const params = email ? page.set('email', email.trim().toLowerCase()) : page;
    return this.http.get<{ data: AssistedRegistrationListItem[]; meta: { next: string | null } }>(
      this.profiles, { params },
    );
  }

  getProfile(id: string) {
    return this.http.get<AssistedRegistrationDetails>(this.profiles + '/' + encodeURIComponent(id));
  }

  publish(input: AssistedRegistrationInput, key: string) {
    return this.http.post<AssistedRegistrationResult>(this.profiles, input, {
      headers: { 'Idempotency-Key': key },
      observe: 'response',
    });
  }

  getReceipt(key: string) {
    return this.http.get<AssistedRegistrationReceipt>(this.profiles + '/receipt', {
      headers: { 'Idempotency-Key': key },
    });
  }

  updateProfile(id: string, version: number, input: AssistedRegistrationUpdate) {
    return this.http.patch<Envelope<AssistedRegistrationState>>(
      this.profiles + '/' + encodeURIComponent(id), input, { headers: this.versionHeader(version) },
    );
  }

  reissue(id: string, version: number, key: string) {
    return this.http.post<AssistedRegistrationResult>(
      this.profiles + '/' + encodeURIComponent(id) + '/temporary-password-reissues',
      { confirmed: true },
      { headers: { ...this.versionHeader(version), 'Idempotency-Key': key }, observe: 'response' },
    );
  }

  confirmHandover(id: string, version: number, attemptId: string) {
    return this.http.post<void>(
      this.profiles + '/' + encodeURIComponent(id) + '/handover',
      { confirmed: true, attemptId },
      { headers: this.versionHeader(version), observe: 'response' },
    );
  }

  private pageParams(cursor?: string) {
    const params = new HttpParams().set('page[size]', 25);
    return cursor ? params.set('page[after]', cursor) : params;
  }

  private versionHeader(version: number) {
    return { 'If-Match': '"' + version + '"' };
  }
}
