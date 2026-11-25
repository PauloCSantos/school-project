import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type { AcademicPolicyGateway } from '../../../application/gateway/academic-policy.gateway';
import type { AcademicPolicy } from '../../../application/public';

type History = { currentId: string; policies: Map<string, AcademicPolicy> };

export class MemoryAcademicPolicyRepository implements AcademicPolicyGateway {
  constructor(private readonly database: MemoryDatabase) {
    this.schools();
  }

  private schools(): Map<string, History> {
    return this.database.collection('academicPolicies', () => new Map());
  }

  current(schoolId: string): AcademicPolicy | undefined {
    const history = this.schools().get(schoolId);
    const policy = history?.policies.get(history.currentId);
    return policy && { ...policy };
  }

  find(schoolId: string, policyId: string): AcademicPolicy | undefined {
    const policy = this.schools().get(schoolId)?.policies.get(policyId);
    return policy && { ...policy };
  }

  history(schoolId: string): AcademicPolicy[] {
    const history = this.schools().get(schoolId);
    return history
      ? Array.from(history.policies.values(), policy => ({ ...policy }))
      : [];
  }

  append(schoolId: string, policy: AcademicPolicy): void {
    const schools = this.schools();
    const policies = schools.get(schoolId)?.policies ?? new Map<string, AcademicPolicy>();
    if (policies.has(policy.id)) throw new Error('Academic policy already exists');
    policies.set(policy.id, { ...policy });
    schools.set(schoolId, { currentId: policy.id, policies });
  }
}
