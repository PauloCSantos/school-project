import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, expand, reduce } from 'rxjs';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import {
  AcademicCommand,
  AcademicOperationReceipts,
} from '../../core/services/academic-operation-receipts.service';
import type { Offering, OfferingLesson, Structure } from '../academic-structure/academic.models';
import { DisplayReference } from '../users';
import { Meeting } from '../lessons';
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
export type JourneyOfferingLesson = OfferingLesson & {
  offeringContext?: { curriculumName: string; cohort: string; ordinal: number };
};
export type JourneyWrite = { studentId: string; curriculumId: string; enteredOn: string };
export type AcademicJourney = JourneyWrite & {
  id: string;
  version: number;
  baseDate: string;
  baseOrdinal: number;
  currentOrdinal: number;
  status: 'ongoing' | 'completed';
  policyId: string;
};
export type JourneyObligation = {
  id: string;
  subjectId: string;
  subjectName: string;
  ordinal: number;
  gradeCeiling: string;
};
export type PlacementWrite = { baseDate: string; baseOrdinal: number; reason: string };
export type AcademicPlacement = PlacementWrite & {
  id: string;
  version: number;
  journeyId: string;
  beforeDate: string;
  beforeOrdinal: number;
  actorId: string;
  recordedAt: string;
};
export type JourneyAddition = {
  journeys: { resourceId: string; version: number }[];
  subjects: { subjectId: string; ordinal: number }[];
  reason: string;
};
export type Participation = {
  participationFrom: string;
  participationTo?: string;
  localEvaluationIds: string[];
  coveredEvaluationIds: string[];
};
export type AttemptSelection = {
  journeyId: string;
  journeyVersion: number;
  offeringId: string;
  lessonId: string;
  lessonVersion: number;
};
export type AttemptWrite = AttemptSelection &
  Participation & {
    offeringVersion: number;
    obligationId: string;
  };
export type AcademicAttempt = Participation & {
  id: string;
  version: number;
  studentId: string;
  journeyId: string;
  offeringId: string;
  lessonId: string;
  obligationId: string;
  destinationCurriculumId: string;
  originCurriculumId: string;
} & ({ state: 'active' } | { state: 'ended'; endedOn: string });
export type AttemptFilters = Partial<
  Pick<AcademicAttempt, 'journeyId' | 'offeringId' | 'lessonId' | 'studentId' | 'state'>
>;
export type ParticipationEvaluation = { id: string; lessonId: string; type: string; state: string };

@Injectable({ providedIn: 'root' })
export class SchedulesApi {
  private readonly http = inject(HttpClient);
  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly api = inject(API_BASE_URL) + '/api/v1/';
  private readonly base = this.api + 'schedules';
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
  journeys() {
    return this.list<AcademicJourney>('academic/journeys');
  }
  journey(id: string) {
    return this.http.get<Envelope<AcademicJourney>>(this.api + this.journeyPath(id));
  }
  obligations(id: string) {
    return this.list<JourneyObligation>(this.journeyPath(id) + '/obligations');
  }
  adjustments(id: string) {
    return this.list<AcademicPlacement>(this.journeyPath(id) + '/adjustments');
  }
  journeyCatalog(id: string, year: number, calendarPeriod: 1 | 2) {
    return this.list<JourneyOfferingLesson>(this.journeyPath(id) + '/eligible-lessons', {
      year,
      calendarPeriod,
    });
  }
  offering(id: string) {
    return this.http.get<Envelope<Offering>>(
      this.api + 'academic/offerings/' + encodeURIComponent(id),
    );
  }
  lessonEvaluations(lessonId: string) {
    return this.list<ParticipationEvaluation>('evaluations', { lessonId });
  }
  attempts(filters: AttemptFilters) {
    return this.list<AcademicAttempt>('academic/attempts', filters);
  }
  attempt(id: string) {
    return this.http.get<Envelope<AcademicAttempt>>(
      this.api + 'academic/attempts/' + encodeURIComponent(id),
    );
  }
  createJourney(body: JourneyWrite) {
    return this.prepare<AcademicJourney>('POST', 'academic/journeys', body);
  }
  adjust(journey: AcademicJourney, body: PlacementWrite) {
    return this.prepare<AcademicPlacement>(
      'POST',
      this.journeyPath(journey.id) + '/adjustments',
      body,
      journey.version,
    );
  }
  addFutureSubjects(structure: Structure, body: JourneyAddition) {
    return this.prepare<Structure>(
      'POST',
      'curricula/' + encodeURIComponent(structure.curriculumId) + '/journey-additions',
      body,
      structure.version,
    );
  }
  createAttempt(body: AttemptSelection | AttemptWrite) {
    return this.prepare<AcademicAttempt>('POST', 'academic/attempts', body);
  }
  updateParticipation(attempt: AcademicAttempt, body: Participation & { reason: string }) {
    return this.prepare<AcademicAttempt>(
      'PUT',
      this.participationPath(attempt.id),
      body,
      attempt.version,
    );
  }
  endParticipation(attempt: AcademicAttempt) {
    return this.prepare<AcademicAttempt>(
      'DELETE',
      this.participationPath(attempt.id),
      undefined,
      attempt.version,
    );
  }
  private list<T>(path: string, filters: Record<string, string | number> = {}) {
    const page = (cursor?: string) =>
      this.http.get<Page<T>>(this.api + path, {
        params: { ...filters, 'page[size]': 100, ...(cursor ? { 'page[after]': cursor } : {}) },
      });
    return page().pipe(
      expand((result) => (result.page.next ? page(result.page.next) : EMPTY)),
      reduce((all, result) => [...all, ...result.data], [] as T[]),
    );
  }
  private prepare<T>(
    method: AcademicCommand['method'],
    path: string,
    body?: unknown,
    version?: number,
  ) {
    const command = this.receipts.command(method, path);
    return { command, response: this.receipts.send<Envelope<T>>(command, body, version) };
  }
  private journeyPath(id: string) {
    return 'academic/journeys/' + encodeURIComponent(id);
  }
  private participationPath(id: string) {
    return 'academic/attempts/' + encodeURIComponent(id) + '/participation';
  }
  private headers(version: number) {
    return { headers: { 'If-Match': '"' + version + '"' } };
  }
}
