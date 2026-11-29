import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type { AcademicRecognitionGateway } from '../../../application/gateway/academic-recognition.gateway';
import type { AcademicRecognition } from '../../../domain/entity/academic-recognition.entity';
import type { PartialEntryScore } from '../../../domain/entity/partial-entry-score.entity';

type RecognitionHistories = Map<string, AcademicRecognition[]>;

export class MemoryAcademicRecognitionRepository implements AcademicRecognitionGateway {
  constructor(private readonly database: MemoryDatabase) {}

  private recognitions(): Map<string, RecognitionHistories> {
    return this.database.collection('academic.results.recognitions', () => new Map());
  }

  private entryScores(): Map<string, PartialEntryScore[]> {
    return this.database.collection('academic.results.entry-scores', () => new Map());
  }

  getRecognition(
    schoolId: string,
    recognitionId: string
  ): AcademicRecognition | undefined {
    const history = this.recognitions().get(schoolId)?.get(recognitionId);
    return structuredClone(history?.[history.length - 1]);
  }

  recognitionForObligation(
    schoolId: string,
    journeyId: string,
    obligationId: string
  ): AcademicRecognition | undefined {
    return this.listRecognitions(schoolId, journeyId).find(
      recognition => recognition.obligationId === obligationId
    );
  }

  listRecognitions(schoolId: string, journeyId: string): readonly AcademicRecognition[] {
    const current: AcademicRecognition[] = [];
    const histories = this.recognitions().get(schoolId);
    for (const history of histories?.values() ?? []) {
      const latest = history[history.length - 1];
      if (latest.journeyId === journeyId) current.push(latest);
    }
    return structuredClone(current);
  }

  recognitionHistory(
    schoolId: string,
    recognitionId: string
  ): readonly AcademicRecognition[] {
    return structuredClone(this.recognitions().get(schoolId)?.get(recognitionId) ?? []);
  }

  appendRecognition(schoolId: string, record: AcademicRecognition): void {
    const schools = this.recognitions();
    const school = schools.get(schoolId) ?? new Map<string, AcademicRecognition[]>();
    const history = school.get(record.id) ?? [];
    history.push(structuredClone(record));
    school.set(record.id, history);
    schools.set(schoolId, school);
  }

  currentEntryScore(schoolId: string, attemptId: string): PartialEntryScore | undefined {
    const history = this.entryScores().get(JSON.stringify([schoolId, attemptId]));
    return structuredClone(history?.[history.length - 1]);
  }

  entryScoreHistory(schoolId: string, attemptId: string): readonly PartialEntryScore[] {
    return structuredClone(
      this.entryScores().get(JSON.stringify([schoolId, attemptId])) ?? []
    );
  }

  appendEntryScore(schoolId: string, record: PartialEntryScore): void {
    const histories = this.entryScores();
    const key = JSON.stringify([schoolId, record.attemptId]);
    const history = histories.get(key) ?? [];
    history.push(structuredClone(record));
    histories.set(key, history);
  }
}
