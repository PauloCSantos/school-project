import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type {
  RecordAudit,
  RecordReplay,
  RecordsStateGateway,
} from '../../../application/gateway/records-state.gateway';
import type { RecordKind } from '../../../application/services/academic-records.service';
export class MemoryRecordsState implements RecordsStateGateway {
  constructor(private readonly database: MemoryDatabase) {}
  replay(scope: string): RecordReplay | undefined {
    const value = this.database
      .collection<Map<string, RecordReplay>>('records.retries', () => new Map())
      .get(scope);
    return value && structuredClone(value);
  }
  remember(scope: string, replay: RecordReplay): void {
    this.database
      .collection<Map<string, RecordReplay>>('records.retries', () => new Map())
      .set(scope, structuredClone(replay));
  }
  appendAudit(delta: RecordAudit): void {
    this.database
      .collection<RecordAudit[]>('records.audit', () => [])
      .push(structuredClone(delta));
  }
  history(organizationId: string, kind: RecordKind, id: string): RecordAudit[] {
    return structuredClone(
      this.database
        .collection<RecordAudit[]>('records.audit', () => [])
        .filter(
          delta =>
            delta.actor.masterId === organizationId &&
            delta.kind === kind &&
            delta.id === id
        )
    );
  }
}
