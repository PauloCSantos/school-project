import type { AcademicOfferingsService } from '../services/academic-offerings.service';
import type { AcademicStructure } from '../../domain/entity/academic-structure.entity';
import type { AcademicOfferingSubject } from '../../domain/entity/academic-offering.entity';
import type { AcademicObligation } from "../../domain/entity/academic-journey.entity";
export type { default as SubjectFacade } from '../facade/interface/subject.interface';
export type { default as CurriculumFacade } from '../facade/interface/curriculum.interface';

import type { TokenData } from '@/modules/@shared/type/sharedTypes';

export type AcademicKind = 'subjects' | 'curricula';
export type AcademicData = {
  id: string;
  name: string;
  state: string;
  version: number;
  description?: string;
  gradeCeiling?: string;
  academicStructureId?: string;
  yearsToComplete?: number;
  subjectIds?: string[];
};
export type AcademicEnvelope = { data: AcademicData; meta: { version: number } };
type AcademicOperationResult = { receiptId?: string };
/** Complete authorized DTO surface. No repository or entity crosses the boundary. */
export interface AcademicStructureFacade {
  get(context: TokenData, kind: AcademicKind, id: string): Promise<AcademicEnvelope>;
  list(
    context: TokenData,
    kind: AcademicKind,
    query: Record<string, unknown>
  ): Promise<{
    data: AcademicData[];
    page: { next: string | null };
  }>;
  create(
    context: TokenData,
    kind: AcademicKind,
    input: unknown,
    key: unknown
  ): Promise<AcademicEnvelope>;
  patch(
    context: TokenData,
    kind: AcademicKind,
    id: string,
    input: unknown,
    version: unknown,
    key?: unknown
  ): Promise<AcademicEnvelope & AcademicOperationResult>;
  deactivate(
    context: TokenData,
    kind: AcademicKind,
    id: string,
    version: unknown,
    key?: unknown
  ): Promise<AcademicOperationResult | void>;
  associate(
    context: TokenData,
    curriculumId: string,
    subjectId: string,
    version: unknown,
    remove?: boolean,
    key?: unknown
  ): Promise<AcademicOperationResult | void>;
}
/** Session authority is supplied by the composition, without an Identity infrastructure import. */
export interface AcademicSessions {
  validateToken(token: string): Promise<TokenData | null>;
}

export type {
  AcademicCalendar,
  AcademicOffering,
  AcademicOfferingInput,
  AcademicOfferingSubject,
} from '../../domain/entity/academic-offering.entity';
export type {
  AcademicCurriculumSubject,
  AcademicShift,
  AcademicStructure,
} from '../../domain/entity/academic-structure.entity';

export interface AcademicCurriculumActivationFacade {
  configure(
    context: TokenData,
    curriculumId: string,
    input: unknown,
    match: unknown,
    key: unknown,
    policyForFirstActivation: (context: TokenData) => Promise<string>
  ): Promise<{ data: AcademicStructure; receiptId: string }>;
  bindForOffering(
    context: TokenData,
    curriculumId: string,
    ordinal: number,
    policyForFirstUse: (context: TokenData) => Promise<string>
  ): Promise<{ policyId: string; shiftId: string; subjects: AcademicOfferingSubject[] }>;
}

export type {
  AcademicAttempt,
  AcademicJourney,
  AcademicObligation,
  AcademicParticipation,
  AcademicPlacement,
} from '../../domain/entity/academic-journey.entity';

export {
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  academicNotFound,
  checkVersion,
  integerInRange,
  recordWithFields,
  type AcademicStructureOperations,
} from '../services/academic-structure-operations';

export { AcademicOfferingScheduleFacade } from '../services/academic-offering-schedule.facade';

export type AcademicOfferingClosureFacade = Pick<
  AcademicOfferingsService,
  'get' | 'closureScope' | 'conclude'
>;

export type AcademicGradingAttempt = Readonly<{
  id: string;
  obligationId: string;
  studentId: string;
  lessonId: string;
  offeringId: string;
  localEvaluationIds: readonly string[];
  explicitEvaluationSelection?: boolean;
  hasEntryCoverage: boolean;
  coveredEvaluationIds: readonly string[];
  participationFrom: string;
  participationTo?: string;
}> &
  (
    | Readonly<{ state: 'active' }>
    | Readonly<{
        state: 'ended';
        closure: Readonly<{ recordedAt: string; effectiveThrough: string }>;
      }>
  );

export interface AcademicGradingStructureFacade {
  getGradingAttempt(context: TokenData, id: string): Promise<AcademicGradingAttempt>;
  listGradingAttempts(
    context: TokenData,
    journeyId: string
  ): Promise<readonly (AcademicGradingAttempt & Readonly<{ subjectId: string }>)[]>;
}

export type AcademicRecoveryAttempt = AcademicGradingAttempt & Readonly<{
  subjectId: string;
  version: number;
}>;

export interface AcademicRecoveryStructureFacade {
  getRecoveryAttempt(context: TokenData, id: string): Promise<AcademicRecoveryAttempt>;
  advanceAcademicAttemptVersion(context: TokenData, id: string, expected: number): Promise<number>;
}

export interface AcademicRecognitionStructureFacade {
  getRecognitionJourney(
    context: TokenData,
    journeyId: string
  ): Promise<
    Readonly<{
      id: string;
      version: number;
      status: 'ongoing' | 'completed';
      policyId: string;
      obligations: readonly Readonly<{ id: string; gradeCeiling: string }>[];
    }>
  >;
  advanceRecognitionJourneyVersion(
    context: TokenData,
    journeyId: string,
    expected: number
  ): Promise<void>;
}

export type AcademicFulfillmentAttempt = AcademicGradingAttempt & Readonly<{ subjectId: string }>;

export interface AcademicFulfillmentStructureFacade {
  fulfillmentJourney(context: TokenData, journeyId: string): Promise<Readonly<{
    id: string;
    obligations: readonly AcademicObligation[];
    attempts: readonly AcademicFulfillmentAttempt[];
  }>>;
}

export type AcademicConclusion = Readonly<{
  id: string;
  version: number;
  journeyId: string;
  state: 'valid' | 'invalid' | 'pending_verification';
  reason: string;
  actorId: string;
  recordedAt: string;
  previousConclusionId?: string;
}>;

export type { AcademicConclusionsGateway } from '../gateway/academic-conclusions.gateway';

export type AcademicFulfillmentTarget =
  | { journeyId: string }
  | { attemptId: string }
  | { offeringId: string }
  | { lessonId: string; studentId?: string };

export type AdvanceAcademicFulfillment = (
  schoolId: string,
  ...targets: AcademicFulfillmentTarget[]
) => void;
