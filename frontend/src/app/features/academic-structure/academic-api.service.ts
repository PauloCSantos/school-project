import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, expand, reduce } from 'rxjs';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { Kind, RecordData, Write, Patch, Envelope, Page } from './academic.models';
export type {
  Kind,
  Subject,
  Curriculum,
  RecordData,
  Write,
  Patch,
  SubjectWrite,
  SubjectPatch,
  CurriculumWrite,
  CurriculumPatch,
  Envelope,
  Page,
} from './academic.models';
@Injectable({ providedIn: 'root' })
export class AcademicApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL) + '/api/v1/';
  all<T extends RecordData>(kind: Kind) {
    const page = (cursor?: string) =>
      this.http.get<Page<T>>(this.base + kind, {
        params: { 'page[size]': 100, ...(cursor ? { 'page[after]': cursor } : {}) },
      });
    return page().pipe(
      expand((p) => (p.page.next ? page(p.page.next) : EMPTY)),
      reduce((all, p) => [...all, ...p.data], [] as T[]),
    );
  }
  get(kind: Kind, id: string) {
    return this.http.get<Envelope<RecordData>>(this.base + kind + '/' + id);
  }
  create(kind: Kind, body: Write, key: string) {
    return this.http.post<Envelope<RecordData>>(this.base + kind, body, {
      headers: { 'Idempotency-Key': key },
    });
  }
  patch(kind: Kind, id: string, body: Patch, version: number) {
    return this.http.patch<Envelope<RecordData>>(this.base + kind + '/' + id, body, {
      headers: { 'If-Match': '"' + version + '"', 'Content-Type': 'application/merge-patch+json' },
    });
  }
  deactivate(kind: Kind, id: string, version: number) {
    return this.http.delete<void>(this.base + kind + '/' + id, {
      headers: { 'If-Match': '"' + version + '"' },
    });
  }
  relation(curriculum: string, subject: string, add: boolean, version: number) {
    const url = this.base + 'curricula/' + curriculum + '/subjects/' + subject;
    const options = { headers: { 'If-Match': '"' + version + '"' } };
    return add ? this.http.put<void>(url, {}, options) : this.http.delete<void>(url, options);
  }
}
