type CorrectionValues =
  | { targetKind: 'grade'; before: string; after: string }
  | { targetKind: 'attendance'; before: boolean; after: boolean };

export type ConcludedCorrection = CorrectionValues & {
  id: string;
  version: number;
  offeringId: string;
  targetId: string;
  previousVersion: number;
  newVersion: number;
  reason: string;
  actorId: string;
  recordedAt: string;
  reversesId?: string;
};

export interface ConcludedCorrectionsGateway {
  list(schoolId: string, offeringId: string): readonly ConcludedCorrection[];
  append(schoolId: string, event: ConcludedCorrection): void;
}
