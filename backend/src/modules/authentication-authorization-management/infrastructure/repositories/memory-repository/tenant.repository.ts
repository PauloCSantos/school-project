import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import Tenant from '@/modules/authentication-authorization-management/domain/entity/tenant.entity';
import TenantGateway from '../../../application/gateway/tenant.gateway';
import { TenantMapper, TenantMapperProps } from '../../mapper/tenant.mapper';
import { ConflictError } from '@/modules/@shared/application/errors/conflict.error';
import { TenantNotFoundError } from '@/modules/authentication-authorization-management/application/errors/tenant-not-found.error';

/**
 * In-memory implementation of TenantGateway.
 * Stores and manipulates tenant entities in memory.
 * Useful for testing and development purposes.
 */
export default class MemoryTenantRepository implements TenantGateway {
  private get _tenants() {
    return this.database.collection(
      'tenants',
      () => new Map<string, Omit<TenantMapperProps, 'tenantUsers'>>()
    );
  }
  private readonly membershipListeners: Array<
    (organizationId: string, email: string, role?: string) => void
  > = [];
  onMembershipChange(
    listener: (organizationId: string, email: string, role?: string) => void
  ): void {
    this.membershipListeners.push(listener);
  }
  private get _cnpj() {
    return this.database.collection('cnpj', () => new Set<string>());
  }
  private get _tenantsUsers() {
    return this.database.collection(
      'tenantMemberships',
      () => new Map<string, Map<number, TenantMapperProps['tenantUsers'][number]>>()
    );
  }

  /**
   * @param initialTenants lista opcional de Tenants para “seedar” o repositório
   */
  constructor(
    initialTenants: Tenant[] = [],
    private readonly database = new MemoryDatabase()
  ) {
    initialTenants.forEach(tenant => {
      if (this._tenants.has(tenant.id)) {
        throw new ConflictError('Tenant already exists');
      }
      this.persist(tenant.id, tenant);
    });
  }

  /**
   * Saves a tenant in memory.
   * @param tenant - The tenant entity to save
   */
  async create(tenant: Tenant): Promise<void> {
    if (this._tenants.has(tenant.id)) {
      throw new ConflictError('Tenant already exists');
    }
    this.persist(tenant.id, tenant);
  }

  /**
   * Finds a tenant by its ID.
   * @param id - The ID of the tenant to find
   * @returns Promise resolving to the found Tenant or null if not found
   */
  async find(id: string): Promise<Tenant | null> {
    const tenant = this._tenants.get(id);
    if (!tenant) return null;

    const usersTenantsMap = this._tenantsUsers.get(id);
    const tenantUsers = usersTenantsMap ? Array.from(usersTenantsMap.values()) : [];
    const props: TenantMapperProps = { ...tenant, tenantUsers };

    return TenantMapper.toInstance(props);
  }

  /**
   * Finds tenants by its Email.
   * @param email - The email of the tenants to find
   * @returns Promise resolving to the array of found Tenants
   */
  async findByCnpj(cnpj: string): Promise<Tenant | null> {
    const canonical = cnpj.replace(/\D/g, '');
    const row = [...this._tenants.values()].find(
      tenant => tenant.cnpj.replace(/\D/g, '') === canonical
    );
    return row ? this.find(row.id) : null;
  }

  async findByEmail(email: string): Promise<Tenant[]> {
    const tenantIds: string[] = [];
    for (const [tenantId, usersMap] of this._tenantsUsers.entries()) {
      if (!usersMap) continue;

      for (const u of usersMap.values()) {
        if (u.email.trim().toLowerCase() === email.trim().toLowerCase()) {
          tenantIds.push(tenantId);
          break;
        }
      }
    }

    if (tenantIds.length === 0) return [];

    const tenants = await Promise.all(tenantIds.map(id => this.find(id)));
    return tenants.filter((t): t is Tenant => t !== null);
  }

  /**
   * Updates a tenant.
   * @param id - The ID of the tenant to update
   * @param tenant - The updated tenant entity
   * @throws Error if the tenant is not found
   */
  async update(id: string, tenant: Tenant): Promise<void> {
    if (!this._tenants.has(id)) {
      throw new TenantNotFoundError();
    }
    this.persist(id, tenant);
  }

  /**
   * Deletes a tenant by its ID.
   * @param tenant - tenant - The updated tenant entity
   * @throws Error if the tenant is not found
   */
  async delete(tenant: Tenant): Promise<void> {
    if (!this._tenants.has(tenant.id)) {
      throw new TenantNotFoundError();
    }

    this.persist(tenant.id, tenant);
  }

  /** Check the canonical identity before changing any stored tenant or membership. */
  private persist(id: string, tenant: Tenant): void {
    const cnpjKey = tenant.cnpj.replace(/\D/g, '');
    const previous = this._tenants.get(id);
    const previousKey = previous?.cnpj.replace(/\D/g, '');
    if (cnpjKey !== previousKey && this._cnpj.has(cnpjKey)) {
      throw new ConflictError('CNPJ already in use');
    }

    const obj = TenantMapper.toObj(tenant);
    const usersTenantsMap = new Map<number, TenantMapperProps['tenantUsers'][number]>();
    obj.tenantUsers.forEach((element, idx) => usersTenantsMap.set(idx, element));

    if (previousKey !== undefined) this._cnpj.delete(previousKey);
    this._cnpj.add(cnpjKey);
    this._tenants.set(id, { id: obj.id, cnpj: obj.cnpj });
    const oldMemberships = Array.from(this._tenantsUsers.get(id)?.values() ?? []);
    this._tenantsUsers.set(id, usersTenantsMap);
    const emails = new Set(
      [...oldMemberships, ...obj.tenantUsers].map(member => member.email)
    );
    for (const email of emails) {
      const roles = new Set(
        [...oldMemberships, ...obj.tenantUsers]
          .filter(m => m.email === email)
          .map(m => m.role)
      );
      for (const role of roles) {
        const before = JSON.stringify(
          oldMemberships.filter(m => m.email === email && m.role === role)
        );
        const after = JSON.stringify(
          obj.tenantUsers.filter(m => m.email === email && m.role === role)
        );
        if (before !== after)
          this.database.afterCommit(id + ':' + email + ':' + role, () => {
            for (const listener of this.membershipListeners) listener(id, email, role);
          });
      }
    }
  }
}
