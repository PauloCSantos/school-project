import {
  DisplayReference,
  DisplayReferenceService,
} from '@/modules/@shared/application/services/display-reference.service';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import Name from '../../domain/@shared/value-object/name.value-object';
import Address from '../../domain/@shared/value-object/address.value-object';
import { UserBase } from '../../domain/entity/user.entity';
import { UserMapper } from '../../infrastructure/mapper/user.mapper';
import { TeacherMapper } from '../../infrastructure/mapper/teacher.mapper';
import { StudentMapper } from '../../infrastructure/mapper/student.mapper';
import { AdministratorMapper } from '../../infrastructure/mapper/administrator.mapper';
import { WorkerMapper } from '../../infrastructure/mapper/worker.mapper';
import { MasterMapper } from '../../infrastructure/mapper/master.mapper';
import Tenant from '@/modules/authentication-authorization-management/domain/entity/tenant.entity';
import { createHmac, randomBytes, randomUUID } from 'crypto';
import { SnapshotGateway } from '@/modules/@shared/application/gateway/snapshot.gateway';
import AuthUserGateway from '@/modules/authentication-authorization-management/application/gateway/user.gateway';
import TenantGateway from '@/modules/authentication-authorization-management/application/gateway/tenant.gateway';
import { AuthUserServiceInterface } from '@/modules/authentication-authorization-management/domain/service/interface/user-entity-service.interface';
import AuthUser from '@/modules/authentication-authorization-management/domain/entity/user.entity';
import { TenantUserRole } from '@/modules/authentication-authorization-management/domain/entity/tenant-user.entity';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import { RoleUsersEnum, StatesEnum } from '@/modules/@shared/enums/enums';
import { RoleUsers, TokenData, States } from '@/modules/@shared/type/sharedTypes';
import { UserMapperProps } from '../../infrastructure/mapper/user.mapper';

export class PeopleError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}
export type NameInput = { firstName: string; middleName?: string; lastName: string };
export type AddressInput = UserMapperProps['address'];
export type PersonInput = { name: NameInput; address: AddressInput; birthday: string };
export type SalaryInput = { amount: number; currency?: 'BRL' | 'EUR' | 'USD' };
export type ProfileInput = {
  graduation?: string;
  academicTitle?: string;
  salary?: SalaryInput;
  paymentYear?: number;
  cnpj?: string;
};
export type RegistrationInput = {
  mode: 'partial' | 'complete';
  role: Exclude<RoleUsers, 'master'>;
  credential: { email: string; initialPassword?: string };
  person?: PersonInput;
  profile?: ProfileInput;
};
type NativeProfile = {
  id: string;
  userId: string;
  state: string;
  salary?: { salary: number; currency: 'R$' | '€' | '$' };
  graduation?: string;
  academicDegrees?: string;
  paymentYear?: number;
  cnpj?: string;
};
export type PersonView = Omit<UserMapperProps, 'birthday'> & {
  birthday: string;
  state: string;
  version: number;
};
export type ProfileView = ProfileInput & {
  person: DisplayReference;
  id: string;
  personId: string;
  role: RoleUsers;
  state: string;
  version: number;
};
export type MembershipView = {
  person: DisplayReference;
  email: string;
  id: string;
  personId: string;
  role: RoleUsers;
  state: string;
  effectiveAt: string;
  endedAt: string | null;
  version: number;
};
type MembershipRecord = Omit<MembershipView, 'person'> & {
  organizationId: string;
  email: string;
  reason?: string;
};
export type RegistrationView = {
  personId: string;
  membershipId: string;
  profileId: string | null;
  role: Exclude<RoleUsers, 'master'>;
  state: string;
};
export type Envelope<T> = { data: T; meta: { version: number } };
type Replay = { digest: string; result: Envelope<RegistrationView>; expiresAt: number };
const roles = Object.values(RoleUsersEnum);
const normalize = (value: string) => value.trim().toLowerCase();
const canonical = (value: unknown): string => {
  if (Object.prototype.toString.call(value) === '[object Date]')
    return JSON.stringify((value as Date).toISOString());
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
};
const fail = (status: number, code: string, message: string): never => {
  throw new PeopleError(status, code, message);
};
const object = (
  value: unknown,
  allowed: string[],
  required: string[] = []
): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return fail(400, 'BAD_REQUEST', 'Objeto inválido.');
  const data = value as Record<string, unknown>;
  if (
    Object.keys(data).some(k => !allowed.includes(k)) ||
    required.some(k => data[k] === undefined)
  )
    return fail(400, 'BAD_REQUEST', 'Campos ausentes ou não permitidos.');
  return data;
};
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;
const emailValid = (value: unknown): value is string =>
  text(value, 254) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
export function validatePerson(value: unknown, patch = false): void {
  const data = object(
    value,
    patch ? ['name', 'address', 'birthday', 'email'] : ['name', 'address', 'birthday'],
    patch ? [] : ['name', 'address', 'birthday']
  );
  if (patch && !Object.keys(data).length)
    fail(400, 'BAD_REQUEST', 'Nenhuma alteração enviada.');
  if (data.name !== undefined) {
    const n = object(
      data.name,
      ['firstName', 'middleName', 'lastName'],
      ['firstName', 'lastName']
    );
    if (Object.values(n).some(v => !text(v, 100)))
      fail(400, 'BAD_REQUEST', 'Nome inválido.');
  }
  if (data.address !== undefined) {
    const a = object(
      data.address,
      ['street', 'city', 'zip', 'number', 'avenue', 'state'],
      ['street', 'city', 'zip', 'number', 'avenue', 'state']
    );
    if (
      !text(a.street, 160) ||
      !text(a.avenue, 160) ||
      !text(a.city, 120) ||
      typeof a.zip !== 'string' ||
      !/^\d{8}$/.test(a.zip) ||
      typeof a.state !== 'string' ||
      !/^[A-Z]{2}$/.test(a.state) ||
      typeof a.number !== 'number' ||
      !Number.isInteger(a.number) ||
      a.number < 0
    )
      fail(400, 'BAD_REQUEST', 'Endereço inválido.');
  }
  if (
    data.birthday !== undefined &&
    (typeof data.birthday !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(data.birthday) ||
      !Number.isFinite(Date.parse(data.birthday)) ||
      new Date(data.birthday).toISOString().slice(0, 10) !== data.birthday)
  )
    fail(400, 'BAD_REQUEST', 'Data civil inválida.');
  if (data.email !== undefined && !emailValid(data.email))
    fail(400, 'BAD_REQUEST', 'E-mail inválido.');
}
export function validateProfile(value: unknown, role: RoleUsers, patch = false): void {
  const fields = {
    master: ['cnpj'],
    administrator: ['graduation', 'salary'],
    teacher: ['graduation', 'academicTitle', 'salary'],
    student: ['paymentYear'],
    worker: ['salary'],
  }[role];
  if (!Array.isArray(fields)) fail(400, 'BAD_REQUEST', 'Papel inválido.');
  const p = object(value, fields, patch ? [] : fields);
  if (!Object.keys(p).length) fail(400, 'BAD_REQUEST', 'Nenhuma alteração enviada.');
  if (
    (p.graduation !== undefined && !text(p.graduation, 200)) ||
    (p.academicTitle !== undefined && !text(p.academicTitle, 500)) ||
    (p.paymentYear !== undefined && !positive(p.paymentYear)) ||
    (p.cnpj !== undefined && (typeof p.cnpj !== 'string' || !/^\d{14}$/.test(p.cnpj)))
  )
    fail(400, 'BAD_REQUEST', 'Dados específicos inválidos.');
  if (p.salary !== undefined) {
    const s = object(p.salary, ['amount', 'currency'], ['amount']);
    if (
      !positive(s.amount) ||
      (s.currency !== undefined && !['BRL', 'EUR', 'USD'].includes(String(s.currency)))
    )
      fail(400, 'BAD_REQUEST', 'Salário inválido.');
  }
}
export function validateRegistration(value: unknown): asserts value is RegistrationInput {
  const p = object(
    value,
    ['mode', 'role', 'credential', 'person', 'profile'],
    ['mode', 'role', 'credential']
  );
  if (
    !['partial', 'complete'].includes(String(p.mode)) ||
    !roles.filter(r => r !== 'master').includes(p.role as RoleUsers)
  )
    fail(400, 'BAD_REQUEST', 'Modo ou papel inválido.');
  const c = object(p.credential, ['email', 'initialPassword'], ['email']);
  if (
    !emailValid(c.email) ||
    (c.initialPassword !== undefined &&
      (typeof c.initialPassword !== 'string' ||
        c.initialPassword.length < 8 ||
        c.initialPassword.length > 128))
  )
    fail(400, 'BAD_REQUEST', 'Credencial inválida.');
  if (p.mode === 'partial') {
    if (p.person !== undefined || p.profile !== undefined)
      fail(400, 'BAD_REQUEST', 'Cadastro parcial aceita somente credencial e papel.');
  } else {
    validatePerson(p.person);
    validateProfile(p.profile, p.role as RoleUsers);
  }
}

/** Application boundary for the canonical people/profile/membership contracts. */
export class PeopleService {
  private readonly replaySecret = randomBytes(32);
  constructor(
    public readonly database: SnapshotGateway,
    private readonly credentials: AuthUserGateway,
    private readonly tenants: TenantGateway,
    private readonly passwords: AuthUserServiceInterface,
    private readonly tokens: TokenService,
    private readonly display = new DisplayReferenceService(database)
  ) {}
  private people() {
    return this.database.collection('people', () => new Map<string, UserMapperProps>());
  }
  private profiles(role: RoleUsers, tenant: string): Map<string, NativeProfile> {
    const all = this.database.collection(
      role + 'Profiles',
      () => new Map<string, Map<string, NativeProfile>>()
    );
    if (!all.has(tenant)) all.set(tenant, new Map());
    return all.get(tenant)!;
  }
  private identities() {
    return this.database.collection('personIdentities', () => new Map<string, string>());
  }
  private membershipRecords() {
    return this.database.collection(
      'membershipRecords',
      () => new Map<string, MembershipRecord>()
    );
  }
  private replays() {
    return this.database.collection(
      'registrationReplays',
      () => new Map<string, Replay>()
    );
  }
  private version(key: string, value: unknown): number {
    const versions = this.database.collection(
      'resourceVersions',
      () => new Map<string, { digest: string; version: number }>()
    );
    const digest = canonical(value);
    const current = versions.get(key);
    if (!current || current.digest !== digest)
      versions.set(key, { digest, version: (current?.version ?? 0) + 1 });
    return versions.get(key)!.version;
  }
  private identity(email: string): string {
    const key = normalize(email);
    const person = [...this.people().values()].find(p => normalize(p.email) === key);
    if (person) {
      this.identities().set(key, person.id);
      return person.id;
    }
    if (!this.identities().has(key)) this.identities().set(key, randomUUID());
    return this.identities().get(key)!;
  }
  async authenticate(raw: string): Promise<TokenData> {
    const token = await this.tokens.validateToken(raw);
    if (!token) return fail(401, 'UNAUTHORIZED', 'Sessão inválida. Entre novamente.');
    const tenant = await this.tenants.find(token.masterId);
    if (
      !(tenant?.tenantUserRolesMap.get(token.email) ?? []).some(
        m => m.role === token.role && m.isActive && !m.isPending
      )
    )
      return fail(401, 'UNAUTHORIZED', 'Vínculo indisponível.');
    return token;
  }
  /** Stable identity from the same registry as memberships, including initial master. */
  async resolveAuthenticatedPerson(raw: string) {
    const token = await this.authenticate(raw);
    return { token, personId: this.identity(token.email) };
  }
  private manager(token: TokenData) {
    if (!['master', 'administrator'].includes(token.role))
      fail(403, 'FORBIDDEN', 'Ação reservada à gestão.');
  }
  private async members(token: TokenData): Promise<MembershipRecord[]> {
    const tenant = await this.tenants.find(token.masterId);
    if (!tenant) return fail(404, 'NOT_FOUND', 'Recurso não encontrado.');
    const records: MembershipRecord[] = [];
    for (const [email, members] of tenant.tenantUserRolesMap)
      for (const member of members) {
        const personId = this.identity(email);
        const key = token.masterId + ':' + personId + ':' + member.role;
        let record = this.membershipRecords().get(key);
        if (!record) {
          record = {
            id: randomUUID(),
            organizationId: token.masterId,
            personId,
            email,
            role: member.role,
            state: member.state,
            effectiveAt: new Date().toISOString(),
            endedAt: null,
            version: 1,
          };
          this.membershipRecords().set(key, record);
        }
        if (record.state !== member.state) {
          record.state = member.state;
          record.version++;
          record.endedAt = member.state === 'inactive' ? new Date().toISOString() : null;
        }
        record.email = email;
        records.push(record);
      }
    return records;
  }
  private visible(member: MembershipRecord, token: TokenData): boolean {
    if (token.role === 'master') return true;
    if (token.role === 'administrator') return member.role !== 'master';
    return (
      normalize(member.email) === normalize(token.email) && member.role === token.role
    );
  }
  private async authorizePerson(id: string, token: TokenData) {
    if (
      !(await this.members(token)).some(m => m.personId === id && this.visible(m, token))
    )
      fail(404, 'NOT_FOUND', 'Recurso não encontrado.');
    // A manager with administrator authority cannot mutate the master's shared identity.
    if (
      token.role === 'administrator' &&
      (await this.members(token)).some(m => m.personId === id && m.role === 'master')
    )
      fail(403, 'FORBIDDEN', 'Cadastro master protegido.');
  }
  private personView(id: string): PersonView {
    const p = this.people().get(id);
    if (!p) return fail(404, 'NOT_FOUND', 'Pessoa completa não encontrada.');
    return {
      ...structuredClone(p),
      birthday: new Date(p.birthday).toISOString().slice(0, 10),
      state: 'active',
      version: this.version('person:' + id, p),
    };
  }
  private profileView(role: RoleUsers, tenant: string, id: string): ProfileView {
    const p = this.profiles(role, tenant).get(id);
    if (!p) return fail(404, 'NOT_FOUND', 'Perfil não encontrado.');
    const { userId, academicDegrees, salary, ...rest } = structuredClone(p);
    return {
      ...rest,
      personId: userId,
      person: this.display.person(userId),
      role,
      ...(academicDegrees !== undefined ? { academicTitle: academicDegrees } : {}),
      ...(salary
        ? {
            salary: {
              amount: salary.salary,
              currency: { R$: 'BRL', '€': 'EUR', $: 'USD' }[salary.currency] as
                | 'BRL'
                | 'EUR'
                | 'USD',
            },
          }
        : {}),
      version: this.version('profile:' + tenant + ':' + role + ':' + id, p),
    };
  }
  private membershipView(m: MembershipRecord): MembershipView {
    const { organizationId: _organizationId, reason: _reason, ...view } = m;
    return { ...structuredClone(view), person: this.display.person(m.personId) };
  }
  private envelope<T>(data: T, version: number): Envelope<T> {
    return { data, meta: { version } };
  }
  private checkVersion(ifMatch: unknown, version: number) {
    if (typeof ifMatch !== 'string' || !/^"[1-9][0-9]*"$/.test(ifMatch))
      fail(400, 'BAD_REQUEST', 'If-Match obrigatório.');
    if (ifMatch !== '"' + version + '"')
      fail(409, 'VERSION_CONFLICT', 'O registro foi alterado. Confira antes de retomar.');
  }
  private inputPerson(input: PersonInput, id: string, email: string): UserMapperProps {
    return UserMapper.toObj(
      new UserBase({
        id: new Id(id),
        email,
        name: new Name(input.name),
        address: new Address(input.address),
        birthday: new Date(input.birthday + 'T00:00:00.000Z'),
      })
    );
  }
  private validateNativeProfile(role: RoleUsers, profile: NativeProfile): void {
    switch (role) {
      case 'teacher':
        TeacherMapper.toInstance(
          profile as Parameters<typeof TeacherMapper.toInstance>[0]
        );
        break;
      case 'student':
        StudentMapper.toInstance(
          profile as Parameters<typeof StudentMapper.toInstance>[0]
        );
        break;
      case 'administrator':
        AdministratorMapper.toInstance(
          profile as Parameters<typeof AdministratorMapper.toInstance>[0]
        );
        break;
      case 'worker':
        WorkerMapper.toInstance(profile as Parameters<typeof WorkerMapper.toInstance>[0]);
        break;
      case 'master':
        MasterMapper.toInstance(profile as Parameters<typeof MasterMapper.toInstance>[0]);
        break;
    }
  }

  private nativeProfile(input: ProfileInput, id: string, userId: string): NativeProfile {
    const { salary, academicTitle, ...rest } = input;
    return {
      ...rest,
      id,
      userId,
      state: 'active',
      ...(academicTitle !== undefined ? { academicDegrees: academicTitle } : {}),
      ...(salary
        ? {
            salary: {
              salary: salary.amount,
              currency: { BRL: 'R$', EUR: '€', USD: '$' }[salary.currency ?? 'BRL'] as
                | 'R$'
                | '€'
                | '$',
            },
          }
        : {}),
    };
  }
  async register(
    raw: string,
    value: unknown,
    key: unknown
  ): Promise<{ status: number; result: Envelope<RegistrationView> }> {
    validateRegistration(value);
    if (typeof key !== 'string' || key.length < 16 || key.length > 128)
      fail(400, 'BAD_REQUEST', 'Idempotency-Key obrigatório (16–128 caracteres).');
    return this.database.write(async () => {
      const token = await this.authenticate(raw);
      this.manager(token);
      const input = structuredClone(value);
      input.credential.email = normalize(input.credential.email);
      const replayKey =
        token.masterId + ':' + token.email + ':' + token.role + ':registration:' + key;
      const digest = createHmac('sha256', this.replaySecret)
        .update(canonical(input))
        .digest('hex');
      for (const [k, replay] of this.replays())
        if (replay.expiresAt <= Date.now()) this.replays().delete(k);
      const replay = this.replays().get(replayKey);
      if (replay) {
        if (replay.digest !== digest)
          fail(409, 'IDEMPOTENCY_CONFLICT', 'Chave já utilizada com outro conteúdo.');
        await this.authorizePerson(replay.result.data.personId, token);
        return { status: 200, result: structuredClone(replay.result) };
      }
      const email = input.credential.email;
      const existing = await this.credentials.find(email);
      if (existing && input.credential.initialPassword !== undefined)
        fail(
          422,
          'EXISTING_CREDENTIAL_PASSWORD',
          'Credencial existente: remova a senha inicial.'
        );
      if (!existing && input.credential.initialPassword === undefined)
        fail(
          422,
          'INITIAL_PASSWORD_REQUIRED',
          'Informe a senha inicial para uma nova credencial.'
        );
      const members = await this.members(token);
      const personId = this.identity(email);
      if (
        token.role === 'administrator' &&
        members.some(m => m.personId === personId && m.role === 'master')
      )
        fail(403, 'FORBIDDEN', 'Cadastro master protegido.');
      let membership = members.find(
        m => m.personId === personId && m.role === input.role
      );
      if (membership?.state === 'inactive')
        fail(
          409,
          'REACTIVATION_REVIEW_REQUIRED',
          'Reative o vínculo para pendente e revise antes de concluir.'
        );
      const currentPerson = this.people().get(personId);
      const profileKey = token.masterId + ':' + personId + ':' + input.role;
      const profileIndex = this.database.collection(
        'profileIdentity',
        () => new Map<string, string>()
      );
      let profile =
        this.profiles(input.role, token.masterId).get(
          profileIndex.get(profileKey) ?? ''
        ) ??
        [...this.profiles(input.role, token.masterId).values()].find(
          p => p.userId === personId
        );
      if (profile) profileIndex.set(profileKey, profile.id);
      if (input.mode === 'complete') {
        const candidatePerson = this.inputPerson(input.person!, personId, email);
        if (currentPerson && canonical(candidatePerson) !== canonical(currentPerson))
          fail(
            409,
            'SHARED_PERSON_DATA_MISMATCH',
            'Dados compartilhados divergentes. Edite a pessoa antes de adicionar o papel.'
          );
        const candidateProfile = this.nativeProfile(
          input.profile!,
          profile?.id ?? randomUUID(),
          personId
        );
        this.validateNativeProfile(input.role, candidateProfile);
        if (
          membership?.state === 'active' &&
          profile &&
          canonical(candidateProfile) !== canonical(profile)
        )
          fail(
            409,
            'PROFILE_DATA_MISMATCH',
            'Perfil existente divergente. Utilize a edição de perfil.'
          );
        this.people().set(personId, candidatePerson);
        profile = candidateProfile;
        this.profiles(input.role, token.masterId).set(profile.id, profile);
        profileIndex.set(profileKey, profile.id);
      }
      if (!existing) {
        const credential = new AuthUser(
          { email, password: input.credential.initialPassword! },
          this.passwords
        );
        await credential.hashPassword();
        await this.credentials.create(credential);
      }
      const tenant = (await this.tenants.find(token.masterId))!;
      const roleMap = new Map(tenant.tenantUserRolesMap);
      const associations = roleMap.get(email) ?? [];
      const state =
        input.mode === 'complete'
          ? 'active'
          : membership?.state === 'active'
            ? 'active'
            : 'pending';
      roleMap.set(email, [
        ...associations.filter(m => m.role !== input.role),
        new TenantUserRole({ email, role: input.role, state: state as States }),
      ]);
      const updatedTenant = new Tenant({ id: tenant.id, cnpj: tenant.cnpj });
      updatedTenant.setRoles(roleMap);
      await this.tenants.update(tenant.id, updatedTenant);
      const updated = (await this.members(token)).find(
        m => m.personId === personId && m.role === input.role
      )!;
      const result = this.envelope<RegistrationView>(
        {
          personId,
          membershipId: updated.id,
          profileId: profile?.id ?? null,
          role: input.role,
          state,
        },
        updated.version
      );
      this.replays().set(replayKey, {
        digest,
        result: structuredClone(result),
        expiresAt: Date.now() + 86400000,
      });
      return { status: membership ? 200 : 201, result };
    });
  }
  async getPerson(raw: string, id: string) {
    const t = await this.authenticate(raw);
    await this.authorizePerson(id, t);
    const p = this.personView(id);
    return this.envelope(p, p.version);
  }
  async getProfile(raw: string, role: RoleUsers, id: string) {
    const t = await this.authenticate(raw);
    if (!roles.includes(role)) fail(400, 'BAD_REQUEST', 'Papel inválido.');
    if (t.role === 'administrator' && role === 'master')
      fail(403, 'FORBIDDEN', 'Cadastro master protegido.');
    const stored = this.profiles(role, t.masterId).get(id);
    if (!stored) return fail(404, 'NOT_FOUND', 'Recurso não encontrado.');
    if (
      !(await this.members(t)).some(
        m => m.personId === stored.userId && m.role === role && this.visible(m, t)
      )
    )
      fail(404, 'NOT_FOUND', 'Recurso não encontrado.');
    const p = this.profileView(role, t.masterId, id);
    return this.envelope(p, p.version);
  }
  async getMembership(raw: string, id: string) {
    const t = await this.authenticate(raw);
    const m = (await this.members(t)).find(m => m.id === id && this.visible(m, t));
    if (!m) return fail(404, 'NOT_FOUND', 'Recurso não encontrado.');
    return this.envelope(this.membershipView(m), m.version);
  }
  async list(
    raw: string,
    kind: 'people' | 'profiles' | 'memberships',
    query: Record<string, unknown>,
    role?: RoleUsers
  ) {
    const t = await this.authenticate(raw);
    if (kind !== 'memberships' && role !== undefined && !roles.includes(role))
      fail(400, 'BAD_REQUEST', 'Papel inválido.');
    if (kind === 'profiles' && t.role === 'administrator' && role === 'master')
      fail(403, 'FORBIDDEN', 'Cadastro master protegido.');
    const size = Number(query['page[size]'] ?? 25);
    const state = query.state;
    if (
      !Number.isInteger(size) ||
      size < 1 ||
      size > 100 ||
      (state !== undefined && !['pending', 'active', 'inactive'].includes(String(state)))
    )
      fail(400, 'BAD_REQUEST', 'Filtro inválido.');
    const members = (await this.members(t)).filter(m => this.visible(m, t));
    let data: Array<PersonView | ProfileView | MembershipView>;
    if (kind === 'memberships') data = members.map(m => this.membershipView(m));
    else if (kind === 'people')
      data = [...new Set(members.map(m => m.personId))]
        .filter(id => this.people().has(id))
        .map(id => this.personView(id));
    else
      data = [...this.profiles(role!, t.masterId).values()]
        .filter(p => members.some(m => m.personId === p.userId && m.role === role))
        .map(p => this.profileView(role!, t.masterId, p.id));
    if (state !== undefined) data = data.filter(p => p.state === state);
    data.sort((a, b) => a.id.localeCompare(b.id));
    const cursor = query['page[after]'];
    let after = '';
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || cursor.length > 512)
        fail(400, 'BAD_REQUEST', 'Cursor inválido.');
      try {
        const parsed = JSON.parse(
          Buffer.from(cursor as string, 'base64url').toString()
        ) as { context: string; id: string };
        if (
          parsed.context !==
            t.masterId +
              ':' +
              t.email +
              ':' +
              t.role +
              ':' +
              kind +
              ':' +
              role +
              ':' +
              state ||
          typeof parsed.id !== 'string'
        )
          throw Error();
        after = parsed.id;
      } catch {
        fail(400, 'BAD_REQUEST', 'Cursor inválido.');
      }
    }
    const remaining = data.filter(p => p.id > after);
    const page = remaining.slice(0, size);
    return {
      data: page,
      page: {
        next:
          remaining.length > size
            ? Buffer.from(
                JSON.stringify({
                  context:
                    t.masterId +
                    ':' +
                    t.email +
                    ':' +
                    t.role +
                    ':' +
                    kind +
                    ':' +
                    role +
                    ':' +
                    state,
                  id: page[page.length - 1].id,
                })
              ).toString('base64url')
            : null,
      },
    };
  }
  /** The same publication boundary serves canonical and legacy identity changes. */
  private async renameIdentity(id: string, previousEmail: string, nextEmail: string) {
    const email = normalize(nextEmail);
    if (email === normalize(previousEmail)) return;
    if (
      (await this.credentials.find(email)) ||
      this.identities().has(email) ||
      [...this.people().values()].some(p => normalize(p.email) === email)
    )
      fail(409, 'EMAIL_CONFLICT', 'E-mail já utilizado.');
    const credential = await this.credentials.find(previousEmail);
    if (!credential) return fail(409, 'IDENTITY_CONFLICT', 'Credencial indisponível.');
    credential.email = email;
    await this.credentials.update(credential, previousEmail);
    this.identities().delete(normalize(previousEmail));
    this.identities().set(email, id);
    const person = this.people().get(id);
    if (person) this.people().set(id, { ...person, email });
    for (const tenant of await this.tenants.findByEmail(previousEmail)) {
      const map = new Map(tenant.tenantUserRolesMap);
      const previous = map.get(previousEmail)!;
      map.delete(previousEmail);
      map.set(
        email,
        previous.map(m => new TenantUserRole({ email, role: m.role, state: m.state }))
      );
      const updated = new Tenant({ id: tenant.id, cnpj: tenant.cnpj });
      updated.setRoles(map);
      await this.tenants.update(tenant.id, updated);
    }
    for (const member of this.membershipRecords().values())
      if (member.personId === id) member.email = email;
  }
  private async credentialTarget(token: TokenData, email: string) {
    const members = (await this.members(token)).filter(m => normalize(m.email) === email);
    if (!members.length) return fail(404, 'NOT_FOUND', 'Recurso não encontrado.');
    if (token.role === 'administrator' && members.some(m => m.role === 'master'))
      fail(403, 'FORBIDDEN', 'Cadastro master protegido.');
    if (
      !['master', 'administrator'].includes(token.role) &&
      normalize(token.email) !== email
    )
      fail(403, 'FORBIDDEN', 'Ação não autorizada.');
    return members;
  }
  async updateLegacyCredential(raw: string, value: unknown) {
    const input = object(
      value,
      ['email', 'authUserDataToUpdate'],
      ['email', 'authUserDataToUpdate']
    );
    if (!emailValid(input.email)) fail(400, 'BAD_REQUEST', 'E-mail inválido.');
    const patch = object(input.authUserDataToUpdate, ['email', 'password', 'role'], []);
    if (!Object.keys(patch).length)
      fail(400, 'BAD_REQUEST', 'Informe os campos alterados.');
    if (patch.email !== undefined && !emailValid(patch.email))
      fail(400, 'BAD_REQUEST', 'E-mail inválido.');
    return this.database.write(async () => {
      const token = await this.authenticate(raw);
      const email = normalize(input.email as string);
      const members = await this.credentialTarget(token, email);
      // Institutional authority never grants authority over a participant's secret.
      if (patch.password !== undefined && normalize(token.email) !== email)
        fail(403, 'FORBIDDEN', 'Somente o titular pode alterar a senha.');
      if (
        patch.role !== undefined &&
        (patch.role !== token.role || normalize(token.email) !== email)
      )
        fail(403, 'FORBIDDEN', 'Altere o vínculo pela operação contextual.');
      const credential = await this.credentials.find(email);
      if (!credential) return fail(404, 'NOT_FOUND', 'Recurso não encontrado.');
      if (patch.password !== undefined) {
        if (typeof patch.password !== 'string')
          fail(400, 'BAD_REQUEST', 'Senha inválida.');
        credential.password = patch.password as string;
        await credential.hashPassword();
        await this.credentials.update(credential, email);
      }
      if (patch.email !== undefined)
        await this.renameIdentity(members[0].personId, email, patch.email as string);
      return {
        email: normalize((patch.email as string | undefined) ?? email),
        role: token.role,
      };
    });
  }
  async deactivateLegacyMembership(raw: string, emailValue: string, role?: unknown) {
    if (!emailValid(emailValue)) fail(400, 'BAD_REQUEST', 'E-mail inválido.');
    return this.database.write(async () => {
      const token = await this.authenticate(raw);
      this.manager(token);
      const members = await this.credentialTarget(token, normalize(emailValue));
      if (members.some(m => m.role === 'master'))
        fail(403, 'FORBIDDEN', 'Vínculo master protegido.');
      if (role === undefined && members.length !== 1)
        fail(400, 'BAD_REQUEST', 'Informe o papel do vínculo a inativar.');
      const member = role === undefined ? members[0] : members.find(m => m.role === role);
      if (!member) return fail(404, 'NOT_FOUND', 'Vínculo não encontrado.');
      await this.patchMembership(
        raw,
        member.id,
        { state: 'inactive', reason: 'Inativação pelo adapter legado de credencial.' },
        '"' + member.version + '"'
      );
      return { message: 'Operation completed successfully' };
    });
  }
  async patchPerson(raw: string, id: string, value: unknown, ifMatch: unknown) {
    validatePerson(value, true);
    const patch = value as Partial<PersonInput> & { email?: string };
    return this.database.write(async () => {
      const t = await this.authenticate(raw);
      await this.authorizePerson(id, t);
      const current = this.personView(id);
      this.checkVersion(ifMatch, current.version);
      const native = this.people().get(id)!;
      let next = { ...native };
      if (patch.name)
        next.name = this.inputPerson(
          { name: patch.name, address: native.address, birthday: current.birthday },
          id,
          native.email
        ).name;
      if (patch.address) next.address = structuredClone(patch.address);
      if (patch.birthday) next.birthday = new Date(patch.birthday + 'T00:00:00.000Z');
      if (patch.email && normalize(patch.email) !== normalize(native.email)) {
        await this.renameIdentity(id, native.email, patch.email);
        next.email = normalize(patch.email);
      }
      this.people().set(
        id,
        UserMapper.toObj(
          UserMapper.toInstance({ ...next, birthday: new Date(next.birthday.getTime()) })
        )
      );
      const person = this.personView(id);
      return this.envelope(person, person.version);
    });
  }
  async patchProfile(
    raw: string,
    role: RoleUsers,
    id: string,
    value: unknown,
    ifMatch: unknown
  ) {
    validateProfile(value, role, true);
    return this.database.write(async () => {
      const t = await this.authenticate(raw);
      const { data: current } = await this.getProfile(raw, role, id);
      this.checkVersion(ifMatch, current.version);
      if (t.role === 'administrator' && role === 'master')
        fail(403, 'FORBIDDEN', 'Cadastro master protegido.');
      const existing = this.profiles(role, t.masterId).get(id)!;
      // Project only the role fields; metadata never enters the repository.
      const input = { ...(value as ProfileInput) };
      const update = this.nativeProfile(input, id, existing.userId);
      if (update.cnpj !== undefined) {
        const tenant = (await this.tenants.find(t.masterId))!;
        tenant.cnpj = update.cnpj;
        await this.tenants.update(tenant.id, tenant);
      }
      const { state: _state, ...fields } = update;
      const candidate = { ...existing, ...fields, state: existing.state };
      this.validateNativeProfile(role, candidate);
      this.profiles(role, t.masterId).set(id, candidate);
      const profile = this.profileView(role, t.masterId, id);
      return this.envelope(profile, profile.version);
    });
  }
  async completeOwnMaster(raw: string, value: unknown): Promise<{ id: string }> {
    const input = object(
      value,
      ['creationMode', 'email', 'name', 'address', 'birthday'],
      ['creationMode', 'email', 'name', 'address', 'birthday']
    );
    if (input.creationMode !== 'full' || !emailValid(input.email))
      fail(400, 'BAD_REQUEST', 'Cadastro completo inválido.');
    validatePerson({
      name: input.name,
      address: input.address,
      birthday: input.birthday,
    });
    return this.database.write(async () => {
      const token = await this.authenticate(raw);
      if (
        token.role !== 'master' ||
        normalize(input.email as string) !== normalize(token.email)
      )
        fail(403, 'FORBIDDEN', 'Conclua somente o próprio perfil master.');
      const member = (await this.members(token)).find(
        m => normalize(m.email) === normalize(token.email) && m.role === 'master'
      );
      if (!member) return fail(403, 'FORBIDDEN', 'Vínculo master indisponível.');
      const tenant = (await this.tenants.find(token.masterId))!;
      const profiles = this.profiles(RoleUsersEnum.MASTER, token.masterId);
      if ([...profiles.values()].some(p => p.userId === member.personId))
        fail(409, 'PROFILE_CONFLICT', 'Perfil master já preenchido.');
      const candidate = this.inputPerson(
        {
          name: input.name,
          address: input.address,
          birthday: input.birthday,
        } as PersonInput,
        member.personId,
        normalize(token.email)
      );
      const current = this.people().get(member.personId);
      if (current && canonical(current) !== canonical(candidate))
        fail(
          409,
          'SHARED_PERSON_DATA_MISMATCH',
          'Dados compartilhados divergentes. Edite a pessoa antes de concluir.'
        );
      const profile = this.nativeProfile(
        { cnpj: tenant.cnpj },
        randomUUID(),
        member.personId
      );
      this.validateNativeProfile(RoleUsersEnum.MASTER, profile);
      this.people().set(member.personId, current ?? candidate);
      profiles.set(profile.id, profile);
      this.database
        .collection('profileIdentity', () => new Map<string, string>())
        .set(token.masterId + ':' + member.personId + ':master', profile.id);
      return { id: profile.id };
    });
  }
  async deactivatePerson(raw: string, id: string, ifMatch: unknown): Promise<void> {
    return this.database.write(async () => {
      const token = await this.authenticate(raw);
      this.manager(token);
      await this.authorizePerson(id, token);
      const current = this.personView(id);
      this.checkVersion(ifMatch, current.version);
      const members = (await this.members(token)).filter(m => m.personId === id);
      if (members.some(m => m.role === 'master'))
        fail(403, 'FORBIDDEN', 'Vínculo master protegido.');
      // Authority is checked once inside the serialized candidate. Inactivating
      // the actor's own manager role must not invalidate this operation midway.
      for (const member of members)
        if (member.state !== 'inactive')
          await this.updateMembership(
            token,
            member,
            StatesEnum.INACTIVE,
            'Inativação coletiva da pessoa na organização.'
          );
    });
  }
  async patchMembership(raw: string, id: string, value: unknown, ifMatch: unknown) {
    const patch = object(value, ['state', 'reason'], ['state', 'reason']);
    if (
      !['pending', 'inactive'].includes(String(patch.state)) ||
      !text(patch.reason, 500)
    )
      fail(400, 'BAD_REQUEST', 'Estado ou motivo inválido.');
    return this.database.write(async () => {
      const t = await this.authenticate(raw);
      this.manager(t);
      const record = (await this.members(t)).find(m => m.id === id);
      if (!record) fail(404, 'NOT_FOUND', 'Recurso não encontrado.');
      if (record!.role === 'master') fail(403, 'FORBIDDEN', 'Vínculo master protegido.');
      this.checkVersion(ifMatch, record!.version);
      return this.updateMembership(
        t,
        record!,
        patch.state as States,
        patch.reason as string
      );
    });
  }
  private async updateMembership(
    t: TokenData,
    record: MembershipRecord,
    state: States,
    reason: string
  ) {
    const tenant = (await this.tenants.find(t.masterId))!;
    const map = new Map(tenant.tenantUserRolesMap);
    map.set(
      record.email,
      (map.get(record.email) ?? []).map(m =>
        m.role === record.role
          ? new TenantUserRole({
              email: record.email,
              role: m.role,
              state: state,
            })
          : m
      )
    );
    const updatedTenant = new Tenant({ id: tenant.id, cnpj: tenant.cnpj });
    updatedTenant.setRoles(map);
    await this.tenants.update(tenant.id, updatedTenant);
    const updated = (await this.members(t)).find(m => m.id === record.id)!;
    updated.reason = reason;
    const view = this.membershipView(updated);
    return this.envelope(view, view.version);
  }
}
