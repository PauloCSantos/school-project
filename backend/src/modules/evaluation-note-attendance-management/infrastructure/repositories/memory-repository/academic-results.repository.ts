import type { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type {
  AcademicResultsGateway,
  ResultObligationReference,
} from '../../../application/gateway/academic-results.gateway';

function referenceKey({
  organizationId,
  obligationId,
  studentId,
  evaluationId,
}: Omit<ResultObligationReference, 'gradeId'>): string {
  return JSON.stringify([organizationId, obligationId, studentId, evaluationId]);
}

export class MemoryAcademicResults implements AcademicResultsGateway {
  constructor(private readonly database: MemoryDatabase) {}

  private references(): Map<string, string> {
    return this.database.collection('academic.results.grade-references', () => new Map());
  }

  gradeForObligation(
    scope: Omit<ResultObligationReference, 'gradeId'>
  ): string | undefined {
    return this.references().get(referenceKey(scope));
  }

  saveGradeReference(reference: ResultObligationReference): void {
    this.references().set(referenceKey(reference), reference.gradeId);
  }
}
