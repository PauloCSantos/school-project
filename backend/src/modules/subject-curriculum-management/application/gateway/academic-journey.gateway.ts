import type {
  AcademicAttemptRecord,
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
  getAttempt(schoolId: string, attemptId: string): AcademicAttemptRecord | undefined;
  listAttempts(schoolId: string): AcademicAttemptRecord[];
  saveAttempt(schoolId: string, attempt: AcademicAttemptRecord): void;
  hasParticipationAdjustment(schoolId: string, attemptId: string): boolean;
  appendParticipationAdjustment(
    schoolId: string,
    adjustment: AcademicParticipationAdjustment
  ): void;
}
