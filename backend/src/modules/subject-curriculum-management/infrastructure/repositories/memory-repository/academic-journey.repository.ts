import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type { AcademicJourneyGateway } from '../../../application/gateway/academic-journey.gateway';
import type {
  AcademicAttemptRecord,
  AcademicJourneyAddition,
  AcademicJourneyRecord,
  AcademicParticipationAdjustment,
  AcademicPlacement,
} from '../../../domain/entity/academic-journey.entity';

type SchoolJourneys = {
  journeys: Map<string, AcademicJourneyRecord>;
  placements: Map<string, AcademicPlacement[]>;
  additions: Map<string, AcademicJourneyAddition[]>;
  attempts: Map<string, AcademicAttemptRecord>;
  participationAdjustments: Map<string, AcademicParticipationAdjustment[]>;
};

function append<T>(rows: Map<string, T[]>, id: string, row: T): void {
  const history = rows.get(id) ?? [];
  history.push(structuredClone(row));
  rows.set(id, history);
}

/** Stores tenant data in the candidate snapshot shared with lessons, offerings and receipts. */
export class MemoryAcademicJourneyRepository implements AcademicJourneyGateway {
  constructor(private readonly database: MemoryDatabase) {
    this.schools();
  }

  private schools(): Map<string, SchoolJourneys> {
    return this.database.collection('academicJourneysBySchool', () => new Map());
  }

  private schoolForWrite(schoolId: string): SchoolJourneys {
    const schools = this.schools();
    const existing = schools.get(schoolId);
    if (existing) return existing;
    const state: SchoolJourneys = {
      journeys: new Map(),
      placements: new Map(),
      additions: new Map(),
      attempts: new Map(),
      participationAdjustments: new Map(),
    };
    schools.set(schoolId, state);
    return state;
  }

  getJourney(schoolId: string, journeyId: string): AcademicJourneyRecord | undefined {
    return structuredClone(this.schools().get(schoolId)?.journeys.get(journeyId));
  }

  listJourneys(schoolId: string): AcademicJourneyRecord[] {
    return Array.from(this.schools().get(schoolId)?.journeys.values() ?? [], journey =>
      structuredClone(journey)
    );
  }

  saveJourney(schoolId: string, journey: AcademicJourneyRecord): void {
    this.schoolForWrite(schoolId).journeys.set(journey.id, structuredClone(journey));
  }

  appendJourneyAddition(schoolId: string, addition: AcademicJourneyAddition): void {
    append(this.schoolForWrite(schoolId).additions, addition.curriculumId, addition);
  }

  listPlacements(schoolId: string, journeyId: string): AcademicPlacement[] {
    return structuredClone(this.schools().get(schoolId)?.placements.get(journeyId) ?? []);
  }

  appendPlacement(schoolId: string, placement: AcademicPlacement): void {
    append(this.schoolForWrite(schoolId).placements, placement.journeyId, placement);
  }

  getAttempt(schoolId: string, attemptId: string): AcademicAttemptRecord | undefined {
    return structuredClone(this.schools().get(schoolId)?.attempts.get(attemptId));
  }

  listAttempts(schoolId: string): AcademicAttemptRecord[] {
    return Array.from(this.schools().get(schoolId)?.attempts.values() ?? [], attempt =>
      structuredClone(attempt)
    );
  }

  saveAttempt(schoolId: string, attempt: AcademicAttemptRecord): void {
    this.schoolForWrite(schoolId).attempts.set(attempt.id, structuredClone(attempt));
  }

  hasParticipationAdjustment(schoolId: string, attemptId: string): boolean {
    return this.schools().get(schoolId)?.participationAdjustments.has(attemptId) ?? false;
  }

  appendParticipationAdjustment(
    schoolId: string,
    adjustment: AcademicParticipationAdjustment
  ): void {
    append(
      this.schoolForWrite(schoolId).participationAdjustments,
      adjustment.attemptId,
      adjustment
    );
  }
}
