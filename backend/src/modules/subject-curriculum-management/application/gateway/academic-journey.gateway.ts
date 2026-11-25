import type {
  AcademicAttempt,
  AcademicJourneyAddition,
  AcademicJourneyRecord,
  AcademicParticipationAdjustment,
  AcademicPlacement,
} from '../../domain/entity/academic-journey.entity';

export interface AcademicJourneyGateway {
  getJourney(schoolId: string, journeyId: string): AcademicJourneyRecord | undefined;
  listJourneys(schoolId: string): AcademicJourneyRecord[];
  saveJourney(schoolId: string, journey: AcademicJourneyRecord): void;
  appendJourneyAddition(schoolId: string, addition: AcademicJourneyAddition): void;
  listPlacements(schoolId: string, journeyId: string): AcademicPlacement[];
  appendPlacement(schoolId: string, placement: AcademicPlacement): void;
  getAttempt(schoolId: string, attemptId: string): AcademicAttempt | undefined;
  listAttempts(schoolId: string): AcademicAttempt[];
  saveAttempt(schoolId: string, attempt: AcademicAttempt): void;
  appendParticipationAdjustment(
    schoolId: string,
    adjustment: AcademicParticipationAdjustment
  ): void;
}
