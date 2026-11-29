import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { RecordKind } from '../services/academic-records.service';
export type RecordReplay = { fingerprint: string; id: string; expires: number };
export type RecordAuditKind = RecordKind | 'academic-occurrence';
export type RecordAudit = {
  kind: RecordAuditKind;
  id: string;
  actor: Pick<TokenData, 'masterId' | 'email' | 'role'>;
  previousVersion: number;
  version: number;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  reason?: string;
};
export interface RecordsStateGateway {
  replay(scope: string): RecordReplay | undefined;
  remember(scope: string, replay: RecordReplay): void;
  appendAudit(delta: RecordAudit): void;
  history(organizationId: string, kind: RecordAuditKind, id: string): RecordAudit[];
}
export interface VersionedRecords {
  version(organizationId: string, id: string): number;
}
