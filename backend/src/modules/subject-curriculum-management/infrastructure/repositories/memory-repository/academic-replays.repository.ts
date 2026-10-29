import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type {
  AcademicReplay,
  AcademicReplays,
} from '../../../application/gateway/academic-store.gateway';

export class MemoryAcademicReplays implements AcademicReplays {
  constructor(private readonly database: MemoryDatabase) {}
  private get records(): Map<string, AcademicReplay> {
    return this.database.collection('academic.retries', () => new Map());
  }
  find(scope: string): AcademicReplay | undefined {
    const replay = this.records.get(scope);
    return replay ? structuredClone(replay) : undefined;
  }
  save(scope: string, replay: AcademicReplay): void {
    this.records.set(scope, structuredClone(replay));
  }
}
