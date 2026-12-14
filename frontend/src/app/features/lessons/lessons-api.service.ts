import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, expand, reduce } from 'rxjs';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { AcademicOperationReceipts } from '../../core/services/academic-operation-receipts.service';
import { DisplayReference } from '../users';
export type LessonEvaluation = { id: string; teacher: string; lesson: string; version?: number };
export type MeetingWrite = { weekday: string; startTime: string };
export type Meeting = MeetingWrite & { id: string };
export type LessonWrite = {
  name: string;
  durationMinutes: number;
  semester: number;
  teacherId: string;
  subjectId: string;
  studentIds?: string[];
  meetings?: MeetingWrite[];
};
export type LessonPatch = Omit<LessonWrite, 'studentIds' | 'meetings'>;
export type Lesson = Omit<LessonWrite, 'studentIds' | 'meetings'> & {
  id: string;
  state: 'active' | 'inactive';
  version: number;
  studentIds: string[];
  teacher: DisplayReference;
  students: DisplayReference[];
  meetings: Meeting[];
};
export type Envelope<T> = { data: T; meta: { version: number } };
export type Page<T> = { data: T[]; page: { next: string | null } };
export type MeetingSlot = { weekday: string; startMinute: number; endMinute: number };
export type AcademicLessonSchedule = {
  id: string;
  lessonId: string;
  version: number;
  teacherId: string;
  durationMinutes: number;
  meetings: (MeetingSlot & { meetingId: string })[];
};
export type AcademicLessonScheduleWrite = Pick<
  AcademicLessonSchedule,
  'teacherId' | 'durationMinutes'
> & {
  meetings: (MeetingSlot & { meetingId?: string })[];
  offeringVersions: { resourceId: string; version: number }[];
};
@Injectable({ providedIn: 'root' })
export class LessonsApi {
  private readonly http = inject(HttpClient);
  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly origin = inject(API_BASE_URL);
  private readonly base = this.origin + '/api/v1/lessons';
  all() {
    const page = (cursor?: string) =>
      this.http.get<Page<Lesson>>(this.base, {
        params: { 'page[size]': 100, ...(cursor ? { 'page[after]': cursor } : {}) },
      });
    return page().pipe(
      expand((p) => (p.page.next ? page(p.page.next) : EMPTY)),
      reduce((all, p) => [...all, ...p.data], [] as Lesson[]),
    );
  }
  evaluations() {
    const page = (offset: number) =>
      this.http.get<LessonEvaluation[]>(this.origin + '/evaluations', {
        params: { quantity: 100, offset },
      });
    return page(0).pipe(
      expand((items, index) => (items.length === 100 ? page((index + 1) * 100) : EMPTY)),
      reduce((all, items) => [...all, ...items], [] as LessonEvaluation[]),
    );
  }
  get(id: string) {
    return this.http.get<Envelope<Lesson>>(this.base + '/' + id);
  }
  academicDistribution(id: string) {
    return this.http.get<Envelope<{ lessonId: string; offerings: { offeringId: string }[] }>>(
      this.base + '/' + encodeURIComponent(id) + '/academic-distribution',
    );
  }
  create(body: LessonWrite, key: string) {
    return this.http.post<Envelope<Lesson>>(this.base, this.writeBody(body, true), {
      headers: { 'Idempotency-Key': key },
    });
  }
  patch(id: string, body: Partial<LessonPatch>, version: number, key?: string) {
    return this.http.patch<Envelope<Lesson>>(this.base + '/' + id, this.writeBody(body), {
      observe: 'response',
      headers: {
        'If-Match': '"' + version + '"',
        'Content-Type': 'application/merge-patch+json',
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
    });
  }
  deactivate(id: string, version: number) {
    return this.http.delete<void>(this.base + '/' + id, this.headers(version));
  }
  student(id: string, student: string, add: boolean, version: number) {
    const url = this.base + '/' + id + '/students/' + student;
    return add
      ? this.http.put<void>(url, {}, this.headers(version))
      : this.http.delete<void>(url, this.headers(version));
  }
  meeting(id: string, body: MeetingWrite, key: string, version: number) {
    return this.http.post<{ data: Meeting }>(this.base + '/' + id + '/meetings', body, {
      headers: { ...this.headers(version).headers, 'Idempotency-Key': key },
    });
  }
  removeMeeting(id: string, meeting: string, version: number, key?: string) {
    return this.http.delete<void>(this.base + '/' + id + '/meetings/' + meeting, {
      headers: { ...this.headers(version).headers, ...(key ? { 'Idempotency-Key': key } : {}) },
    });
  }
  academicSchedule(id: string) {
    return this.http.get<Envelope<AcademicLessonSchedule>>(
      this.base + '/' + encodeURIComponent(id) + '/academic-schedule',
    );
  }
  meetingOptions(
    teacherId: string,
    durationMinutes: number,
    offeringIds: string[],
    lessonId: string,
    cursor?: string,
  ) {
    return this.http.get<Page<MeetingSlot>>(this.origin + '/api/v1/academic/meeting-options', {
      params: {
        teacherId,
        durationMinutes,
        offeringIds,
        lessonId,
        'page[size]': 25,
        ...(cursor ? { 'page[after]': cursor } : {}),
      },
    });
  }
  replaceAcademicSchedule(schedule: AcademicLessonSchedule, body: AcademicLessonScheduleWrite) {
    const command = this.receipts.command(
      'PUT',
      'lessons/' + encodeURIComponent(schedule.lessonId) + '/academic-schedule',
    );
    return {
      command,
      response: this.receipts.send<Envelope<AcademicLessonSchedule>>(
        command,
        body,
        schedule.version,
      ),
    };
  }
  private writeBody(body: Partial<LessonWrite>, create = false): Partial<LessonWrite> {
    const fields: (keyof LessonWrite)[] = [
      'name',
      'durationMinutes',
      'semester',
      'teacherId',
      'subjectId',
      ...(create ? (['studentIds', 'meetings'] as const) : []),
    ];
    return Object.fromEntries(
      fields
        .filter((key) => body[key] !== undefined)
        .map((key) => [
          key,
          key === 'meetings'
            ? body.meetings?.map(({ weekday, startTime }) => ({ weekday, startTime }))
            : body[key],
        ]),
    );
  }
  private headers(version: number) {
    return { headers: { 'If-Match': '"' + version + '"' } };
  }
}
