import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, expand, reduce } from 'rxjs';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { DisplayReference } from '../users/data-access/people-api.service';
import { Meeting } from '../lessons/lessons-api.service';
export type Schedule = {
  id: string;
  studentId: string;
  student: DisplayReference;
  curriculumId: string;
  lessonIds: string[];
  state: 'active' | 'inactive';
  version: number;
};
export type ScheduleWrite = { studentId: string; curriculumId: string; lessonIds?: string[] };
export type Envelope<T> = { data: T; meta: { version: number } };
export type Page<T> = { data: T[]; page: { next: string | null } };
export type EligibleLesson = {
  id: string;
  name: string;
  subjectId: string;
  teacherId: string;
  teacher: DisplayReference;
  semester: number;
  durationMinutes: number;
  meetings: Meeting[];
};
export type EligiblePage = Page<EligibleLesson> & { period: { year: number; semester: number } };
@Injectable({ providedIn: 'root' })
export class SchedulesApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL) + '/api/v1/schedules';
  all() {
    const page = (cursor?: string) =>
      this.http.get<Page<Schedule>>(this.base, {
        params: { 'page[size]': 100, ...(cursor ? { 'page[after]': cursor } : {}) },
      });
    return page().pipe(
      expand((p) => (p.page.next ? page(p.page.next) : EMPTY)),
      reduce((all, p) => [...all, ...p.data], [] as Schedule[]),
    );
  }
  get(id: string) {
    return this.http.get<Envelope<Schedule>>(this.base + '/' + id);
  }
  create(body: ScheduleWrite, key: string) {
    return this.http.post<Envelope<Schedule>>(
      this.base,
      {
        studentId: body.studentId,
        curriculumId: body.curriculumId,
        ...(body.lessonIds !== undefined ? { lessonIds: body.lessonIds } : {}),
      },
      {
        headers: { 'Idempotency-Key': key },
      },
    );
  }
  patch(id: string, curriculumId: string, version: number) {
    return this.http.patch<Envelope<Schedule>>(
      this.base + '/' + id,
      { curriculumId },
      {
        headers: {
          'If-Match': '"' + version + '"',
          'Content-Type': 'application/merge-patch+json',
        },
      },
    );
  }
  deactivate(id: string, version: number) {
    return this.http.delete<void>(this.base + '/' + id, this.headers(version));
  }
  lesson(id: string, lesson: string, add: boolean, version: number) {
    const url = this.base + '/' + id + '/lessons/' + lesson;
    return add
      ? this.http.put<void>(url, {}, this.headers(version))
      : this.http.delete<void>(url, this.headers(version));
  }
  eligible(id: string, cursor?: string) {
    return this.http.get<EligiblePage>(this.base + '/' + id + '/eligible-lessons', {
      params: { 'page[size]': 5, ...(cursor ? { 'page[after]': cursor } : {}) },
    });
  }
  private headers(version: number) {
    return { headers: { 'If-Match': '"' + version + '"' } };
  }
}
