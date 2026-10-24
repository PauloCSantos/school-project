import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, expand, reduce } from 'rxjs';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { DisplayReference } from '../users/data-access/people-api.service';
export type Kind = 'evaluations' | 'grades' | 'attendance-occurrences';
export type RecordData = {
  id: string;
  version: number;
  state: string;
  lessonId?: string;
  teacherId?: string;
  type?: string;
  maxScore?: number;
  evaluationId?: string;
  studentId?: string;
  score?: number;
  occurredOn?: string;
  weekday?: string;
  startTime?: string;
  presentStudentIds?: string[];
  teacher?: DisplayReference;
  student?: DisplayReference;
  presentStudents?: DisplayReference[];
};
export type RecordWrite = Partial<
  Omit<RecordData, 'id' | 'version' | 'state' | 'teacher' | 'student' | 'presentStudents'>
> & {
  reason?: string;
};
export type Envelope = { data: RecordData; meta: { version: number } };
type Page = { data: RecordData[]; page: { next: string | null } };
@Injectable({ providedIn: 'root' })
export class AcademicRecordsApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL) + '/api/v1/';
  all(kind: Kind) {
    const page = (cursor?: string) =>
      this.http.get<Page>(this.base + kind, {
        params: { 'page[size]': 100, ...(cursor ? { 'page[after]': cursor } : {}) },
      });
    return page().pipe(
      expand((p) => (p.page.next ? page(p.page.next) : EMPTY)),
      reduce((all, p) => [...all, ...p.data], [] as RecordData[]),
    );
  }
  get(kind: Kind, id: string) {
    return this.http.get<Envelope>(this.base + kind + '/' + id);
  }
  create(kind: Kind, body: RecordWrite, key: string) {
    return this.http.post<Envelope>(this.base + kind, this.writeBody(kind, body, true), {
      headers: { 'Idempotency-Key': key },
    });
  }
  patch(kind: Kind, id: string, body: RecordWrite, version: number) {
    return this.http.patch<Envelope>(this.base + kind + '/' + id, this.writeBody(kind, body), {
      headers: { 'If-Match': '"' + version + '"', 'Content-Type': 'application/merge-patch+json' },
    });
  }
  private writeBody(kind: Kind, body: RecordWrite, create = false): RecordWrite {
    const fields: (keyof RecordWrite)[] =
      kind === 'evaluations'
        ? ['teacherId', 'lessonId', 'type', 'maxScore']
        : kind === 'grades'
          ? create
            ? ['evaluationId', 'studentId', 'score']
            : ['score', 'reason']
          : create
            ? ['lessonId', 'occurredOn', 'weekday', 'startTime', 'presentStudentIds']
            : ['occurredOn', 'weekday', 'startTime'];
    return Object.fromEntries(
      fields.filter((key) => body[key] !== undefined).map((key) => [key, body[key]]),
    );
  }
  deactivate(kind: Exclude<Kind, 'attendance-occurrences'>, id: string, version: number) {
    return this.http.delete<void>(this.base + kind + '/' + id, {
      headers: { 'If-Match': '"' + version + '"' },
    });
  }
  entry(id: string, studentId: string, add: boolean, version: number) {
    const url = this.base + 'attendance-occurrences/' + id + '/entries/' + studentId;
    const options = { headers: { 'If-Match': '"' + version + '"' } };
    return add ? this.http.put<void>(url, {}, options) : this.http.delete<void>(url, options);
  }
}
