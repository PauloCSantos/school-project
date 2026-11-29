import type { AcademicRecoveryRecord } from '../../domain/entity/academic-recovery.entity';

export interface AcademicRecoveryGateway {
  list(schoolId: string, attemptId: string): readonly AcademicRecoveryRecord[];
  append(schoolId: string, record: AcademicRecoveryRecord): void;
}
