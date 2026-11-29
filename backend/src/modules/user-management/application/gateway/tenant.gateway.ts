import Tenant from '../../domain/entity/tenant.entity';

export default interface TenantGateway {
  onMembershipChange?(
    listener: (organizationId: string, email: string, role?: string) => void
  ): void;
  create(tenant: Tenant): Promise<void>;
  find(id: string): Promise<Tenant | null>;
  findByEmail(email: string): Promise<Tenant[]>;
  update(id: string, tenant: Tenant): Promise<void>;
  delete(tenant: Tenant): Promise<void>;
}
