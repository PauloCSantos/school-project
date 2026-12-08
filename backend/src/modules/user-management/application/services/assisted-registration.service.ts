import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type {
  AssistedCommandResult,
  AssistedDetails,
  AssistedFirstAccessAttempt,
  AssistedReceiptResult,
  AssistedProfile,
  AssistedProfileInput,
  AssistedReceipt,
  AssistedRegistrationStore,
  AssistedRole,
  AssistedStateResult,
  PersonPreRegistration,
  PersonPreRegistrationInput,
  PreparationOrigin,
  StoredPreparation,
} from '../gateway/assisted-registration-store.gateway';
import type {
  AssistedRegistrationOperations,
  AssistedFirstAccessProfiles,
  AssistedRegistrationReservations,
  PeopleMaintenanceFacade,
} from '../public';
import { PeopleError, validateProfile, validateRegistration } from './people.service';

const defaultPreparationLifetimeMs = 24 * 60 * 60 * 1000;
const receiptLifetimeMs = 24 * 60 * 60 * 1000;
const temporaryPasswordLifetimeMs = 24 * 60 * 60 * 1000;
const invalidPreparation = () =>
  new PeopleError(
    ErrorKindEnum.BAD_REQUEST,
    'BAD_REQUEST',
    'Dados do rascunho inválidos.'
  );
const unavailable = () =>
  new PeopleError(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
const roles = ['administrator', 'teacher', 'student', 'worker'];

type Validator = (value: unknown) => boolean;
const text =
  (max: number): Validator =>
  value =>
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Array.from(value).length <= max;
const matches =
  (pattern: RegExp): Validator =>
  value =>
    typeof value === 'string' && pattern.test(value);

function checkedFields(value: unknown, fields: Record<string, Validator>) {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw invalidPreparation();
  const entries = Object.entries(value);
  if (
    entries.some(([name, field]) => !Object.hasOwn(fields, name) || !fields[name](field))
  )
    throw invalidPreparation();
  return value as Record<string, unknown>;
}

function preparationInput(value: unknown): PersonPreRegistrationInput {
  const input = checkedFields(value, {
    email: value => text(254)(value) && matches(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)(value),
    role: value => typeof value === 'string' && roles.includes(value),
    mode: value => value === 'partial' || value === 'complete',
    person: () => true,
    profile: () => true,
  });
  if (Object.hasOwn(input, 'person'))
    checkedFields(input.person, {
      name: value =>
        Boolean(
          checkedFields(value, {
            firstName: text(100),
            middleName: text(100),
            lastName: text(100),
          })
        ),
      birthday: value =>
        typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value,
      address: value =>
        Boolean(
          checkedFields(value, {
            street: text(160),
            avenue: text(160),
            city: text(120),
            zip: matches(/^\d{8}$/),
            state: matches(/^[A-Z]{2}$/),
            number: value =>
              typeof value === 'number' && Number.isInteger(value) && value >= 0,
          })
        ),
    });
  if (Object.hasOwn(input, 'profile')) {
    if (input.mode !== 'complete' || !input.role) throw invalidPreparation();
    const profile = input.profile;
    if (profile === null || typeof profile !== 'object' || Array.isArray(profile))
      throw invalidPreparation();
    if (Object.keys(profile).length)
      validateProfile(profile, input.role as TokenData['role'], true);
  }
  const draft = input as PersonPreRegistrationInput;
  return draft.email ? { ...draft, email: draft.email.toLowerCase() } : draft;
}

function canonicalInput(value: object): string {
  return JSON.stringify(value, (_key, field: unknown) => {
    if (field && typeof field === 'object' && !Array.isArray(field))
      return Object.fromEntries(
        Object.entries(field).sort(([first], [second]) => first.localeCompare(second))
      );
    return field;
  });
}

type AssistedPublication = AssistedProfileInput & {
  preparation?: { id: string; version: number };
};

function publicationInput(value: unknown): AssistedPublication {
  const input = checkedFields(value, {
    email: () => true,
    role: () => true,
    person: () => true,
    profile: () => true,
    preparation: () => true,
  });
  const registration: unknown = {
    mode: 'complete',
    credential: { email: input.email },
    role: input.role,
    person: input.person,
    profile: input.profile,
  };
  validateRegistration(registration);
  if (registration.mode !== 'complete') throw invalidPreparation();
  const submitted: AssistedProfileInput = {
    email: registration.credential.email.toLowerCase(),
    role: registration.role,
    person: registration.person,
    profile: registration.profile,
  };
  if (!Object.hasOwn(input, 'preparation')) return submitted;
  const reference = checkedFields(input.preparation, {
    id: matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
    version: value =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0,
  });
  if (typeof reference.id !== 'string' || typeof reference.version !== 'number')
    throw invalidPreparation();
  return { ...submitted, preparation: { id: reference.id, version: reference.version } };
}

function commandDigest(input: object): string {
  return createHash('sha256').update(canonicalInput(input)).digest('base64url');
}

function sameOrigin(origin: PreparationOrigin, other: PreparationOrigin): boolean {
  return (
    origin.personId === other.personId &&
    origin.organizationId === other.organizationId &&
    origin.role === other.role
  );
}

export class AssistedRegistrationService
  implements
    AssistedRegistrationOperations,
    AssistedRegistrationReservations,
    AssistedFirstAccessProfiles
{
  constructor(
    private readonly store: AssistedRegistrationStore,
    private readonly unitOfWork: UnitOfWork,
    private readonly authenticate: (access: string) => Promise<TokenData>,
    private readonly activePersonId: (context: TokenData) => Promise<string>,
    private readonly memberships: Pick<
      PeopleMaintenanceFacade,
      'authorizeRegistration' | 'membershipContexts'
    >,
    private readonly clock: () => Date = () => new Date()
  ) {}

  private async origin(access: string, hidden = false): Promise<PreparationOrigin> {
    return this.originFor(await this.authenticate(access), hidden);
  }

  private async originFor(
    session: TokenData,
    hidden = false
  ): Promise<PreparationOrigin> {
    if (session.role !== 'administrator' && session.role !== 'master') {
      if (hidden) throw unavailable();
      throw new PeopleError(
        ErrorKindEnum.FORBIDDEN,
        'FORBIDDEN',
        'Ação reservada à gestão.'
      );
    }
    return {
      personId: await this.activePersonId(session),
      organizationId: session.masterId,
      role: session.role,
    };
  }

  private visible(
    preparation: StoredPreparation,
    origin: PreparationOrigin,
    now: number
  ) {
    return (
      Date.parse(preparation.current.expiresAt) > now &&
      sameOrigin(origin, preparation.origin)
    );
  }

  private owned(id: string, origin: PreparationOrigin) {
    const preparation = this.store.preparation(id);
    if (!preparation || !this.visible(preparation, origin, this.clock().getTime()))
      throw unavailable();
    return preparation;
  }

  private profileFor(organizationId: string, role: AssistedRole, email: string) {
    return this.store
      .profiles()
      .find(
        profile =>
          profile.organizationId === organizationId &&
          profile.submitted.role === role &&
          profile.submitted.email === email
      );
  }

  private registrationConflict() {
    return new PeopleError(
      ErrorKindEnum.CONFLICT,
      'REGISTRATION_CONFLICT',
      'Já existe um cadastro para este e-mail e papel.'
    );
  }

  assertOrdinaryRegistrationAvailable(
    organizationId: string,
    role: AssistedRole,
    email: string
  ): void {
    const profile = this.profileFor(organizationId, role, email);
    if (profile && profile.status !== 'activated') throw this.registrationConflict();
  }

  assertIdentityRenameAvailable(
    nextEmail: string,
    contexts: readonly { organizationId: string; role: TokenData['role'] }[]
  ): void {
    if (
      contexts.some(
        context =>
          context.role !== 'master' &&
          this.profileFor(context.organizationId, context.role, nextEmail)
      )
    )
      throw new PeopleError(
        ErrorKindEnum.CONFLICT,
        'EMAIL_CONFLICT',
        'E-mail já utilizado.'
      );
  }

  private state(profile: AssistedProfile): AssistedStateResult {
    return {
      data: { id: profile.id, role: profile.submitted.role, status: profile.status },
      meta: { version: profile.version },
    };
  }

  private async localMembership(session: TokenData, email: string): Promise<boolean> {
    try {
      return await this.memberships.authorizeRegistration(session, email);
    } catch (error) {
      if (error instanceof PeopleError && error.kind === ErrorKindEnum.FORBIDDEN)
        throw unavailable();
      throw error;
    }
  }

  private async visibleProfile(
    id: string,
    origin: PreparationOrigin,
    session: TokenData
  ) {
    const profile = this.store.profile(id);
    if (!profile || profile.organizationId !== origin.organizationId) throw unavailable();
    await this.localMembership(session, profile.submitted.email);
    return profile;
  }

  private retainedReceipt(
    origin: PreparationOrigin,
    key: string,
    now: number
  ): AssistedReceipt | undefined {
    const receipt = this.store.receipt(origin, key);
    return receipt && receipt.expiresAt > now ? receipt : undefined;
  }

  private async replay(
    receipt: AssistedReceipt,
    digest: string,
    origin: PreparationOrigin,
    session: TokenData
  ): Promise<AssistedCommandResult> {
    await this.visibleProfile(receipt.result.data.id, origin, session);
    if (receipt.digest !== digest)
      throw new PeopleError(
        ErrorKindEnum.CONFLICT,
        'IDEMPOTENCY_KEY_REUSED',
        'Chave já utilizada com outro conteúdo.'
      );
    return { status: 200, body: receipt.result };
  }

  private issue(profile: AssistedProfile, now: number) {
    const temporaryPassword = randomBytes(24).toString('base64url');
    const expiresAt = new Date(now + temporaryPasswordLifetimeMs).toISOString();
    profile.issuance = {
      hash: createHash('sha256').update(temporaryPassword).digest('base64url'),
      expiresAt,
      version: profile.version,
      attemptId: null,
    };
    const state = this.state(profile);
    return {
      data: { state: state.data, temporaryPassword, expiresAt },
      meta: state.meta,
    };
  }

  publish(access: string, value: unknown, key: string): Promise<AssistedCommandResult> {
    return this.unitOfWork.write(async () => {
      const session = await this.authenticate(access);
      const origin = await this.originFor(session);
      const input = publicationInput(value);
      const digest = commandDigest({ operation: 'create', input });
      const now = this.clock().getTime();
      const receipt = this.retainedReceipt(origin, key, now);
      if (receipt) return this.replay(receipt, digest, origin, session);

      const { preparation, ...submitted } = input;
      if (
        preparation &&
        this.owned(preparation.id, origin).current.version !== preparation.version
      )
        throw new PeopleError(
          ErrorKindEnum.CONFLICT,
          'VERSION_CONFLICT',
          'O registro foi alterado. Confira antes de retomar.'
        );

      const existing = this.profileFor(
        origin.organizationId,
        submitted.role,
        submitted.email
      );
      if (existing) {
        await this.localMembership(session, existing.submitted.email);
        if (canonicalInput(existing.submitted) !== canonicalInput(submitted))
          throw this.registrationConflict();
        return { status: 200, body: this.state(existing) };
      }
      if (await this.localMembership(session, submitted.email))
        throw new PeopleError(
          ErrorKindEnum.CONFLICT,
          'LOCAL_MEMBERSHIP_AVAILABLE',
          'Use o cadastro pelo vínculo local autorizado.'
        );
      const profile: AssistedProfile = {
        id: randomUUID(),
        organizationId: origin.organizationId,
        submitted,
        version: 1,
        status: 'awaiting-first-access',
        issuance: null,
        history: [],
      };
      const body = this.issue(profile, now);
      this.store.saveProfile(profile);
      this.store.saveReceipt(
        {
          origin,
          key,
          digest,
          operation: 'create',
          expiresAt: now + receiptLifetimeMs,
          result: this.state(profile),
        },
        now
      );
      if (preparation) this.store.removePreparation(preparation.id);
      return { status: 201, body };
    });
  }

  attempt(id: string) {
    return this.store.attempt(id);
  }

  openAttempt(attempt: AssistedFirstAccessAttempt, now: number): void {
    this.store.purgeAttempts(now);
    this.store.saveAttempt(attempt);
  }

  saveAttempt(attempt: AssistedFirstAccessAttempt): void {
    this.store.saveAttempt(attempt);
  }

  private activeIssuance(profile: AssistedProfile, now: number) {
    const issuance = profile.issuance;
    if (
      profile.status === 'awaiting-first-access' &&
      issuance &&
      issuance.version === profile.version &&
      Date.parse(issuance.expiresAt) > now
    )
      return issuance;
    return undefined;
  }

  handover(access: string, id: string, version: number, value: unknown): Promise<void> {
    return this.unitOfWork.write(async () => {
      const session = await this.authenticate(access);
      const origin = await this.originFor(session, true);
      const profile = await this.visibleProfile(id, origin, session);
      this.checkVersion(profile.version, version);
      const input = checkedFields(value, {
        confirmed: confirmed => confirmed === true,
        attemptId: matches(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        ),
      });
      if (input.confirmed !== true || typeof input.attemptId !== 'string')
        throw invalidPreparation();
      const now = this.clock().getTime();
      const issuance = this.activeIssuance(profile, now);
      const attempt = this.store.attempt(input.attemptId);
      if (!issuance || !attempt || attempt.expiresAt <= now) throw unavailable();
      if (
        issuance.attemptId === attempt.id &&
        attempt.binding?.registrationId === id &&
        attempt.binding.issuanceHash === issuance.hash
      )
        return;
      if (issuance.attemptId || attempt.binding)
        throw new PeopleError(
          ErrorKindEnum.CONFLICT,
          'HANDOVER_ALREADY_BOUND',
          'A tentativa ou a emissão já está vinculada.'
        );
      this.store.saveProfile({
        ...profile,
        issuance: { ...issuance, attemptId: attempt.id },
      });
      this.store.saveAttempt({
        ...attempt,
        binding: { registrationId: id, version, issuanceHash: issuance.hash },
      });
    });
  }

  boundProfile(attempt: AssistedFirstAccessAttempt, now: number) {
    if (!attempt.binding || attempt.expiresAt <= now) return undefined;
    const profile = this.store.profile(attempt.binding.registrationId);
    const issuance = profile && this.activeIssuance(profile, now);
    if (
      !profile ||
      !issuance ||
      issuance.attemptId !== attempt.id ||
      issuance.hash !== attempt.binding.issuanceHash ||
      profile.version !== attempt.binding.version
    )
      return undefined;
    return {
      id: profile.id,
      organizationId: profile.organizationId,
      submitted: profile.submitted,
    };
  }

  markActivated(
    attempt: AssistedFirstAccessAttempt,
    membership: { personId: string; membershipId: string },
    now: number
  ): void {
    const target = this.boundProfile(attempt, now);
    if (!target) throw unavailable();
    const profile = this.store.profile(target.id);
    if (!profile) throw unavailable();
    this.store.saveProfile({
      ...profile,
      status: 'activated',
      activatedMembership: {
        personId: membership.personId,
        membershipId: membership.membershipId,
      },
      issuance: null,
      version: profile.version + 1,
      history: [
        ...profile.history,
        {
          status: 'activated',
          at: new Date(now).toISOString(),
          reason: 'Confirmação do titular.',
        },
      ],
    });
  }

  private page<T>(
    records: T[],
    identify: (record: T) => string,
    scope: object,
    size: number,
    cursor?: string
  ) {
    const scopeHash = commandDigest(scope);
    let after = '';
    if (cursor !== undefined) {
      try {
        const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString());
        if (
          !decoded ||
          typeof decoded !== 'object' ||
          !('scope' in decoded) ||
          !('after' in decoded) ||
          decoded.scope !== scopeHash ||
          typeof decoded.after !== 'string'
        )
          throw invalidPreparation();
        after = decoded.after;
      } catch {
        throw new PeopleError(
          ErrorKindEnum.BAD_REQUEST,
          'BAD_REQUEST',
          'Cursor inválido.'
        );
      }
    }
    const available = records
      .filter(record => identify(record) > after)
      .sort((first, second) => identify(first).localeCompare(identify(second)));
    const data = available.slice(0, size);
    const next =
      available.length > size
        ? Buffer.from(
            JSON.stringify({ scope: scopeHash, after: identify(data[data.length - 1]) })
          ).toString('base64url')
        : null;
    return { data, page: { next } };
  }

  async list(access: string, size: number, cursor?: string) {
    return this.unitOfWork.read(async () => {
      const origin = await this.origin(access);
      const now = this.clock().getTime();
      const available = this.store
        .preparations()
        .filter(preparation => this.visible(preparation, origin, now))
        .map(preparation => preparation.current);
      return this.page(
        available,
        preparation => preparation.id,
        { origin },
        size,
        cursor
      );
    });
  }

  listProfiles(access: string, size: number, cursor?: string, requestedEmail?: string) {
    return this.unitOfWork.read(async () => {
      const session = await this.authenticate(access);
      const origin = await this.originFor(session);
      const email = requestedEmail?.toLowerCase();
      if (
        email !== undefined &&
        (!text(254)(email) || !matches(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)(email))
      )
        throw new PeopleError(
          ErrorKindEnum.BAD_REQUEST,
          'BAD_REQUEST',
          'E-mail inválido.'
        );
      const candidates = this.store
        .profiles()
        .filter(
          profile =>
            profile.organizationId === origin.organizationId &&
            profile.status !== 'activated' &&
            (email === undefined || profile.submitted.email === email)
        );
      const visible: AssistedProfile[] = [];
      for (const profile of candidates) {
        try {
          await this.localMembership(session, profile.submitted.email);
          visible.push(profile);
        } catch (error) {
          if (!(error instanceof PeopleError && error.kind === ErrorKindEnum.NOT_FOUND))
            throw error;
        }
      }
      const { data, page } = this.page(
        visible,
        profile => profile.id,
        { origin, email },
        size,
        cursor
      );
      return {
        data: data.map(profile => ({
          state: this.state(profile).data,
          name: profile.submitted.person.name,
          email: profile.submitted.email,
          version: profile.version,
        })),
        meta: page,
      };
    });
  }

  getProfile(access: string, id: string): Promise<AssistedDetails> {
    return this.unitOfWork.read(async () => {
      const session = await this.authenticate(access);
      const origin = await this.originFor(session, true);
      const profile = await this.visibleProfile(id, origin, session);
      const state = this.state(profile);
      return {
        data: { state: state.data, submitted: profile.submitted },
        meta: state.meta,
      };
    });
  }

  private checkVersion(current: number, expected: number): void {
    if (current !== expected)
      throw new PeopleError(
        ErrorKindEnum.CONFLICT,
        'VERSION_CONFLICT',
        'O registro foi alterado. Confira antes de retomar.'
      );
  }

  private invalidTransition(): never {
    throw new PeopleError(
      ErrorKindEnum.VALIDATION,
      'TRANSITION_NOT_ALLOWED',
      'Operação indisponível no estado atual.'
    );
  }

  private async checkAvailable(
    id: string,
    session: TokenData,
    submitted: AssistedProfileInput
  ): Promise<void> {
    await this.localMembership(session, submitted.email);
    const other = this.profileFor(session.masterId, submitted.role, submitted.email);
    if (other && other.id !== id) throw this.registrationConflict();
    const contexts = await this.memberships.membershipContexts(submitted.email);
    if (
      contexts.some(
        context =>
          context.organizationId === session.masterId && context.role === submitted.role
      )
    )
      throw this.registrationConflict();
  }

  updateProfile(
    access: string,
    id: string,
    version: number,
    value: unknown
  ): Promise<AssistedStateResult> {
    return this.unitOfWork.write(async () => {
      const session = await this.authenticate(access);
      const origin = await this.originFor(session, true);
      const current = await this.visibleProfile(id, origin, session);
      this.checkVersion(current.version, version);

      const input = checkedFields(value, {
        action: action =>
          action === 'edit' || action === 'inactivate' || action === 'reactivate',
        reason: text(500),
        submitted: () => true,
      });
      const next: AssistedProfile = {
        ...current,
        version: current.version + 1,
        issuance: null,
      };
      if (input.action === 'edit') {
        if (!Object.hasOwn(input, 'submitted') || Object.hasOwn(input, 'reason'))
          throw invalidPreparation();
        if (current.status !== 'awaiting-first-access') this.invalidTransition();
        const { preparation: _preparation, ...submitted } = publicationInput(
          input.submitted
        );
        await this.checkAvailable(id, session, submitted);
        if (canonicalInput(submitted) === canonicalInput(current.submitted))
          return this.state(current);
        next.submitted = submitted;
      } else {
        if (
          (input.action !== 'inactivate' && input.action !== 'reactivate') ||
          typeof input.reason !== 'string' ||
          Object.hasOwn(input, 'submitted')
        )
          throw invalidPreparation();
        const activating = input.action === 'reactivate';
        if (current.status !== (activating ? 'inactive' : 'awaiting-first-access'))
          this.invalidTransition();
        if (activating) await this.checkAvailable(id, session, current.submitted);
        next.status = activating ? 'awaiting-first-access' : 'inactive';
        next.history = [
          ...current.history,
          {
            status: next.status,
            at: this.clock().toISOString(),
            reason: input.reason.trim(),
          },
        ];
      }
      this.store.saveProfile(next);
      return this.state(next);
    });
  }

  reissue(
    access: string,
    id: string,
    version: number,
    value: unknown,
    key: string
  ): Promise<AssistedCommandResult> {
    return this.unitOfWork.write(async () => {
      const session = await this.authenticate(access);
      const origin = await this.originFor(session, true);
      const current = await this.visibleProfile(id, origin, session);
      const confirmation = checkedFields(value, {
        confirmed: confirmed => confirmed === true,
      });
      if (confirmation.confirmed !== true) throw invalidPreparation();
      const now = this.clock().getTime();
      const digest = commandDigest({ operation: 'reissue', id, version });
      const receipt = this.retainedReceipt(origin, key, now);
      if (receipt) return this.replay(receipt, digest, origin, session);
      this.checkVersion(current.version, version);
      if (current.status !== 'awaiting-first-access') this.invalidTransition();
      await this.checkAvailable(id, session, current.submitted);

      const next = { ...current, version: current.version + 1 };
      const body = this.issue(next, now);
      this.store.saveProfile(next);
      this.store.saveReceipt(
        {
          origin,
          key,
          digest,
          operation: 'reissue',
          expiresAt: now + receiptLifetimeMs,
          result: this.state(next),
        },
        now
      );
      return { status: 201, body };
    });
  }

  recover(access: string, key: string): Promise<AssistedReceiptResult> {
    return this.unitOfWork.read(async () => {
      const session = await this.authenticate(access);
      const origin = await this.originFor(session, true);
      const receipt = this.retainedReceipt(origin, key, this.clock().getTime());
      if (!receipt) throw unavailable();
      await this.visibleProfile(receipt.result.data.id, origin, session);
      return {
        data: {
          operation: receipt.operation,
          originalStatus: 201,
          original: receipt.result,
        },
      };
    });
  }

  async create(
    access: string,
    value: unknown,
    key: string
  ): Promise<PersonPreRegistration> {
    return this.unitOfWork.write(async () => {
      const origin = await this.origin(access);
      const draft = preparationInput(value);
      const now = this.clock().getTime();
      const preparations = this.store.preparations();
      const previous = preparations.find(
        preparation =>
          preparation.creationKey === key && this.visible(preparation, origin, now)
      );
      if (previous) {
        if (canonicalInput(previous.original.draft) !== canonicalInput(draft))
          throw new PeopleError(
            ErrorKindEnum.CONFLICT,
            'IDEMPOTENCY_KEY_REUSED',
            'Chave já utilizada com outro conteúdo.'
          );
        return previous.original;
      }
      for (const preparation of preparations)
        if (Date.parse(preparation.current.expiresAt) <= now)
          this.store.removePreparation(preparation.current.id);
      const current: PersonPreRegistration = {
        id: randomUUID(),
        version: 1,
        expiresAt: new Date(now + defaultPreparationLifetimeMs).toISOString(),
        state: 'draft',
        draft,
      };
      this.store.savePreparation({
        origin,
        creationKey: key,
        current,
        original: current,
      });
      return current;
    });
  }

  async get(access: string, id: string): Promise<PersonPreRegistration> {
    return this.unitOfWork.read(
      async () => this.owned(id, await this.origin(access, true)).current
    );
  }

  async replace(
    access: string,
    id: string,
    value: unknown,
    version: number
  ): Promise<PersonPreRegistration> {
    return this.unitOfWork.write(async () => {
      const previous = this.owned(id, await this.origin(access, true));
      if (previous.current.version !== version)
        throw new PeopleError(
          ErrorKindEnum.CONFLICT,
          'VERSION_CONFLICT',
          'O registro foi alterado. Confira antes de retomar.'
        );
      const current = {
        ...previous.current,
        version: version + 1,
        draft: preparationInput(value),
      };
      this.store.savePreparation({ ...previous, current });
      return current;
    });
  }
}
