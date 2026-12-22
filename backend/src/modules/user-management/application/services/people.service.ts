import { InstitutionalMembership } from '../../domain/entity/institutional-membership.entity';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import type { AssistedProfileInput, DisplayReference } from '../public';
import type { PeopleStore } from '../gateway/people-store.gateway';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { AppError } from '@/modules/@shared/errors/errors';
import type { ErrorKind } from '@/modules/@shared/type/sharedTypes';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import Name from '../../domain/@shared/value-object/name.value-object';
import Address from '../../domain/@shared/value-object/address.value-object';
import { UserBase } from '../../domain/entity/user.entity';
import { UserMapper } from '../mapper/user.mapper';
import { TeacherMapper } from '../mapper/teacher.mapper';
import { StudentMapper } from '../mapper/student.mapper';
import { AdministratorMapper } from '../mapper/administrator.mapper';
import { WorkerMapper } from '../mapper/worker.mapper';
import { MasterMapper } from '../mapper/master.mapper';
import Tenant from '@/modules/user-management/domain/entity/tenant.entity';
import { createHmac, randomBytes, randomUUID } from 'crypto';
import TenantGateway from '@/modules/user-management/application/gateway/tenant.gateway';
import { TenantUserRole } from '@/modules/user-management/domain/entity/tenant-user.entity';
import { RoleUsersEnum, StatesEnum } from '@/modules/@shared/enums/enums';
import { RoleUsers, TokenData, States } from '@/modules/@shared/type/sharedTypes';
import type { StoredBaseUser } from '../dto/persistence-base-user.dto';
import { ValidationError } from '@/modules/@shared/domain/errors/validation.error';
import { validDate } from '@/modules/@shared/utils/validations';

/** Application failures carry semantic kinds; the HTTP edge selects the status. */
export class PeopleError extends AppError {
  constructor(kind: ErrorKind, code: string, message: string) {
    super(kind, code, message);
  }
}
import type {
  PersonInput,
  ProfileInput,
  RegistrationInput,
  NativeProfile,
  PersonView,
  ProfileView,
  MembershipView,
  MembershipRecord,
  RegistrationView,
  RegistrationResult,
  PersonRegistrationData,
  StoredPersonData,
  Envelope,
} from '../dto/people.dto';
import { registrationPath } from '../dto/people.dto';
export type {
  PersonInput,
  ProfileInput,
  RegistrationInput,
  PersonView,
  ProfileView,
  MembershipView,
  RegistrationView,
  Envelope,
} from '../dto/people.dto';
const roles = Object.values(RoleUsersEnum);
const normalize = (value: string) => value.trim().toLowerCase();
const canonical = (value: unknown): string => {
  if (Object.prototype.toString.call(value) === '[object Date]')
    return JSON.stringify(value);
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
export const fail = (kind: ErrorKind, code: string, message: string): never => {
  throw new PeopleError(kind, code, message);
};
const object = (
  value: unknown,
  allowed: string[],
  required: string[] = []
): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Objeto inválido.');
  const data = value as Record<string, unknown>;
  if (
    Object.keys(data).some(k => !allowed.includes(k)) ||
    required.some(k => data[k] === undefined)
  )
    return fail(
      ErrorKindEnum.BAD_REQUEST,
      'BAD_REQUEST',
      'Campos ausentes ou não permitidos.'
    );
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
    fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Nenhuma alteração enviada.');
  if (data.name !== undefined) {
    const n = object(
      data.name,
      ['firstName', 'middleName', 'lastName'],
      ['firstName', 'lastName']
    );
    if (Object.values(n).some(v => !text(v, 100)))
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Nome inválido.');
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
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Endereço inválido.');
  }
  if (
    data.birthday !== undefined &&
    (typeof data.birthday !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(data.birthday) ||
      !Number.isFinite(Date.parse(data.birthday)) ||
      new Date(data.birthday).toISOString().slice(0, 10) !== data.birthday)
  )
    fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Data civil inválida.');
  if (data.email !== undefined && !emailValid(data.email))
    fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'E-mail inválido.');
}
export function validateProfile(value: unknown, role: RoleUsers, patch = false): void {
  const fields = {
    master: ['cnpj'],
    administrator: ['graduation', 'salary'],
    teacher: ['graduation', 'academicTitle', 'salary'],
    student: ['paymentYear'],
    worker: ['salary'],
  }[role];
  if (!Array.isArray(fields))
    fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Papel inválido.');
  const p = object(value, fields, patch ? [] : fields);
  if (!Object.keys(p).length)
    fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Nenhuma alteração enviada.');
  if (
    (p.graduation !== undefined && !text(p.graduation, 200)) ||
    (p.academicTitle !== undefined && !text(p.academicTitle, 500)) ||
    (p.paymentYear !== undefined && !positive(p.paymentYear)) ||
    (p.cnpj !== undefined && (typeof p.cnpj !== 'string' || !/^\d{14}$/.test(p.cnpj)))
  )
    fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Dados específicos inválidos.');
  if (p.salary !== undefined) {
    const s = object(p.salary, ['amount', 'currency'], ['amount']);
    if (
      !positive(s.amount) ||
      (s.currency !== undefined &&
        (typeof s.currency !== 'string' || !['BRL', 'EUR', 'USD'].includes(s.currency)))
    )
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Salário inválido.');
  }
}
export function validateRegistration(value: unknown): asserts value is RegistrationInput {
  const p = object(
    value,
    ['mode', 'role', 'credential', 'person', 'profile'],
    ['mode', 'role', 'credential']
  );
  if (
    (p.mode !== 'partial' && p.mode !== 'complete') ||
    !roles.some(role => role !== RoleUsersEnum.MASTER && role === p.role)
  )
    fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Modo ou papel inválido.');
  const c = object(p.credential, ['email', 'initialPassword'], ['email']);
  if (
    !emailValid(c.email) ||
    (c.initialPassword !== undefined &&
      (typeof c.initialPassword !== 'string' ||
        Array.from(c.initialPassword).length < 8 ||
        Array.from(c.initialPassword).length > 128))
  )
    fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Credencial inválida.');
  if (p.mode === 'partial') {
    if (p.profile !== undefined)
      fail(
        ErrorKindEnum.BAD_REQUEST,
        'BAD_REQUEST',
        'Cadastro parcial não aceita perfil.'
      );
  } else {
    validateProfile(p.profile, p.role as RoleUsers);
  }
  validatePerson(p.person);
}

/** Application boundary for the canonical people/profile/membership contracts. */
export class PeopleService {
  private readonly replaySecret = randomBytes(32);
  constructor(
    private readonly store: PeopleStore,
    private readonly tenants: TenantGateway,
    private readonly unitOfWork: UnitOfWork
  ) {}
  private version(key: string, value: unknown): number {
    return this.store.version(key, canonical(value));
  }
  private displayPerson(id: string): DisplayReference {
    const name = this.store.person(id)?.name?.fullName;
    return { id, displayName: typeof name === 'string' && name.trim() ? name : null };
  }
  private existingPersonId(email: string): string | undefined {
    const key = normalize(email);
    const person = this.store
      .allPeople()
      .find(candidate => candidate.email != null && normalize(candidate.email) === key);
    return person?.id ?? this.store.identity(key);
  }
  private identity(email: string): string {
    const key = normalize(email);
    const id = this.existingPersonId(key) ?? randomUUID();
    if (this.store.identity(key) !== id) this.store.saveIdentity(key, id);
    return id;
  }
  async verifyContext(token: TokenData): Promise<TokenData> {
    const tenant = await this.tenants.find(token.masterId);
    if (
      !(tenant?.tenantUserRolesMap.get(token.email) ?? []).some(
        m => m.role === token.role && m.isActive && !m.isPending
      )
    )
      return fail(ErrorKindEnum.UNAUTHORIZED, 'UNAUTHORIZED', 'Vínculo indisponível.');
    return token;
  }
  async resolveAuthenticatedPerson(token: TokenData) {
    await this.verifyContext(token);
    return { token, personId: this.identity(token.email) };
  }
  requireManager(token: TokenData) {
    if (!['master', 'administrator'].includes(token.role))
      fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação reservada à gestão.');
  }
  private protectMaster(token: TokenData, members: MembershipRecord[], personId: string) {
    if (
      token.role === 'administrator' &&
      members.some(member => member.personId === personId && member.role === 'master')
    )
      fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Cadastro master protegido.');
  }
  async authorizeRegistration(token: TokenData, email: string) {
    const context = await this.verifyContext(token);
    this.requireManager(context);
    const organization = await this.tenants.find(context.masterId);
    const hasLocalMembership = Boolean(
      organization?.tenantUserRolesMap.get(email)?.length
    );
    if (hasLocalMembership) await this.protectSharedMaster(context, email);
    return hasLocalMembership;
  }
  async membershipContexts(email: string) {
    const address = normalize(email);
    return (await this.tenants.findByEmail(address)).flatMap(organization =>
      (organization.tenantUserRolesMap.get(address) ?? []).map(member => ({
        organizationId: organization.id,
        role: member.role,
      }))
    );
  }
  private localRegistrationUnavailable(): never {
    return fail(
      ErrorKindEnum.CONFLICT,
      'LOCAL_MEMBERSHIP_UNAVAILABLE',
      'Nenhum vínculo local autorizado está disponível para este cadastro.'
    );
  }
  private async hasMasterMembership(email: string): Promise<boolean> {
    const address = normalize(email);
    const organizations = await this.tenants.findByEmail(address);
    return organizations.some(
      organization =>
        organization.tenantUserRolesMap
          .get(address)
          ?.some(member => member.role === 'master')
    );
  }
  private async protectSharedMaster(token: TokenData, email: string) {
    if (token.role === 'administrator' && (await this.hasMasterMembership(email)))
      fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Cadastro master protegido.');
  }
  private async members(token: Pick<TokenData, 'masterId'>): Promise<MembershipRecord[]> {
    const tenant = await this.tenants.find(token.masterId);
    if (!tenant)
      return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    const records: MembershipRecord[] = [];
    for (const [email, members] of tenant.tenantUserRolesMap)
      for (const member of members) {
        const personId = this.identity(email);
        const key = token.masterId + ':' + personId + ':' + member.role;
        let record = this.store.membership(key);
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
          this.store.saveMembership(key, record);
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
  async authorizePerson(id: string, token: TokenData) {
    const members = await this.members(token);
    this.protectMaster(token, members, id);
    const member = members.find(m => m.personId === id && this.visible(m, token));
    if (!member)
      return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    return member;
  }
  private personView(id: string): PersonView {
    return (
      this.publicPerson(id) ??
      fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Pessoa completa não encontrada.')
    );
  }
  private publicPerson(id: string): PersonView | undefined {
    const stored = this.store.person(id);
    if (!stored?.name?.fullName || !stored.name.shortName || !emailValid(stored.email))
      return;
    const { address, birthday } = this.storedPersonData(stored);
    if (!address || !birthday) return;
    try {
      validatePerson({ address, birthday }, true);
    } catch (error) {
      if (error instanceof PeopleError) return;
      throw error;
    }
    return {
      id,
      name: { fullName: stored.name.fullName, shortName: stored.name.shortName },
      email: stored.email,
      address: address as PersonView['address'],
      birthday,
      state: 'active',
      version: this.store.personVersion(id),
    };
  }
  private profileView(role: RoleUsers, tenant: string, id: string): ProfileView {
    const p = this.store.profile(role, tenant, id);
    if (!p) return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Perfil não encontrado.');
    const { userId, academicDegrees, salary, ...rest } = structuredClone(p);
    return {
      ...rest,
      personId: userId,
      person: this.displayPerson(userId),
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
    const {
      organizationId: _organizationId,
      reason: _reason,
      profileId: _profileId,
      ...view
    } = m;
    return { ...structuredClone(view), person: this.displayPerson(m.personId) };
  }
  private envelope<T>(data: T, version: number): Envelope<T> {
    return { data, meta: { version } };
  }
  private checkVersion(expectedVersion: unknown, version: number) {
    if (
      typeof expectedVersion !== 'number' ||
      !Number.isInteger(expectedVersion) ||
      expectedVersion < 1
    )
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Versão obrigatória.');
    if (expectedVersion !== version)
      fail(
        ErrorKindEnum.CONFLICT,
        'VERSION_CONFLICT',
        'O registro foi alterado. Confira antes de retomar.'
      );
  }
  private civilBirthday(value: StoredBaseUser['birthday']): string | undefined {
    if (typeof value === 'string') return value;
    if (value == null) return undefined;
    return Number.isFinite(value.getTime())
      ? value.toISOString().slice(0, 10)
      : String(value);
  }
  private inputPerson(input: PersonInput, id: string, email: string) {
    const entity = new UserBase({
      id: new Id(id),
      email,
      name: new Name(input.name),
      address: new Address(input.address),
      birthday: new Date(input.birthday + 'T00:00:00.000Z'),
    });
    return { ...UserMapper.toObj(entity), nameParts: structuredClone(input.name) };
  }
  private assertSharedSnapshot(
    current: StoredBaseUser,
    candidate: PersonInput,
    email: string
  ) {
    UserBase.assertPopulatedFields(current.nameParts ?? {}, candidate.name);
    UserBase.assertPopulatedFields(current.address ?? {}, candidate.address);
    UserBase.assertPopulatedFields(
      {
        email: current.email == null ? undefined : normalize(current.email),
        birthday: this.civilBirthday(current.birthday),
      },
      { email, birthday: candidate.birthday }
    );
  }
  private persistSharedPerson(
    id: string,
    email: string,
    input: PersonInput,
    candidate: ReturnType<PeopleService['inputPerson']>
  ): void {
    const current = this.store.person(id);
    if (!current) {
      this.store.savePerson(id, candidate);
      return;
    }
    this.assertSharedSnapshot(current, input, email);
    const stored = this.storedPersonData(current);
    if (this.isCompletePerson(stored, id, email) && this.publicPerson(id)) return;
    const completed: PersonInput = {
      name: { ...input.name, ...stored.name },
      address: { ...input.address, ...stored.address },
      birthday: stored.birthday ?? input.birthday,
    };
    if (!this.isCompletePerson(completed, id, email))
      fail(
        ErrorKindEnum.CONFLICT,
        'SHARED_PERSON_DATA_MISMATCH',
        'Corrija os dados existentes antes de concluir o cadastro.'
      );
    const updated = this.inputPerson(completed, id, email);
    const { fullName, shortName } = current.name ?? {};
    this.store.savePerson(id, {
      ...updated,
      name: fullName && shortName ? { fullName, shortName } : updated.name,
    });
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
  registrationRequest(value: unknown, key: unknown, route: string) {
    const localOnly = route === registrationPath;
    let input: RegistrationInput;
    try {
      const raw = object(value, ['mode', 'role', 'credential', 'person', 'profile']);
      const base = object(raw.person, ['name', 'address', 'birthday']);
      const trimFields = (fields: unknown, keys: string[]) =>
        Object.fromEntries(
          Object.entries(object(fields, keys)).map(([name, field]) => [
            name,
            typeof field === 'string' ? field.trim() : field,
          ])
        );
      const normalized = {
        ...raw,
        credential: trimFields(
          raw.credential,
          localOnly ? ['email'] : ['email', 'initialPassword']
        ),
        person: {
          ...base,
          name: trimFields(base.name, ['firstName', 'middleName', 'lastName']),
          address: trimFields(base.address, [
            'street',
            'avenue',
            'city',
            'zip',
            'number',
            'state',
          ]),
        },
      };
      const rawCredential = raw.credential as Record<string, unknown>;
      if (rawCredential.initialPassword !== undefined)
        normalized.credential.initialPassword = rawCredential.initialPassword;
      validateRegistration(normalized);
      normalized.credential.email = normalize(normalized.credential.email);
      input = normalized;
    } catch (error) {
      if (error instanceof PeopleError)
        return fail(ErrorKindEnum.BAD_REQUEST, 'INVALID_REQUEST', error.message);
      throw error;
    }
    if (typeof key !== 'string' || key.length < 16 || key.length > 128)
      return fail(
        ErrorKindEnum.BAD_REQUEST,
        'INVALID_REQUEST',
        'Idempotency-Key obrigatório (16–128 caracteres).'
      );
    const digest = createHmac('sha256', this.replaySecret)
      .update(canonical(input))
      .digest('hex');
    return { input, key, route, digest, localOnly };
  }
  private registrationReplayKey(
    token: TokenData,
    request: ReturnType<PeopleService['registrationRequest']>
  ): string | undefined {
    const actor = request.localOnly ? this.existingPersonId(token.email) : token.email;
    if (!actor) return;
    return JSON.stringify([
      token.masterId,
      actor,
      token.role,
      request.route,
      request.key,
    ]);
  }
  async replayRegistration(
    token: TokenData,
    request: ReturnType<PeopleService['registrationRequest']>
  ) {
    const { digest, localOnly } = request;
    const replayKey = this.registrationReplayKey(token, request);
    const replay = replayKey === undefined ? undefined : this.store.replay(replayKey);
    if (!replay || replay.expiresAt <= Date.now()) return undefined;
    const membershipId = replay.response.result.data.membershipId;
    const member = await this.currentLocalMembership(token, membershipId);
    if (
      !member ||
      (localOnly &&
        token.role === 'administrator' &&
        (await this.hasMasterMembership(member.email)))
    )
      return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    if (!localOnly) await this.protectSharedMaster(token, member.email);
    if (replay.digest !== digest)
      fail(
        ErrorKindEnum.CONFLICT,
        'IDEMPOTENCY_KEY_REUSED',
        'Chave já utilizada com outro conteúdo.'
      );
    return structuredClone(replay.response);
  }
  async register(
    token: TokenData,
    request: ReturnType<PeopleService['registrationRequest']>,
    existing: boolean,
    hasLocalMembership: boolean
  ): Promise<RegistrationResult> {
    const { input, digest, localOnly } = request;
    return this.unitOfWork.write(async () => {
      const email = input.credential.email;
      if (localOnly && !existing) return this.localRegistrationUnavailable();
      if (!localOnly && token.role === 'administrator' && !hasLocalMembership) {
        const available = existing
          ? !(await this.hasMasterMembership(email))
          : input.credential.initialPassword !== undefined;
        if (!available) return this.localRegistrationUnavailable();
      }
      const response = await this.publishRegistration(
        token.masterId,
        input,
        existing,
        localOnly
      );
      for (const [key, replay] of this.store.allReplays())
        if (replay.expiresAt <= Date.now()) this.store.removeReplay(key);
      const replayKey = this.registrationReplayKey(token, request);
      if (!replayKey)
        return fail(ErrorKindEnum.INTERNAL, 'INTERNAL_SERVER_ERROR', 'Erro interno.');
      this.store.saveReplay(replayKey, {
        digest,
        response: structuredClone(response),
        expiresAt: Date.now() + 86400000,
      });
      return response;
    });
  }

  /** The caller has verified the holder and current enrollment in its outer write. */
  async publishAssistedMembership(
    organizationId: string,
    submitted: AssistedProfileInput,
    initialPassword?: string
  ): Promise<RegistrationView> {
    const tenant = await this.tenants.find(organizationId);
    if (
      !tenant ||
      tenant.tenantUserRolesMap
        .get(submitted.email)
        ?.some(member => member.role === submitted.role)
    )
      return fail(
        ErrorKindEnum.CONFLICT,
        'REGISTRATION_CONFLICT',
        'O cadastro não pode mais ser ativado.'
      );
    const input: RegistrationInput = {
      mode: 'complete',
      role: submitted.role,
      credential: {
        email: submitted.email,
        ...(initialPassword === undefined ? {} : { initialPassword }),
      },
      person: submitted.person,
      profile: submitted.profile,
    };
    const publication = await this.publishRegistration(
      organizationId,
      input,
      initialPassword === undefined,
      false
    );
    return publication.result.data;
  }

  async assistedMembershipEligible(
    organizationId: string,
    email: string,
    role: RoleUsers,
    membershipId: string
  ): Promise<boolean> {
    const personId = this.existingPersonId(email);
    if (!personId) return false;
    const current = this.store.membership(organizationId + ':' + personId + ':' + role);
    if (current?.id !== membershipId || current.state !== 'active') return false;
    const tenant = await this.tenants.find(organizationId);
    return Boolean(
      tenant?.tenantUserRolesMap
        .get(email)
        ?.some(member => member.role === role && member.isActive && !member.isPending)
    );
  }

  private async publishRegistration(
    organizationId: string,
    input: RegistrationInput,
    existing: boolean,
    localOnly: boolean
  ): Promise<RegistrationResult> {
    const email = input.credential.email;
    const scope = { masterId: organizationId };
    const members = await this.members(scope);
    const personId = this.identity(email);
    let membership = members.find(m => m.personId === personId && m.role === input.role);
    if (membership?.state === 'active')
      fail(
        ErrorKindEnum.CONFLICT,
        'REGISTRATION_ALREADY_ACTIVE',
        'Vínculo já está ativo.'
      );
    const existed = Boolean(membership);
    const participation = InstitutionalMembership.registration(
      {
        id: membership?.id ?? randomUUID(),
        personId,
        organizationId: organizationId,
        role: input.role,
      },
      membership?.state as States | undefined
    );
    if (existing && input.credential.initialPassword !== undefined)
      fail(
        ErrorKindEnum.VALIDATION,
        'INITIAL_PASSWORD_FORBIDDEN',
        'Credencial existente: remova a senha inicial.'
      );
    if (!existing && input.credential.initialPassword === undefined)
      fail(
        ErrorKindEnum.VALIDATION,
        'INITIAL_PASSWORD_REQUIRED',
        'Informe a senha inicial para uma nova credencial.'
      );
    let candidatePerson: ReturnType<PeopleService['inputPerson']>;
    try {
      // Incoming fields must independently be valid, even if the base already exists.
      candidatePerson = this.inputPerson(input.person, personId, email);
    } catch (error) {
      if (error instanceof ValidationError)
        return fail(ErrorKindEnum.BAD_REQUEST, 'INVALID_REQUEST', error.message);
      throw error;
    }
    if (localOnly && input.mode === 'partial') {
      const base = this.store.person(personId);
      if (
        !base?.email ||
        normalize(base.email) !== email ||
        !this.isCompletePerson(this.storedPersonData(base), personId, email)
      )
        return fail(
          ErrorKindEnum.CONFLICT,
          'SHARED_PERSON_DATA_MISMATCH',
          'Um cadastro parcial exige pessoa-base local completa.'
        );
    }
    this.persistSharedPerson(personId, email, input.person, candidatePerson);
    const profileKey = organizationId + ':' + personId + ':' + input.role;
    let profile =
      this.store.profile(
        input.role,
        organizationId,
        this.store.profileIdentity(profileKey) ?? ''
      ) ??
      this.store.allProfiles(input.role, organizationId).find(p => p.userId === personId);
    if (profile) this.store.saveProfileIdentity(profileKey, profile.id);
    if (input.mode === 'complete') {
      const candidateProfile = this.nativeProfile(
        input.profile,
        profile?.id ?? randomUUID(),
        personId
      );
      try {
        this.validateNativeProfile(input.role, candidateProfile);
      } catch (error) {
        if (error instanceof ValidationError)
          return fail(ErrorKindEnum.BAD_REQUEST, 'INVALID_REQUEST', error.message);
        throw error;
      }
      participation.complete(candidateProfile, input.role);
      profile = candidateProfile;
      this.store.saveProfile(input.role, organizationId, profile.id, profile);
      this.store.saveProfileIdentity(profileKey, profile.id);
    }
    const tenant = (await this.tenants.find(organizationId))!;
    const roleMap = new Map(tenant.tenantUserRolesMap);
    const associations = roleMap.get(email) ?? [];
    const state = participation.state;
    // Persist the participation's identity before projecting the role into the legacy organization map.
    if (!membership) {
      membership = {
        id: participation.identity.id,
        organizationId: organizationId,
        personId,
        email,
        role: input.role,
        state,
        effectiveAt: new Date().toISOString(),
        endedAt: null,
        version: 1,
        profileId: participation.profileId ?? profile?.id ?? null,
      };
      this.store.saveMembership(participation.key, membership);
    } else membership.profileId = profile?.id ?? membership.profileId ?? null;
    roleMap.set(email, [
      ...associations.filter(m => m.role !== input.role),
      new TenantUserRole({ email, role: input.role, state: state as States }),
    ]);
    const updatedTenant = new Tenant({ id: tenant.id, cnpj: tenant.cnpj });
    updatedTenant.setRoles(roleMap);
    await this.tenants.update(tenant.id, updatedTenant);
    const updated = (await this.members(scope)).find(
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
    return { created: !existed, result };
  }

  async getPerson(token: TokenData, id: string) {
    const t = await this.verifyContext(token);
    const member = await this.authorizePerson(id, t);
    await this.protectSharedMaster(t, member.email);
    const p = this.personView(id);
    return this.envelope(p, p.version);
  }
  async getProfile(token: TokenData, role: RoleUsers, id: string) {
    const t = await this.verifyContext(token);
    if (!roles.includes(role))
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Papel inválido.');
    if (t.role === 'administrator' && role === 'master')
      fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Cadastro master protegido.');
    const stored = this.store.profile(role, t.masterId, id);
    if (!stored)
      return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    if (
      !(await this.members(t)).some(
        m => m.personId === stored.userId && m.role === role && this.visible(m, t)
      )
    )
      fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    const p = this.profileView(role, t.masterId, id);
    return this.envelope(p, p.version);
  }
  async getMembership(token: TokenData, id: string) {
    const t = await this.verifyContext(token);
    const m = (await this.members(t)).find(m => m.id === id && this.visible(m, t));
    if (!m) return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    return this.envelope(this.membershipView(m), m.version);
  }
  private async currentLocalMembership(
    token: TokenData,
    id: string
  ): Promise<MembershipRecord | undefined> {
    const member = this.store
      .allMemberships()
      .find(record => record.organizationId === token.masterId && record.id === id);
    if (!member) return;
    const organization = await this.tenants.find(token.masterId);
    const roles = organization?.tenantUserRolesMap.get(normalize(member.email));
    return roles?.some(role => role.role === member.role) ? member : undefined;
  }
  async getMembershipRegistrationData(token: TokenData, id: string) {
    const context = await this.verifyContext(token);
    this.requireManager(context);
    const member = await this.currentLocalMembership(context, id);
    if (!member)
      return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    await this.protectSharedMaster(context, member.email);
    const target = {
      personId: member.personId,
      membershipId: member.id,
      role: member.role,
      email: normalize(member.email),
    };
    const base = this.store.person(member.personId);
    if (!base)
      return this.envelope<PersonRegistrationData>(
        { ...target, baseState: 'absent', person: null, personVersion: null },
        member.version
      );
    const person = this.storedPersonData(base);
    const withVersion = {
      ...target,
      personVersion: this.store.personVersion(member.personId),
    };
    const data: PersonRegistrationData = this.isCompletePerson(
      person,
      target.personId,
      target.email
    )
      ? { ...withVersion, baseState: 'complete', person }
      : { ...withVersion, baseState: 'incomplete', person };
    return this.envelope(data, member.version);
  }
  private storedPersonData(base: StoredBaseUser): StoredPersonData {
    const person: StoredPersonData = {};
    if (base.nameParts != null)
      person.name = this.storedFields(base.nameParts, [
        'firstName',
        'middleName',
        'lastName',
      ]);
    if (base.address != null)
      person.address = this.storedFields(base.address, [
        'street',
        'city',
        'avenue',
        'zip',
        'state',
        'number',
      ]);
    const birthday = this.civilBirthday(base.birthday);
    if (birthday !== undefined) person.birthday = birthday;
    return person;
  }
  private storedFields<T extends object, K extends keyof T>(
    value: T,
    keys: readonly K[]
  ): { [P in K]?: NonNullable<T[P]> } {
    const result: { [P in K]?: NonNullable<T[P]> } = {};
    for (const key of keys) {
      const field = value[key];
      if (field != null) result[key] = field;
    }
    return result;
  }
  private isCompletePerson(
    value: StoredPersonData,
    id: string,
    email: string
  ): value is PersonInput {
    try {
      validatePerson(value);
      this.inputPerson(value as PersonInput, id, email);
      return true;
    } catch (error) {
      if (error instanceof PeopleError || error instanceof ValidationError) return false;
      throw error;
    }
  }
  async list(
    token: TokenData,
    kind: 'people' | 'profiles' | 'memberships',
    query: Record<string, unknown>,
    role?: RoleUsers
  ) {
    const t = await this.verifyContext(token);
    if (kind !== 'memberships' && role !== undefined && !roles.includes(role))
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Papel inválido.');
    if (kind === 'profiles' && t.role === 'administrator' && role === 'master')
      fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Cadastro master protegido.');
    const size = Number(query['page[size]'] ?? 25);
    const state = query.state;
    if (
      !Number.isInteger(size) ||
      size < 1 ||
      size > 100 ||
      (state !== undefined && !['pending', 'active', 'inactive'].includes(String(state)))
    )
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Filtro inválido.');
    const members = (await this.members(t)).filter(m => this.visible(m, t));
    let data: Array<PersonView | ProfileView | MembershipView>;
    if (kind === 'memberships') data = members.map(m => this.membershipView(m));
    else if (kind === 'people') {
      const byPerson = new Map(members.map(member => [member.personId, member]));
      const people = await Promise.all(
        [...byPerson.values()].map(async member => {
          if (
            t.role === 'administrator' &&
            (await this.hasMasterMembership(member.email))
          )
            return;
          return this.publicPerson(member.personId);
        })
      );
      data = people.filter((person): person is PersonView => person !== undefined);
    } else
      data = this.store
        .allProfiles(role!, t.masterId)
        .filter(p => members.some(m => m.personId === p.userId && m.role === role))
        .map(p => this.profileView(role!, t.masterId, p.id));
    if (state !== undefined) data = data.filter(p => p.state === state);
    data.sort((a, b) => a.id.localeCompare(b.id));
    const cursor = query['page[after]'];
    let after = '';
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || cursor.length > 512)
        fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Cursor inválido.');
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
        fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Cursor inválido.');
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
  async renameIdentity(
    id: string,
    previousEmail: string,
    nextEmail: string,
    updatePerson = true
  ) {
    const email = normalize(nextEmail);
    if (email === normalize(previousEmail)) return;
    if (
      Boolean(this.store.identity(email)) ||
      this.store.allPeople().some(p => p.email != null && normalize(p.email) === email)
    )
      fail(ErrorKindEnum.CONFLICT, 'EMAIL_CONFLICT', 'E-mail já utilizado.');
    this.store.removeIdentity(normalize(previousEmail));
    this.store.saveIdentity(email, id);
    const person = this.store.person(id);
    if (updatePerson && person) this.store.savePerson(id, { ...person, email });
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
    for (const member of this.store.allMemberships())
      if (member.personId === id) member.email = email;
  }
  async credentialTarget(token: TokenData, email: string, maintenance = true) {
    const context = await this.verifyContext(token);
    if (maintenance) this.requireManager(context);
    const members = await this.localCredentialMemberships(context, email);
    if (maintenance) await this.protectSharedMaster(context, email);
    if (
      !['master', 'administrator'].includes(token.role) &&
      normalize(token.email) !== email
    )
      fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não autorizada.');
    return members;
  }
  private async localCredentialMemberships(token: TokenData, email: string) {
    const members = (await this.members(token)).filter(
      member => normalize(member.email) === email
    );
    if (!members.length)
      return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    return members;
  }
  async deactivateLegacyMembership(token: TokenData, emailValue: string, role?: unknown) {
    if (!emailValid(emailValue))
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'E-mail inválido.');
    return this.unitOfWork.write(async () => {
      await this.verifyContext(token);
      this.requireManager(token);
      const members = await this.localCredentialMemberships(token, normalize(emailValue));
      this.protectMaster(token, members, members[0].personId);
      if (members.some(m => m.role === 'master'))
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Vínculo master protegido.');
      if (role === undefined && members.length !== 1)
        fail(
          ErrorKindEnum.BAD_REQUEST,
          'BAD_REQUEST',
          'Informe o papel do vínculo a inativar.'
        );
      const member = role === undefined ? members[0] : members.find(m => m.role === role);
      if (!member)
        return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Vínculo não encontrado.');
      await this.patchMembership(
        token,
        member.id,
        { state: 'inactive', reason: 'Inativação pelo adapter legado de credencial.' },
        member.version
      );
      return { message: 'Operation completed successfully' };
    });
  }
  async patchPerson(
    token: TokenData,
    id: string,
    value: unknown,
    expectedVersion: unknown
  ) {
    validatePerson(value, true);
    const patch = value as Partial<PersonInput> & { email?: string };
    return this.unitOfWork.write(async () => {
      const t = await this.verifyContext(token);
      this.requireManager(t);
      const member = await this.authorizePerson(id, t);
      await this.protectSharedMaster(t, member.email);
      const native = this.store.person(id);
      if (!native)
        return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Pessoa não encontrada.');
      this.checkVersion(expectedVersion, this.store.personVersion(id));
      const next = { ...native };
      if (patch.name) {
        const name = new Name(patch.name);
        next.name = { fullName: name.fullName(), shortName: name.shortName() };
        next.nameParts = structuredClone(patch.name);
      }
      if (patch.address) {
        new Address(patch.address);
        next.address = structuredClone(patch.address);
      }
      if (patch.birthday) {
        const birthday = new Date(patch.birthday + 'T00:00:00.000Z');
        if (!validDate(birthday))
          throw new ValidationError('Data de nascimento inválida.');
        next.birthday = birthday;
      }
      const previousEmail =
        native.email ?? (await this.members(t)).find(m => m.personId === id)!.email;
      if (patch.email && normalize(patch.email) !== normalize(previousEmail))
        await this.renameIdentity(id, previousEmail, patch.email, false);
      next.email = normalize(patch.email ?? previousEmail);
      this.store.savePerson(id, next);
      const person = this.publicPerson(id);
      if (!person)
        return fail(
          ErrorKindEnum.CONFLICT,
          'PERSON_DATA_INCOMPLETE',
          'Inclua os dados obrigatórios que faltam nesta atualização.'
        );
      return { result: this.envelope(person, person.version), previousEmail };
    });
  }
  async patchProfile(
    token: TokenData,
    role: RoleUsers,
    id: string,
    value: unknown,
    expectedVersion: unknown
  ) {
    validateProfile(value, role, true);
    return this.unitOfWork.write(async () => {
      const t = await this.verifyContext(token);
      this.requireManager(t);
      const { data: current } = await this.getProfile(token, role, id);
      this.checkVersion(expectedVersion, current.version);
      const existing = this.store.profile(role, t.masterId, id)!;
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
      this.store.saveProfile(role, t.masterId, id, candidate);
      const profile = this.profileView(role, t.masterId, id);
      return this.envelope(profile, profile.version);
    });
  }
  async completeOwnMaster(token: TokenData, value: unknown): Promise<{ id: string }> {
    const input = object(
      value,
      ['creationMode', 'email', 'name', 'address', 'birthday'],
      ['creationMode', 'email', 'name', 'address', 'birthday']
    );
    if (input.creationMode !== 'full' || !emailValid(input.email))
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Cadastro completo inválido.');
    validatePerson({
      name: input.name,
      address: input.address,
      birthday: input.birthday,
    });
    return this.unitOfWork.write(async () => {
      await this.verifyContext(token);
      if (
        token.role !== 'master' ||
        normalize(input.email as string) !== normalize(token.email)
      )
        fail(
          ErrorKindEnum.FORBIDDEN,
          'FORBIDDEN',
          'Conclua somente o próprio perfil master.'
        );
      const member = (await this.members(token)).find(
        m => normalize(m.email) === normalize(token.email) && m.role === 'master'
      );
      if (!member)
        return fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Vínculo master indisponível.');
      const tenant = (await this.tenants.find(token.masterId))!;
      const profiles = this.store.allProfiles(RoleUsersEnum.MASTER, token.masterId);
      if (profiles.some(p => p.userId === member.personId))
        fail(ErrorKindEnum.CONFLICT, 'PROFILE_CONFLICT', 'Perfil master já preenchido.');
      const person = {
        name: input.name,
        address: input.address,
        birthday: input.birthday,
      } as PersonInput;
      const email = normalize(token.email);
      this.persistSharedPerson(
        member.personId,
        email,
        person,
        this.inputPerson(person, member.personId, email)
      );
      const profile = this.nativeProfile(
        { cnpj: tenant.cnpj },
        randomUUID(),
        member.personId
      );
      this.validateNativeProfile(RoleUsersEnum.MASTER, profile);
      this.store.saveProfile(RoleUsersEnum.MASTER, token.masterId, profile.id, profile);
      member.profileId = profile.id;
      this.store.saveProfileIdentity(
        token.masterId + ':' + member.personId + ':master',
        profile.id
      );
      return { id: profile.id };
    });
  }
  async deactivatePerson(
    token: TokenData,
    id: string,
    expectedVersion: unknown
  ): Promise<void> {
    return this.unitOfWork.write(async () => {
      await this.verifyContext(token);
      this.requireManager(token);
      await this.authorizePerson(id, token);
      const members = (await this.members(token)).filter(m => m.personId === id);
      if (members.some(m => m.role === 'master'))
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Vínculo master protegido.');
      if (!this.store.person(id))
        fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Pessoa não encontrada.');
      this.checkVersion(expectedVersion, this.store.personVersion(id));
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
  async patchMembership(
    token: TokenData,
    id: string,
    value: unknown,
    expectedVersion: unknown
  ) {
    const patch = object(value, ['state', 'reason'], ['state', 'reason']);
    if (
      (patch.state !== 'pending' && patch.state !== 'inactive') ||
      !text(patch.reason, 500)
    )
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Estado ou motivo inválido.');
    return this.unitOfWork.write(async () => {
      const t = await this.verifyContext(token);
      this.requireManager(t);
      const record = (await this.members(t)).find(m => m.id === id);
      if (!record) fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
      this.protectMaster(t, await this.members(t), record!.personId);
      if (record!.role === 'master')
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Vínculo master protegido.');
      this.checkVersion(expectedVersion, record!.version);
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
    const participation = new InstitutionalMembership(
      {
        id: record.id,
        personId: record.personId,
        organizationId: record.organizationId,
        role: record.role,
      },
      record.state as States
    );
    participation.transition(state);
    const tenant = (await this.tenants.find(t.masterId))!;
    const map = new Map(tenant.tenantUserRolesMap);
    map.set(
      record.email,
      (map.get(record.email) ?? []).map(m =>
        m.role === record.role
          ? new TenantUserRole({
              email: record.email,
              role: m.role,
              state: participation.state,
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
