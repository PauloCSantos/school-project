import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, expand, reduce } from 'rxjs';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { Envelope, Kind, Records, Writes, Patches } from './academic-records.models';

type Page<T> = { data: T[]; page: { next: string | null } };
@Injectable({ providedIn: 'root' })
export class AcademicRecordsApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL) + '/api/v1/';
  all<K extends Kind>(kind: K) {
    const page = (cursor?: string) =>
      this.http.get<Page<Records[K]>>(this.base + kind, {
        params: { 'page[size]': 100, ...(cursor ? { 'page[after]': cursor } : {}) },
      });
    return page().pipe(
      expand((p) => (p.page.next ? page(p.page.next) : EMPTY)),
      reduce((all, p) => [...all, ...p.data], [] as Records[K][]),
    );
  }
  get<K extends Kind>(kind: K, id: string) {
    return this.http.get<Envelope<Records[K]>>(this.base + kind + '/' + id);
  }
  create<K extends Kind>(kind: K, body: Writes[K], key: string) {
    return this.http.post<Envelope<Records[K]>>(
      this.base + kind,
      this.writeBody(kind, body, true),
      {
        headers: { 'Idempotency-Key': key },
      },
    );
  }
  patch<K extends Kind>(kind: K, id: string, body: Patches[K], version: number) {
    return this.http.patch<Envelope<Records[K]>>(
      this.base + kind + '/' + id,
      this.writeBody(kind, body),
      {
        headers: {
          'If-Match': '"' + version + '"',
          'Content-Type': 'application/merge-patch+json',
        },
      },
    );
  }
  private writeBody(kind: Kind, body: Writes[Kind] | Patches[Kind], create = false) {
    const fields =
      kind === 'evaluations'
        ? ['teacherId', 'lessonId', 'type', 'maxScore']
        : kind === 'grades'
          ? create
            ? ['evaluationId', 'studentId', 'score']
            : ['score', 'reason']
          : create
            ? ['lessonId', 'studentId', 'occurredOn', 'weekday', 'startTime', 'present']
            : ['occurredOn', 'weekday', 'startTime', 'present'];
    return Object.fromEntries(Object.entries(body).filter(([key]) => fields.includes(key)));
  }
  deactivate(kind: Exclude<Kind, 'attendance-occurrences'>, id: string, version: number) {
    return this.http.delete<void>(this.base + kind + '/' + id, {
      headers: { 'If-Match': '"' + version + '"' },
    });
  }
  entry(id: string, studentId: string, present: boolean, version: number) {
    const url = this.base + 'attendance-occurrences/' + id + '/entries/' + studentId;
    const options = { headers: { 'If-Match': '"' + version + '"' } };
    return present ? this.http.put<void>(url, {}, options) : this.http.delete<void>(url, options);
  }
}
