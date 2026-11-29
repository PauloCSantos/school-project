import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { EMPTY, expand, reduce } from 'rxjs';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { AcademicCommand, AcademicOperationReceipts } from './academic-operation-receipts.service';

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

type Page = { data: AcademicAttempt[]; page: { next: string | null } };
type AttemptEnvelope = { data: AcademicAttempt; meta: { version: number } };

const attemptsPath = 'academic/attempts';

@Injectable({ providedIn: 'root' })
export class AcademicParticipationApi {
  private readonly http = inject(HttpClient);
  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly base = inject(API_BASE_URL) + '/api/v1/' + attemptsPath;

  attempts(filters: AttemptFilters) {
    const page = (cursor?: string) =>
      this.http.get<Page>(this.base, {
        params: { ...filters, 'page[size]': 100, ...(cursor ? { 'page[after]': cursor } : {}) },
      });
    return page().pipe(
      expand((result) => (result.page.next ? page(result.page.next) : EMPTY)),
      reduce((all, result) => [...all, ...result.data], [] as AcademicAttempt[]),
    );
  }

  attempt(id: string) {
    return this.http.get<AttemptEnvelope>(this.base + '/' + encodeURIComponent(id));
  }

  createAttempt(body: AttemptSelection | AttemptWrite) {
    return this.prepare('POST', attemptsPath, body);
  }

  updateParticipation(attempt: AcademicAttempt, body: Participation & { reason: string }) {
    return this.prepare('PUT', this.participationPath(attempt.id), body, attempt.version);
  }

  endParticipation(attempt: AcademicAttempt) {
    return this.prepare('DELETE', this.participationPath(attempt.id), undefined, attempt.version);
  }

  private prepare(method: AcademicCommand['method'], path: string, body?: unknown, version?: number) {
    const command = this.receipts.command(method, path);
    return { command, response: this.receipts.send<AttemptEnvelope>(command, body, version) };
  }

  private participationPath(id: string) {
    return attemptsPath + '/' + encodeURIComponent(id) + '/participation';
  }
}
