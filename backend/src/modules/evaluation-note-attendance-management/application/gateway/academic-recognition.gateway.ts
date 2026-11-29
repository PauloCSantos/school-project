import type { AcademicRecognition } from '../../domain/entity/academic-recognition.entity';
import type { PartialEntryScore } from '../../domain/entity/partial-entry-score.entity';

export interface AcademicRecognitionGateway {
  getRecognition(
    schoolId: string,
    recognitionId: string
  ): AcademicRecognition | undefined;
  recognitionForObligation(
    schoolId: string,
    journeyId: string,
    obligationId: string
  ): AcademicRecognition | undefined;
  listRecognitions(schoolId: string, journeyId: string): readonly AcademicRecognition[];
  recognitionHistory(
    schoolId: string,
    recognitionId: string
  ): readonly AcademicRecognition[];
  appendRecognition(schoolId: string, record: AcademicRecognition): void;

  currentEntryScore(schoolId: string, attemptId: string): PartialEntryScore | undefined;
  entryScoreHistory(schoolId: string, attemptId: string): readonly PartialEntryScore[];
  appendEntryScore(schoolId: string, record: PartialEntryScore): void;
}
