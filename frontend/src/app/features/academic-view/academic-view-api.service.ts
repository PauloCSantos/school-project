import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { map } from 'rxjs';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';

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
@Injectable({ providedIn: 'root' })
export class AcademicViewApi {
  private readonly http = inject(HttpClient);
  private readonly url = inject(API_BASE_URL) + '/api/v1/academic-view';
  query(period: AcademicPeriod, cursor?: string) {
    return this.http
      .get<unknown>(this.url, {
        params: { ...period, 'page[size]': 25, ...(cursor ? { 'page[after]': cursor } : {}) },
      })
      .pipe(map((value) => academicPage(value, period)));
  }
}
