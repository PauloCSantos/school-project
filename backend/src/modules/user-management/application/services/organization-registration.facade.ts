import type { OrganizationMembershipFacade, PreparedMembership } from '../public';
import TenantGateway from '../gateway/tenant.gateway';
import Tenant from '../../domain/entity/tenant.entity';
import { TenantServiceInterface } from './tenant.service';
import { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import { ConflictError } from '@/modules/@shared/application/errors/conflict.error';
import { InternalError } from '@/modules/@shared/application/errors/internal.error';

/** The onboarding producer requires canonical CNPJ lookup; unrelated legacy gateways need not. */
export interface RegistrationOrganizationsGateway extends TenantGateway {
  findByCnpj(cnpj: string): Promise<Tenant | null>;
}
export class OrganizationMemberships implements OrganizationMembershipFacade {
  private readonly candidates = new WeakMap<
    PreparedMembership,
    { tenant: Tenant; isNew: boolean }
  >();
  constructor(
    private readonly organizations: RegistrationOrganizationsGateway,
    private readonly assignments: TenantServiceInterface
  ) {}
  async prepare(input: {
    email: string;
    role: RoleUsers;
    organizationId?: string;
    cnpj?: string;
  }): Promise<PreparedMembership> {
    const candidate = await this.assignments.manageUserRoleAssignmentInTenant({
      email: input.email,
      role: input.role,
      masterId: input.organizationId,
      cnpj: input.cnpj,
    });
    const duplicate = await this.organizations.findByCnpj(candidate.tenant.cnpj);
    if (duplicate && duplicate.id !== candidate.tenant.id)
      throw new ConflictError('CNPJ already in use');
    const capability = Object.freeze({}) as PreparedMembership;
    this.candidates.set(capability, candidate);
    return capability;
  }
  async publish(prepared: PreparedMembership): Promise<{ organizationId: string }> {
    const candidate = this.candidates.get(prepared);
    if (!candidate) throw new InternalError('Invalid prepared membership');
    this.candidates.delete(prepared);
    if (candidate.isNew) await this.organizations.create(candidate.tenant);
    else await this.organizations.update(candidate.tenant.id, candidate.tenant);
    return { organizationId: candidate.tenant.id };
  }
}
