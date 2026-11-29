import SubjectGateway from './subject.gateway';
import CurriculumGateway from './curriculum.gateway';
import type { AcademicEnvelope } from '../public';

export interface AcademicSubjects extends SubjectGateway {
  version(organization: string, id: string): number;
}
export interface AcademicCurricula extends CurriculumGateway {
  version(organization: string, id: string): number;
}
export type AcademicReplay = {
  fingerprint: string;
  result: AcademicEnvelope;
  expires: number;
};
/** Replay publication participates in the same unit of work as entity/version changes. */
export interface AcademicReplays {
  find(scope: string): AcademicReplay | undefined;
  save(scope: string, replay: AcademicReplay): void;
}
