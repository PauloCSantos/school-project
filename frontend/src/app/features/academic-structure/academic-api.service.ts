import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { EMPTY, expand, reduce } from 'rxjs';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import {
  AcademicCommand,
  AcademicOperationReceipts,
} from '../../core/services/academic-operation-receipts.service';
import {
  Kind,
  Curriculum,
  CurriculumPatch,
  RecordData,
  Write,
  Patch,
  Envelope,
  Page,
  Shift,
  ShiftWrite,
  Policy,
  PolicyWrite,
  Structure,
  StructureWrite,
  ReadyCurriculum,
  Offering,
  OfferingWrite,
  OfferingLesson,
  OfferingLessonWrite,
} from './academic.models';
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
type CurriculumWriteCommand =
  | { method: 'PATCH'; body: CurriculumPatch }
  | { method: 'PUT'; subjectId: string }
  | { method: 'DELETE'; subjectId?: string };

@Injectable({ providedIn: 'root' })
export class AcademicApi {
  private readonly http = inject(HttpClient);
  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly base = inject(API_BASE_URL) + '/api/v1/';

  all<T extends RecordData>(kind: Kind) {
    return this.list<T>(kind);
  }

  private list<T>(path: string) {
    const page = (cursor?: string) =>
      this.http.get<Page<T>>(this.base + path, {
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
    const path = this.curriculumSubjectPath('curricula/' + encodeURIComponent(curriculum), subject);
    const url = this.base + path;
    const options = { headers: { 'If-Match': '"' + version + '"' } };
    return add ? this.http.put<void>(url, {}, options) : this.http.delete<void>(url, options);
  }

  prepareCurriculumWrite(curriculumId: string, version: number, action: CurriculumWriteCommand) {
    const path = 'curricula/' + encodeURIComponent(curriculumId);
    switch (action.method) {
      case 'PATCH':
        return this.prepare<Curriculum>('PATCH', path, action.body, version);
      case 'PUT':
        return this.prepare<Curriculum>(
          'PUT',
          this.curriculumSubjectPath(path, action.subjectId),
          {},
          version,
        );
      case 'DELETE':
        return this.prepare<Curriculum>(
          'DELETE',
          action.subjectId ? this.curriculumSubjectPath(path, action.subjectId) : path,
          undefined,
          version,
        );
    }
  }

  shifts() {
    return this.list<Shift>('academic/shifts');
  }

  shift(shiftId: string) {
    return this.http.get<Envelope<Shift>>(this.base + 'academic/shifts/' + encodeURIComponent(shiftId));
  }

  offering(offeringId: string) {
    return this.http.get<Envelope<Offering>>(this.base + this.offeringPath(offeringId));
  }

  policies() {
    return this.list<Policy>('academic/policies');
  }

  policy(policyId: string) {
    return this.http.get<Envelope<Policy>>(this.base + 'academic/policies/' + encodeURIComponent(policyId));
  }

  currentPolicy() {
    return this.http.get<Envelope<Policy>>(this.base + 'academic/policies/current');
  }

  structure(curriculumId: string) {
    return this.http.get<Envelope<Structure>>(this.base + this.structurePath(curriculumId));
  }

  readyCurricula() {
    return this.list<ReadyCurriculum>('academic/curriculum-options');
  }

  offerings() {
    return this.list<Offering>('academic/offerings');
  }

  offeringLessons(offeringId: string) {
    return this.list<OfferingLesson>(this.offeringPath(offeringId) + '/lessons');
  }

  saveShift(body: ShiftWrite, shift?: Shift) {
    const path = 'academic/shifts' + (shift ? '/' + encodeURIComponent(shift.id) : '');
    return this.prepare<Shift>(shift ? 'PUT' : 'POST', path, body, shift?.version);
  }

  createPolicy(body: PolicyWrite) {
    return this.prepare<Policy>('POST', 'academic/policies', body);
  }

  configureStructure(curriculumId: string, version: number, body: StructureWrite) {
    return this.prepare<Structure>('PUT', this.structurePath(curriculumId), body, version);
  }

  createOffering(body: OfferingWrite) {
    return this.prepare<Offering>('POST', 'academic/offerings', body);
  }

  associateOfferingLesson(offering: Offering, lessonId: string, body: OfferingLessonWrite) {
    const path = this.offeringPath(offering.id) + '/lessons/' + encodeURIComponent(lessonId);
    return this.prepare<Offering>('PUT', path, body, offering.version);
  }

  private prepare<T>(method: AcademicCommand['method'], path: string, body: unknown, version?: number) {
    const command = this.receipts.command(method, path);
    return { command, response: this.receipts.send<Envelope<T>>(command, body, version) };
  }

  private curriculumSubjectPath(curriculumPath: string, subjectId: string) {
    return curriculumPath + '/subjects/' + encodeURIComponent(subjectId);
  }

  private structurePath(curriculumId: string) {
    return 'curricula/' + encodeURIComponent(curriculumId) + '/academic-structure';
  }

  private offeringPath(offeringId: string) {
    return 'academic/offerings/' + encodeURIComponent(offeringId);
  }
}
