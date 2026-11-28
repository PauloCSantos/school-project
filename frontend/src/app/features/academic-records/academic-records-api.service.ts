import { inject, Injectable } from '@angular/core';
import { HttpClient, HttpResponse } from '@angular/common/http';
import { EMPTY, Observable, expand, map, reduce } from 'rxjs';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import {
  AcademicCommand,
  AcademicOperationReceipts,
} from '../../core/services/academic-operation-receipts.service';
import type { Offering } from '../academic-structure';
import {
  AcademicAttemptEvaluationRequirement,
  AcademicDistribution,
  AcademicDistributionWrite,
  AcademicGradeBatchResult,
  AcademicGradeBatchWrite,
  AcademicOccurrence,
  AcademicOccurrenceStateWrite,
  AcademicOccurrenceWrite,
  AcademicRecovery,
  AcademicRecoveryWrite,
  AcademicResult,
  AcademicRosterEntry,
  AttendanceOccurrence,
  ConcludedCorrection,
  isConcludedCorrection,
  ConcludedCorrectionWrite,
  ConcludedReversalWrite,
  OfferingPending,
  OfferingPendingSummary,
  Envelope,
  Kind,
  Patches,
  Records,
  Writes,
} from './academic-records.models';
import { academicDecimal } from './academic-routine.forms';

type Page<T> = { data: T[]; page: { next: string | null } };
export type PreparedAcademicWrite<T> = {
  command: AcademicCommand;
  operationId: string;
  response: Observable<HttpResponse<Envelope<T>>>;
};

const occurrencesPath = 'academic/occurrences';
const createOperations = {
  evaluations: 'createEvaluation',
  grades: 'createGrade',
  'attendance-occurrences': 'createAttendanceOccurrence',
} satisfies Record<Kind, string>;
const patchOperations = {
  evaluations: 'updateEvaluation',
  grades: 'correctGrade',
  'attendance-occurrences': 'updateAttendanceOccurrence',
} satisfies Record<Kind, string>;
@Injectable({ providedIn: 'root' })
export class AcademicRecordsApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL) + '/api/v1/';
  private readonly receipts = inject(AcademicOperationReceipts);

  all<K extends Kind>(kind: K) {
    return this.list<Records[K]>(kind);
  }

  gradesForEvaluation(evaluationId: string) {
    return this.list<Records['grades']>('grades', { evaluationId });
  }

  distribution(lessonId: string) {
    return this.http.get<Envelope<AcademicDistribution>>(this.base + this.distributionPath(lessonId));
  }

  offering(offeringId: string) {
    return this.http.get<Envelope<Offering>>(
      this.base + 'academic/offerings/' + encodeURIComponent(offeringId),
    );
  }

  pendingSummary(offeringId: string) {
    return this.http.get<Envelope<OfferingPendingSummary>>(
      this.base + this.offeringPath(offeringId) + '/pending-summary',
    );
  }

  pendingItems(offeringId: string) {
    return this.list<OfferingPending>(this.offeringPath(offeringId) + '/pending');
  }

  closeOffering(offeringId: string, version: number) {
    return this.prepare<Offering>(
      'POST', this.offeringPath(offeringId) + '/close', 'closeAcademicOffering', {}, version,
    );
  }

  corrections(offeringId: string) {
    return this.list<unknown>(this.offeringPath(offeringId) + '/corrections').pipe(
      map(events => events.map(event => {
        if (!isConcludedCorrection(event) || event.offeringId !== offeringId)
          throw new Error('Histórico de ajustes sem confirmação.');
        return event;
      })),
    );
  }

  correctConcluded(offeringId: string, version: number, body: ConcludedCorrectionWrite) {
    return this.prepare<ConcludedCorrection>(
      'POST', this.offeringPath(offeringId) + '/corrections',
      'correctConcludedAcademicRecord', body, version,
    );
  }

  reverseConcluded(offeringId: string, version: number, body: ConcludedReversalWrite) {
    return this.prepare<ConcludedCorrection>(
      'POST', this.offeringPath(offeringId) + '/reversals',
      'reverseConcludedAcademicCorrection', body, version,
    );
  }

  private offeringPath(offeringId: string) {
    return 'academic/offerings/' + encodeURIComponent(offeringId);
  }

  results(journeyId: string, attemptId: string) {
    return this.list<AcademicResult>(
      'academic/journeys/' + encodeURIComponent(journeyId) + '/results',
      { attemptId },
    );
  }

  recoveries(attemptId: string) {
    return this.list<AcademicRecovery>(
      'academic/attempts/' + encodeURIComponent(attemptId) + '/recoveries',
    );
  }

  recoveryPolicy(policyId: string) {
    return this.http.get<
      Envelope<{ id: string; recoveryMode: AcademicRecovery['mode'] | 'none' }>
    >(this.base + 'academic/policies/' + encodeURIComponent(policyId));
  }

  recordRecovery(body: AcademicRecoveryWrite) {
    return this.prepare<AcademicRecovery>(
      'POST',
      'academic/recoveries',
      'recordAcademicRecovery',
      body,
    );
  }

  requirements(attemptId: string) {
    return this.list<AcademicAttemptEvaluationRequirement>(
      'academic/attempts/' + encodeURIComponent(attemptId) + '/evaluation-requirements',
    );
  }

  occurrences(lessonId: string) {
    return this.list<AcademicOccurrence>(occurrencesPath, { lessonId });
  }

  occurrence(occurrenceId: string) {
    return this.http.get<Envelope<AcademicOccurrence>>(
      this.base + occurrencesPath + '/' + encodeURIComponent(occurrenceId),
    );
  }

  roster(occurrenceId: string) {
    return this.list<AcademicRosterEntry>(occurrencesPath + '/' + encodeURIComponent(occurrenceId) + '/roster');
  }

  private list<T>(path: string, filters: Record<string, string> = {}) {
    const page = (cursor?: string) =>
      this.http.get<Page<T>>(this.base + path, {
        params: { ...filters, 'page[size]': 100, ...(cursor ? { 'page[after]': cursor } : {}) },
      });
    return page().pipe(
      expand((p) => (p.page.next ? page(p.page.next) : EMPTY)),
      reduce((all, p) => [...all, ...p.data], [] as T[]),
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
        ? ['teacherId', 'lessonId', 'type', 'maxScore', 'assessedOn', 'applicationStatus', 'appliedAt']
        : kind === 'grades'
          ? create
            ? ['evaluationId', 'studentId', 'score', 'attemptId']
            : ['score', 'reason', 'attemptId']
          : create
            ? ['lessonId', 'studentId', 'occurredOn', 'weekday', 'startTime', 'present', 'realizedOccurrenceId']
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

  prepareCreate<K extends Kind>(kind: K, body: Writes[K], scoreLexeme?: string) {
    return this.prepare<Records[K]>(
      'POST',
      kind,
      createOperations[kind],
      this.protectedBody(kind, body, true, scoreLexeme),
    );
  }

  preparePatch<K extends Kind>(
    kind: K,
    id: string,
    body: Patches[K],
    version: number,
    scoreLexeme?: string,
  ) {
    return this.prepare<Records[K]>(
      'PATCH',
      kind + '/' + encodeURIComponent(id),
      patchOperations[kind],
      this.protectedBody(kind, body, false, scoreLexeme),
      version,
    );
  }

  prepareDeactivate(kind: 'evaluations' | 'grades', id: string, version: number) {
    return this.prepare<never>(
      'DELETE',
      kind + '/' + encodeURIComponent(id),
      kind === 'evaluations' ? 'deactivateEvaluation' : 'inactivateGrade',
      undefined,
      version,
    );
  }

  replaceDistribution(lessonId: string, version: number, body: AcademicDistributionWrite) {
    return this.prepare<AcademicDistribution>(
      'PUT',
      this.distributionPath(lessonId),
      'replaceAcademicDistribution',
      body,
      version,
    );
  }

  writeGradeBatch(evaluationId: string, version: number, body: AcademicGradeBatchWrite) {
    return this.prepare<AcademicGradeBatchResult>(
      'POST',
      'evaluations/' + encodeURIComponent(evaluationId) + '/grade-batches',
      'writeAtomicGradeBatch',
      body,
      version,
    );
  }

  declareOccurrence(body: AcademicOccurrenceWrite) {
    return this.prepare<AcademicOccurrence>(
      'POST',
      occurrencesPath,
      'declareAcademicOccurrence',
      body,
    );
  }

  setOccurrenceState(occurrenceId: string, version: number, body: AcademicOccurrenceStateWrite) {
    return this.prepare<AcademicOccurrence>(
      'PUT',
      occurrencesPath + '/' + encodeURIComponent(occurrenceId) + '/state',
      'setAcademicOccurrenceState',
      body,
      version,
    );
  }

  markAttendance(occurrence: AcademicOccurrence, row: AcademicRosterEntry, present: boolean) {
    if (row.status === 'recorded') {
      return this.prepare<AttendanceOccurrence>(
        present ? 'PUT' : 'DELETE',
        'attendance-occurrences/' + encodeURIComponent(row.attendanceId) + '/entries/' +
          encodeURIComponent(row.studentId),
        present ? 'markStudentPresent' : 'markStudentAbsent',
        present ? {} : undefined,
        row.attendanceVersion,
      );
    }
    const hour = Math.floor(occurrence.startMinute / 60).toString().padStart(2, '0');
    const minute = (occurrence.startMinute % 60).toString().padStart(2, '0');
    return this.prepareCreate('attendance-occurrences', {
      lessonId: occurrence.lessonId,
      studentId: row.studentId,
      occurredOn: occurrence.occurredOn,
      weekday: occurrence.weekday,
      startTime: hour + ':' + minute,
      present,
      realizedOccurrenceId: occurrence.id,
    });
  }

  private prepare<T>(
    method: AcademicCommand['method'],
    path: string,
    operationId: string,
    body?: unknown,
    version?: number,
  ): PreparedAcademicWrite<T> {
    const command = this.receipts.command(method, path);
    return { command, operationId, response: this.receipts.send<Envelope<T>>(command, body, version) };
  }

  private distributionPath(lessonId: string) {
    return 'lessons/' + encodeURIComponent(lessonId) + '/academic-distribution';
  }

  private protectedBody(
    kind: Kind,
    body: Writes[Kind] | Patches[Kind],
    create: boolean,
    scoreLexeme?: string,
  ) {
    const fields = this.writeBody(kind, body, create);
    if (kind !== 'grades' || scoreLexeme === undefined) return fields;
    const score = academicDecimal(scoreLexeme);
    if (score === null) throw new Error('Informe uma nota decimal válida.');
    delete fields['score'];
    // Angular serializes a Number with binary precision and may emit exponent notation.
    // The linked grade API reads the JSON numeric lexeme to preserve every decimal digit.
    const prefix = JSON.stringify(fields).slice(0, -1);
    return new Blob([prefix, Object.keys(fields).length ? ',' : '', '"score":', score, '}'], {
      type: 'application/json',
    });
  }
}
