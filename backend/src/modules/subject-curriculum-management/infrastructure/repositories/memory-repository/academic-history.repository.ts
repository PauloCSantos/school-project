import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type {
  AcademicHistory,
  CurriculumSubjectRemoval,
} from '../../../application/gateway/academic-history.gateway';

export class MemoryAcademicHistory implements AcademicHistory {
  constructor(private readonly database: MemoryDatabase) {}
  recordRemoval(entry: CurriculumSubjectRemoval): void {
    this.database
      .collection<CurriculumSubjectRemoval[]>('academic.curriculum.removals', () => [])
      .push(structuredClone(entry));
  }
}
