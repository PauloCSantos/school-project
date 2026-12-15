import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, expand, last, map, reduce } from 'rxjs';
import { academicDecimal, academicScaleMaximum } from '../../shared/academic-decimal';
import { isAcademicTimestamp } from '../../shared/academic-date';
import type { AcademicResult } from '../../shared/academic-result';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import { AcademicOperationReceipts } from '../../core/services/academic-operation-receipts.service';

export type AcademicPeriod = { dateFrom: string; dateTo: string };
export type AcademicRow = {
  rowId: string;
  lesson: {
    id: string;
    name: string;
    semester: number;
    meetings: { id: string; weekday: string; startTime: string }[];
  };
  student: { id: string; displayName: string } | null;
  evaluation: { id: string; type: string; maxScore: number } | null;
  grade: { id: string; score: number } | null;
  attendance: { occurrenceCount: number; presentCount: number };
};
export type AcademicPage = {
  data: AcademicRow[];
  page: { next: string | null };
  period: AcademicPeriod & { scope: 'attendance-only' };
};
export type JourneyChoice = {
  id: string;
  studentId: string;
  currentOrdinal: number;
  enteredOn: string;
};
export type ObligationLabel = { id: string; subjectName: string; ordinal: number };
export type FulfillmentStatus = 'pending' | 'fulfilled' | 'unfulfilled';
export type FulfillmentPeriod = {
  ordinal: number;
  status: FulfillmentStatus;
  obligationCount: number;
  fulfilledCount: number;
  obligations: { obligationId: string; status: FulfillmentStatus }[];
};
type FulfillmentBase = { journeyId: string; periods: FulfillmentPeriod[] };
export type ConclusionState = 'not_recorded' | 'valid' | 'invalid' | 'pending_verification';
export type ManagementFulfillment = FulfillmentBase & {
  scope: 'journey';
  id: string;
  version: number;
  status: FulfillmentStatus;
  conclusionState: ConclusionState;
};
export type AcademicFulfillment =
  | ManagementFulfillment
  | (FulfillmentBase & { scope: 'own_journey'; status: FulfillmentStatus })
  | (FulfillmentBase & { scope: 'authorized_obligations' });
export type ConclusionWrite = { state: 'valid' | 'invalid'; reason: string };
export type ConclusionEvent = Omit<ConclusionWrite, 'state'> & {
  state: 'valid' | 'invalid' | 'pending_verification';
  id: string;
  version: number;
  journeyId: string;
  actorId: string;
  recordedAt: string;
  previousConclusionId?: string;
};

type Page<T> = { data: T[]; page: { next: string | null } };

export class InvalidAcademicResponse extends Error {}
const object = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const text = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
const uuid = (x: unknown): x is string =>
  typeof x === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const number = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const count = (x: unknown): x is number => number(x) && Number.isInteger(x) && x >= 0;
export function civilDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function row(value: unknown): value is AcademicRow {
  if (!object(value) || !text(value['rowId'])) return false;
  const lesson = value['lesson'],
    student = value['student'],
    evaluation = value['evaluation'],
    grade = value['grade'],
    attendance = value['attendance'];
  return (
    object(lesson) &&
    uuid(lesson['id']) &&
    text(lesson['name']) &&
    [1, 2].includes(Number(lesson['semester'])) &&
    typeof lesson['semester'] === 'number' &&
    Array.isArray(lesson['meetings']) &&
    lesson['meetings'].every(
      (meeting: unknown) =>
        object(meeting) &&
        uuid(meeting['id']) &&
        ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].includes(
          String(meeting['weekday']),
        ) &&
        typeof meeting['startTime'] === 'string' &&
        /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(meeting['startTime']),
    ) &&
    (student === null ||
      (object(student) && uuid(student['id']) && text(student['displayName']))) &&
    (evaluation === null ||
      (object(evaluation) &&
        uuid(evaluation['id']) &&
        text(evaluation['type']) &&
        number(evaluation['maxScore']) &&
        evaluation['maxScore'] > 0)) &&
    (grade === null ||
      (object(grade) &&
        uuid(grade['id']) &&
        number(grade['score']) &&
        grade['score'] >= 0 &&
        object(evaluation) &&
        number(evaluation['maxScore']) &&
        grade['score'] <= evaluation['maxScore'] &&
        student !== null)) &&
    object(attendance) &&
    count(attendance['occurrenceCount']) &&
    count(attendance['presentCount']) &&
    attendance['presentCount'] <= attendance['occurrenceCount'] &&
    (student !== null || attendance['presentCount'] === 0)
  );
}
export function academicPage(value: unknown, period: AcademicPeriod): AcademicPage {
  if (
    !object(value) ||
    !Array.isArray(value['data']) ||
    !value['data'].every(row) ||
    !object(value['page']) ||
    !(value['page']['next'] === null || text(value['page']['next'])) ||
    !object(value['period']) ||
    value['period']['scope'] !== 'attendance-only' ||
    value['period']['dateFrom'] !== period.dateFrom ||
    value['period']['dateTo'] !== period.dateTo ||
    new Set(value['data'].map((item) => item.rowId)).size !== value['data'].length ||
    (value['data'].length === 0 && value['page']['next'] !== null)
  ) {
    throw new InvalidAcademicResponse('Resposta acadêmica inválida.');
  }
  return {
    data: value['data'],
    page: { next: value['page']['next'] },
    period: { ...period, scope: 'attendance-only' },
  };
}
function scopedPage<T>(
  value: unknown,
  accepts: (row: unknown) => row is T,
  identity: (row: T) => string,
): Page<T> {
  if (
    !object(value) ||
    !Array.isArray(value['data']) ||
    !value['data'].every(accepts) ||
    !object(value['page']) ||
    !(value['page']['next'] === null || text(value['page']['next'])) ||
    (value['data'].length === 0 && value['page']['next'] !== null) ||
    new Set(value['data'].map(identity)).size !== value['data'].length
  )
    throw new InvalidAcademicResponse('Resposta acadêmica inválida.');

  return { data: value['data'], page: { next: value['page']['next'] } };
}

function journeyChoice(value: unknown): value is JourneyChoice {
  return (
    object(value) &&
    uuid(value['id']) &&
    uuid(value['studentId']) &&
    count(value['currentOrdinal']) &&
    value['currentOrdinal'] > 0 &&
    typeof value['enteredOn'] === 'string' &&
    civilDate(value['enteredOn'])
  );
}

function obligationLabel(value: unknown): value is ObligationLabel {
  return (
    object(value) &&
    uuid(value['id']) &&
    text(value['subjectName']) &&
    count(value['ordinal']) &&
    value['ordinal'] > 0
  );
}

function decimalOrNull(value: unknown): boolean {
  return value === null || (typeof value === 'string' && academicDecimal(value) === value);
}

function journeyResult(value: unknown, journeyId: string): value is AcademicResult {
  if (!object(value) || value['journeyId'] !== journeyId || !uuid(value['obligationId']))
    return false;
  const source = value['sourceKind'];
  const attendance = value['attendanceStatus'];
  if (
    (source !== 'local' && source !== 'full_recognition' && source !== 'partial_entry') ||
    (value['attemptId'] !== undefined && !uuid(value['attemptId'])) ||
    typeof value['ceiling'] !== 'string' ||
    academicScaleMaximum(value['ceiling']) !== value['ceiling'] ||
    !decimalOrNull(value['currentFinal']) ||
    !decimalOrNull(value['gradePercent']) ||
    !decimalOrNull(value['attendancePercent']) ||
    (value['regularFinal'] !== undefined && !decimalOrNull(value['regularFinal'])) ||
    (value['recoveryScore'] !== undefined && !decimalOrNull(value['recoveryScore'])) ||
    !['approved', 'failed', 'pending'].some((status) => status === value['status'])
  )
    return false;

  if (attendance === undefined) return true;
  if (attendance === 'calculated') return value['attendancePercent'] !== null;
  if (attendance === 'pending') return value['attendancePercent'] === null;
  return (
    attendance === 'not_assessable' &&
    source !== 'full_recognition' &&
    uuid(value['attemptId']) &&
    value['attendancePercent'] === null &&
    value['realizedCount'] === 0 &&
    (value['presentCount'] === undefined || value['presentCount'] === 0)
  );
}

function fulfillmentStatus(value: unknown): value is FulfillmentStatus {
  return value === 'pending' || value === 'fulfilled' || value === 'unfulfilled';
}

function fulfillmentPeriod(value: unknown): value is FulfillmentPeriod {
  if (!object(value) || !count(value['ordinal']) || !value['ordinal'] ||
      !fulfillmentStatus(value['status']) || !Array.isArray(value['obligations'])) return false;
  const rows = value['obligations'];
  return rows.length > 0 && rows.every(
    (row: unknown) => object(row) && uuid(row['obligationId']) && fulfillmentStatus(row['status']),
  ) && new Set(rows.map(row => row.obligationId)).size === rows.length &&
    value['obligationCount'] === rows.length &&
    value['fulfilledCount'] === rows.filter(row => row.status === 'fulfilled').length;
}

function fulfillment(
  value: unknown, journeyId: string, expectedScope: AcademicFulfillment['scope'], etag: string | null,
): AcademicFulfillment {
  const error = () => new InvalidAcademicResponse('Resposta de cumprimento inválida.');
  if (!object(value) || !object(value['data']) || !object(value['meta'])) throw error();
  const data = value['data'];
  const meta = value['meta'];
  const periods = data['periods'];
  if (data['scope'] !== expectedScope || data['journeyId'] !== journeyId ||
      !Array.isArray(periods) || !periods.every(fulfillmentPeriod) ||
      new Set(periods.map(period => period.ordinal)).size !== periods.length) throw error();
  const base = { journeyId, periods };
  if (expectedScope === 'journey') {
    const { id, version, status, conclusionState } = data;
    if (id !== journeyId || !count(version) || !version || version !== meta['version'] ||
        (etag !== null && etag !== '"' + version + '"') || !fulfillmentStatus(status) ||
        (conclusionState !== 'not_recorded' && conclusionState !== 'valid' &&
          conclusionState !== 'invalid' && conclusionState !== 'pending_verification')) throw error();
    return { ...base, id, scope: expectedScope, version, status, conclusionState };
  }
  if ('version' in data || 'conclusionState' in data || 'version' in meta ||
      typeof meta['projectionTag'] !== 'string' || !/^scope-[0-9a-f]{64}$/.test(meta['projectionTag']) ||
      (etag !== null && etag !== '"' + meta['projectionTag'] + '"')) throw error();
  if (expectedScope === 'own_journey') {
    if (!fulfillmentStatus(data['status'])) throw error();
    return { ...base, scope: expectedScope, status: data['status'] };
  }
  if ('status' in data || periods.length === 0) throw error();
  return { ...base, scope: expectedScope };
}

export function isConclusionEvent(value: unknown, journeyId: string): value is ConclusionEvent {
  return object(value) && uuid(value['id']) && value['journeyId'] === journeyId &&
    count(value['version']) && value['version'] > 0 &&
    ['valid', 'invalid', 'pending_verification'].some(state => state === value['state']) &&
    uuid(value['actorId']) && isAcademicTimestamp(value['recordedAt']) && text(value['reason']) &&
    (value['previousConclusionId'] === undefined || uuid(value['previousConclusionId']));
}

@Injectable({ providedIn: 'root' })
export class AcademicViewApi {
  private readonly http = inject(HttpClient);
  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly base = inject(API_BASE_URL) + '/api/v1/';
  private readonly url = this.base + 'academic-view';
  query(period: AcademicPeriod, cursor?: string) {
    return this.http
      .get<unknown>(this.url, {
        params: { ...period, 'page[size]': 25, ...(cursor ? { 'page[after]': cursor } : {}) },
      })
      .pipe(map((value) => academicPage(value, period)));
  }

  journeys(cursor?: string) {
    return this.readPage('academic/journeys', journeyChoice, (row) => row.id, cursor);
  }

  results(journeyId: string, cursor?: string) {
    return this.readPage(
      this.journeyPath(journeyId) + '/results',
      (row): row is AcademicResult => journeyResult(row, journeyId),
      (row) => row.obligationId,
      cursor,
    );
  }

  resultForObligation(journeyId: string, obligationId: string) {
    return this.results(journeyId).pipe(
      expand((page) => page.page.next && !page.data.some((row) => row.obligationId === obligationId)
        ? this.results(journeyId, page.page.next)
        : EMPTY),
      last(),
      map(({ data }) => ({
        data: data.filter((row) => row.obligationId === obligationId),
        page: { next: null },
      })),
    );
  }

  obligationLabels(journeyId: string) {
    const page = (cursor?: string) =>
      this.readPage(this.journeyPath(journeyId) + '/obligations', obligationLabel, (row) => row.id, cursor);
    return page().pipe(
      expand((result) => (result.page.next ? page(result.page.next) : EMPTY)),
      reduce((labels, result) => [...labels, ...result.data], [] as ObligationLabel[]),
    );
  }

  fulfillment(journeyId: string, scope: AcademicFulfillment['scope']) {
    return this.http.get<unknown>(this.base + this.journeyPath(journeyId) + '/fulfillment', {
      observe: 'response',
    }).pipe(map((response) => {
      if (response.status !== 200) throw new InvalidAcademicResponse('Resposta de cumprimento inválida.');
      return fulfillment(response.body, journeyId, scope, response.headers.get('ETag'));
    }));
  }

  conclusions(journeyId: string, cursor?: string) {
    return this.readPage(
      this.journeyPath(journeyId) + '/conclusions',
      (row): row is ConclusionEvent => isConclusionEvent(row, journeyId),
      row => row.id,
      cursor,
    );
  }

  confirmConclusion(snapshot: ManagementFulfillment, body: ConclusionWrite) {
    const command = this.receipts.command(
      'POST', this.journeyPath(snapshot.journeyId) + '/conclusions',
    );
    return {
      command,
      response: this.receipts.send<{ data: ConclusionEvent; meta: { version: number } }>(
        command, body, snapshot.version,
      ),
    };
  }

  private journeyPath(journeyId: string) {
    return 'academic/journeys/' + encodeURIComponent(journeyId);
  }

  private readPage<T>(
    path: string,
    accepts: (row: unknown) => row is T,
    identity: (row: T) => string,
    cursor?: string,
  ) {
    return this.http
      .get<unknown>(this.base + path, {
        params: { 'page[size]': 25, ...(cursor ? { 'page[after]': cursor } : {}) },
      })
      .pipe(map((value) => scopedPage(value, accepts, identity)));
  }
}
