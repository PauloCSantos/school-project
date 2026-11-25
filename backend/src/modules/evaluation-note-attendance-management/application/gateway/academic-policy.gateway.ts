import type { AcademicPolicy } from '../public';

export interface AcademicPolicyGateway {
  current(schoolId: string): AcademicPolicy | undefined;
  find(schoolId: string, policyId: string): AcademicPolicy | undefined;
  history(schoolId: string): AcademicPolicy[];
  append(schoolId: string, policy: AcademicPolicy): void;
}
