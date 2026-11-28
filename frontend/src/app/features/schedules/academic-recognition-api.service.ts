import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  AcademicCommand,
  AcademicOperationReceipts,
} from '../../core/services/academic-operation-receipts.service';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import type { Envelope, Page } from './schedules-api.service';

export type RecognitionSource = {
  institution: string;
  reference: string;
  evidence?: string;
};

export type ExternalAssessment = {
  label: string;
  score: string;
  maximum?: string;
};

export type RecognitionWrite = {
  journeyId: string;
  journeyVersion: number;
  obligationId: string;
  source: RecognitionSource;
  assessments?: ExternalAssessment[];
  originResult?: string;
  manualFinal: string;
  destinationCeiling: string;
  finalAttendancePercent?: string;
  reason: string;
};

export type FullRecognition = Omit<RecognitionWrite, 'journeyVersion'> & {
  id: string;
  version: number;
  policyId: string;
  actorId: string;
  recordedAt: string;
};

export type RecognitionRevisionWrite = {
  manualFinal?: string;
  finalAttendancePercent?: string | null;
  reason: string;
};

export type CoveredEvaluationVersion = { resourceId: string; version: number };

export type EntryScoreWrite = {
  source: RecognitionSource;
  score: string;
  maximum: string;
  coveredEvaluationIds: string[];
  evaluationVersions: CoveredEvaluationVersion[];
  reason: string;
};

export type EntryScore = Omit<EntryScoreWrite, 'evaluationVersions'> & {
  id: string;
  version: number;
  attemptId: string;
  recognizedPoints: string;
  actorId: string;
  recordedAt: string;
};

const recognitionPath = 'academic/recognitions';
const recognitionResource = (id: string) => recognitionPath + '/' + encodeURIComponent(id);
const attemptResource = (id: string) => 'academic/attempts/' + encodeURIComponent(id);

@Injectable({ providedIn: 'root' })
export class AcademicRecognitionApi {
  private readonly http = inject(HttpClient);
  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly api = inject(API_BASE_URL) + '/api/v1/';

  list(journeyId: string, cursor?: string) {
    return this.page<FullRecognition>(recognitionPath, cursor, { journeyId });
  }

  get(recognitionId: string) {
    return this.http.get<Envelope<FullRecognition>>(this.api + recognitionResource(recognitionId));
  }

  history(recognitionId: string, cursor?: string) {
    return this.page<FullRecognition>(recognitionResource(recognitionId) + '/revisions', cursor);
  }

  entryHistory(attemptId: string, cursor?: string) {
    return this.page<EntryScore>(attemptResource(attemptId) + '/entry-score-history', cursor);
  }

  create(body: RecognitionWrite) {
    return this.prepare<FullRecognition>(
      'recognizeFullAcademicStudy',
      'POST',
      recognitionPath,
      body,
    );
  }

  revise(recognitionId: string, version: number, body: RecognitionRevisionWrite) {
    return this.prepare<FullRecognition>(
      'reviseAcademicRecognition',
      'POST',
      recognitionResource(recognitionId) + '/revisions',
      body,
      version,
    );
  }

  confirmEntry(attemptId: string, version: number, body: EntryScoreWrite) {
    return this.prepare<EntryScore>(
      'confirmPartialEntryScore',
      'PUT',
      attemptResource(attemptId) + '/entry-score',
      body,
      version,
    );
  }

  private page<T>(path: string, cursor?: string, filters: Record<string, string> = {}) {
    return this.http.get<Page<T>>(this.api + path, {
      params: { ...filters, 'page[size]': 25, ...(cursor ? { 'page[after]': cursor } : {}) },
    });
  }

  private prepare<T>(
    operationId: string,
    method: AcademicCommand['method'],
    path: string,
    body: RecognitionWrite | RecognitionRevisionWrite | EntryScoreWrite,
    version?: number,
  ) {
    const command = this.receipts.command(method, path);
    return {
      command,
      operationId,
      response: this.receipts.send<Envelope<T>>(command, body, version),
    };
  }
}
