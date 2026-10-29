import { InstitutionalMembership } from '../../domain/entity/institutional-membership.entity';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import type { DisplayReference } from '../public';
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
import { UserMapperProps } from '../mapper/user.mapper';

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
  Envelope,
} from '../dto/people.dto';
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
      (s.currency !== undefined && !['BRL', 'EUR', 'USD'].includes(String(s.currency)))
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
    !['partial', 'complete'].includes(String(p.mode)) ||
    !roles.filter(r => r !== 'master').includes(p.role as RoleUsers)
  )
    fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Modo ou papel inválido.');
  const c = object(p.credential, ['email', 'initialPassword'], ['email']);
  if (
    !emailValid(c.email) ||
    (c.initialPassword !== undefined &&
      (typeof c.initialPassword !== 'string' ||
        c.initialPassword.length < 8 ||
        c.initialPassword.length > 128))
  )
    fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Credencial inválida.');
  if (p.mode === 'partial') {
    if (p.person !== undefined || p.profile !== undefined)
      fail(
        ErrorKindEnum.BAD_REQUEST,
        'BAD_REQUEST',
        'Cadastro parcial aceita somente credencial e papel.'
      );
  } else {
    validatePerson(p.person);
    validateProfile(p.profile, p.role as RoleUsers);
  }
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
  private identity(email: string): string {
    const key = normalize(email);
    const person = this.store.allPeople().find(p => normalize(p.email) === key);
    if (person) {
      this.store.saveIdentity(key, person.id);
      return person.id;
    }
    if (!this.store.identity(key)) this.store.saveIdentity(key, randomUUID());
    return this.store.identity(key)!;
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
  private manager(token: TokenData) {
    if (!['master', 'administrator'].includes(token.role))
      fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação reservada à gestão.');
  }
  private async members(token: TokenData): Promise<MembershipRecord[]> {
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
  private async authorizePerson(id: string, token: TokenData) {
    if (
      !(await this.members(token)).some(m => m.personId === id && this.visible(m, token))
    )
      fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    // A manager with administrator authority cannot mutate the master's shared identity.
    if (
      token.role === 'administrator' &&
      (await this.members(token)).some(m => m.personId === id && m.role === 'master')
    )
      fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Cadastro master protegido.');
  }
  private personView(id: string): PersonView {
    const p = this.store.person(id);
    if (!p)
      return fail(
        ErrorKindEnum.NOT_FOUND,
        'NOT_FOUND',
        'Pessoa completa não encontrada.'
      );
    return {
      ...structuredClone(p),
      birthday: new Date(p.birthday).toISOString().slice(0, 10),
      state: 'active',
      version: this.version('person:' + id, p),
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
    token: TokenData,
    value: unknown,
    key: unknown,
    existing: boolean
  ): Promise<{ created: boolean; result: Envelope<RegistrationView> }> {
    validateRegistration(value);
    if (typeof key !== 'string' || key.length < 16 || key.length > 128)
      fail(
        ErrorKindEnum.BAD_REQUEST,
        'BAD_REQUEST',
        'Idempotency-Key obrigatório (16–128 caracteres).'
      );
    return this.unitOfWork.write(async () => {
      await this.verifyContext(token);
      this.manager(token);
      const input = structuredClone(value);
      input.credential.email = normalize(input.credential.email);
      const replayKey =
        token.masterId + ':' + token.email + ':' + token.role + ':registration:' + key;
      const digest = createHmac('sha256', this.replaySecret)
        .update(canonical(input))
        .digest('hex');
      for (const [k, replay] of this.store.allReplays())
        if (replay.expiresAt <= Date.now()) this.store.removeReplay(k);
      const replay = this.store.replay(replayKey);
      if (replay) {
        if (replay.digest !== digest)
          fail(
            ErrorKindEnum.CONFLICT,
            'IDEMPOTENCY_CONFLICT',
            'Chave já utilizada com outro conteúdo.'
          );
        await this.authorizePerson(replay.result.data.personId, token);
        return { created: false, result: structuredClone(replay.result) };
      }
      const email = input.credential.email;
      if (existing && input.credential.initialPassword !== undefined)
        fail(
          ErrorKindEnum.VALIDATION,
          'EXISTING_CREDENTIAL_PASSWORD',
          'Credencial existente: remova a senha inicial.'
        );
      if (!existing && input.credential.initialPassword === undefined)
        fail(
          ErrorKindEnum.VALIDATION,
          'INITIAL_PASSWORD_REQUIRED',
          'Informe a senha inicial para uma nova credencial.'
        );
      const members = await this.members(token);
      const personId = this.identity(email);
      if (
        token.role === 'administrator' &&
        members.some(m => m.personId === personId && m.role === 'master')
      )
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Cadastro master protegido.');
      let membership = members.find(
        m => m.personId === personId && m.role === input.role
      );
      const existed = Boolean(membership);
      const participation = InstitutionalMembership.registration(
        {
          id: membership?.id ?? randomUUID(),
          personId,
          organizationId: token.masterId,
          role: input.role,
        },
        membership?.state as States | undefined
      );
      const currentPerson = this.store.person(personId);
      const profileKey = token.masterId + ':' + personId + ':' + input.role;
      let profile =
        this.store.profile(
          input.role,
          token.masterId,
          this.store.profileIdentity(profileKey) ?? ''
        ) ??
        this.store
          .allProfiles(input.role, token.masterId)
          .find(p => p.userId === personId);
      if (profile) this.store.saveProfileIdentity(profileKey, profile.id);
      if (input.mode === 'complete') {
        const candidatePerson = this.inputPerson(input.person!, personId, email);
        if (currentPerson) UserBase.assertSharedData(currentPerson, candidatePerson);
        const candidateProfile = this.nativeProfile(
          input.profile!,
          profile?.id ?? randomUUID(),
          personId
        );
        this.validateNativeProfile(input.role, candidateProfile);
        if (profile)
          participation.assertProfileData(
            canonical(candidateProfile) === canonical(profile)
          );
        participation.complete(candidateProfile, input.role);
        if (!currentPerson) this.store.savePerson(personId, candidatePerson);
        profile = candidateProfile;
        this.store.saveProfile(input.role, token.masterId, profile.id, profile);
        this.store.saveProfileIdentity(profileKey, profile.id);
      }
      const tenant = (await this.tenants.find(token.masterId))!;
      const roleMap = new Map(tenant.tenantUserRolesMap);
      const associations = roleMap.get(email) ?? [];
      const state = participation.state;
      // Persist the participation's identity before projecting the role into the legacy organization map.
      if (!membership) {
        membership = {
          id: participation.identity.id,
          organizationId: token.masterId,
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
      this.store.saveReplay(replayKey, {
        digest,
        result: structuredClone(result),
        expiresAt: Date.now() + 86400000,
      });
      return { created: !existed, result };
    });
  }
  async getPerson(token: TokenData, id: string) {
    const t = await this.verifyContext(token);
    await this.authorizePerson(id, t);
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
    else if (kind === 'people')
      data = [...new Set(members.map(m => m.personId))]
        .filter(id => Boolean(this.store.person(id)))
        .map(id => this.personView(id));
    else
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
  async renameIdentity(id: string, previousEmail: string, nextEmail: string) {
    const email = normalize(nextEmail);
    if (email === normalize(previousEmail)) return;
    if (
      Boolean(this.store.identity(email)) ||
      this.store.allPeople().some(p => normalize(p.email) === email)
    )
      fail(ErrorKindEnum.CONFLICT, 'EMAIL_CONFLICT', 'E-mail já utilizado.');
    this.store.removeIdentity(normalize(previousEmail));
    this.store.saveIdentity(email, id);
    const person = this.store.person(id);
    if (person) this.store.savePerson(id, { ...person, email });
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
  async credentialTarget(token: TokenData, email: string) {
    const members = (await this.members(token)).filter(m => normalize(m.email) === email);
    if (!members.length)
      return fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
    if (token.role === 'administrator' && members.some(m => m.role === 'master'))
      fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Cadastro master protegido.');
    if (
      !['master', 'administrator'].includes(token.role) &&
      normalize(token.email) !== email
    )
      fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não autorizada.');
    return members;
  }
  async deactivateLegacyMembership(token: TokenData, emailValue: string, role?: unknown) {
    if (!emailValid(emailValue))
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'E-mail inválido.');
    return this.unitOfWork.write(async () => {
      await this.verifyContext(token);
      this.manager(token);
      const members = await this.credentialTarget(token, normalize(emailValue));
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
      await this.authorizePerson(id, t);
      const current = this.personView(id);
      this.checkVersion(expectedVersion, current.version);
      const native = this.store.person(id)!;
      const next = { ...native };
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
      // Rehydration validates the candidate but cannot recover the original name parts.
      // Persist the validated snapshot so unrelated or explicit name fields remain exact.
      UserMapper.toInstance({ ...next, birthday: new Date(next.birthday.getTime()) });
      this.store.savePerson(id, next);
      const person = this.personView(id);
      return this.envelope(person, person.version);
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
      const { data: current } = await this.getProfile(token, role, id);
      this.checkVersion(expectedVersion, current.version);
      if (t.role === 'administrator' && role === 'master')
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Cadastro master protegido.');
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
      const candidate = this.inputPerson(
        {
          name: input.name,
          address: input.address,
          birthday: input.birthday,
        } as PersonInput,
        member.personId,
        normalize(token.email)
      );
      const current = this.store.person(member.personId);
      if (current) UserBase.assertSharedData(current, candidate);
      const profile = this.nativeProfile(
        { cnpj: tenant.cnpj },
        randomUUID(),
        member.personId
      );
      this.validateNativeProfile(RoleUsersEnum.MASTER, profile);
      this.store.savePerson(member.personId, current ?? candidate);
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
      this.manager(token);
      await this.authorizePerson(id, token);
      const current = this.personView(id);
      this.checkVersion(expectedVersion, current.version);
      const members = (await this.members(token)).filter(m => m.personId === id);
      if (members.some(m => m.role === 'master'))
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Vínculo master protegido.');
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
      !['pending', 'inactive'].includes(String(patch.state)) ||
      !text(patch.reason, 500)
    )
      fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Estado ou motivo inválido.');
    return this.unitOfWork.write(async () => {
      const t = await this.verifyContext(token);
      this.manager(t);
      const record = (await this.members(t)).find(m => m.id === id);
      if (!record) fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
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
