import { PeopleService } from '../services/people.service';
import type {
  Envelope,
  PersonView,
  ProfileView,
  RegistrationResult,
} from '../dto/people.dto';
import { RoleUsers, TokenData } from '@/modules/@shared/type/sharedTypes';

export type AuthenticatedPerson = { token: TokenData; personId: string };
/** Resolves session authority server-side; no tenant/role from request data is trusted. */
export interface PeopleIdentityFacade {
  resolveAuthenticatedPerson(accessToken: string): Promise<AuthenticatedPerson>;
}
export class ExistingPeopleIdentityFacade implements PeopleIdentityFacade {
  constructor(
    private readonly people: {
      resolveAuthenticatedPerson(accessToken: string): Promise<AuthenticatedPerson>;
    }
  ) {}
  resolveAuthenticatedPerson(accessToken: string): Promise<AuthenticatedPerson> {
    return this.people.resolveAuthenticatedPerson(accessToken);
  }
}

export type MembershipEligibility = {
  organizationId: string;
  personId: string;
  role: TokenData['role'];
  state: 'active' | 'inactive' | 'pending';
  eligible: boolean;
};
export type ParticipantReference = {
  personId: string;
  profileId: string;
  role: TokenData['role'];
  state: string;
};
export type DisplayReference = { id: string; displayName: string | null };
/** Target People read surface. The caller supplies only server-validated session authority. */
export interface PeopleReferencesFacade {
  membershipOptions(identity: { email: string }): Promise<MembershipEligibility[]>;
  participant(
    context: TokenData,
    profileId: string,
    role: TokenData['role']
  ): Promise<ParticipantReference>;
  /** Resolves the actor's profile without consulting a session or credential gateway. */
  ownParticipant(context: TokenData): Promise<ParticipantReference>;
  /** Minimal labels for relationships already authorized and filtered by an academic caller. */
  authorizedProfileDisplays(
    context: TokenData,
    role: TokenData['role'],
    profileIds: readonly string[]
  ): Promise<DisplayReference[]>;
  /** Minimal labels for creator person IDs from tenant-filtered, authorized events.
   * The caller owns event authorization; this is not a person-directory lookup.
   */
  authorizedEventCreatorDisplays(
    context: TokenData,
    personIds: readonly string[]
  ): Promise<DisplayReference[]>;
  displayReferences(
    context: TokenData,
    personIds: readonly string[]
  ): Promise<DisplayReference[]>;
}

/** Opaque capability retaining People-owned organization/membership candidates. */
declare const preparedMembership: unique symbol;
export type PreparedMembership = { readonly [preparedMembership]: true };
export interface OrganizationMembershipFacade {
  prepare(input: {
    email: string;
    role: import('@/modules/@shared/type/sharedTypes').RoleUsers;
    organizationId?: string;
    cnpj?: string;
  }): Promise<PreparedMembership>;
  publish(prepared: PreparedMembership): Promise<{ organizationId: string }>;
}

/** Trusted-context commands for neutral application coordination. */
export type PeopleMaintenanceFacade = Pick<
  PeopleService,
  | 'verifyContext'
  | 'resolveAuthenticatedPerson'
  | 'authorizeRegistration'
  | 'membershipContexts'
  | 'publishAssistedMembership'
  | 'assistedMembershipEligible'
  | 'requireManager'
  | 'authorizePerson'
  | 'registrationRequest'
  | 'replayRegistration'
  | 'register'
  | 'getPerson'
  | 'getProfile'
  | 'getMembership'
  | 'getMembershipRegistrationData'
  | 'list'
  | 'patchPerson'
  | 'patchProfile'
  | 'patchMembership'
  | 'completeOwnMaster'
  | 'deactivatePerson'
  | 'deactivateLegacyMembership'
  | 'credentialTarget'
  | 'renameIdentity'
>;
export type {
  RegistrationInput,
  RegistrationView,
  RegistrationResult,
  PersonRegistrationData,
  PersonInput,
  ProfileInput,
  Envelope,
} from '../dto/people.dto';
export { registrationPath } from '../dto/people.dto';
export {
  validateRegistration,
  validatePerson,
  PeopleError,
} from '../services/people.service';

/** HTTP-facing application entry. Session authority is resolved by the neutral coordinator. */
type ContextCommands = Pick<
  PeopleMaintenanceFacade,
  | 'getPerson'
  | 'getProfile'
  | 'getMembership'
  | 'getMembershipRegistrationData'
  | 'list'
  | 'patchProfile'
  | 'patchMembership'
  | 'completeOwnMaster'
  | 'deactivatePerson'
  | 'deactivateLegacyMembership'
  | 'resolveAuthenticatedPerson'
>;
export type PeopleOperations = {
  [K in keyof ContextCommands]: ContextCommands[K] extends (
    context: TokenData,
    ...args: infer A
  ) => infer R
    ? (accessToken: string, ...args: A) => R
    : never;
} & {
  authenticate(raw: string): Promise<TokenData>;
  register(
    raw: string,
    value: unknown,
    key: unknown,
    route?: string
  ): Promise<RegistrationResult>;
  recoverRegistration(
    raw: string,
    value: unknown,
    key: unknown
  ): Promise<RegistrationResult>;
  patchPerson(
    raw: string,
    id: string,
    value: unknown,
    expectedVersion: unknown
  ): Promise<Envelope<PersonView>>;
  updateLegacyProfile(
    raw: string,
    role: TokenData['role'],
    id: string,
    person: Record<string, unknown>,
    profile: Record<string, unknown>,
    expectedVersion?: number
  ): Promise<ProfileView>;
  updateLegacyCredential(
    raw: string,
    value: unknown
  ): Promise<{ email: string; role: TokenData['role'] }>;
};

export type {
  PersonPreRegistration,
  PersonPreRegistrationInput,
} from '../gateway/assisted-registration-store.gateway';
import type {
  AssistedCommandResult,
  AssistedDetails,
  AssistedFirstAccessAttempt,
  AssistedProfileInput,
  AssistedListItem,
  AssistedReceiptResult,
  AssistedStateResult,
  AssistedRole,
  PersonPreRegistration,
} from '../gateway/assisted-registration-store.gateway';

export interface AssistedRegistrationReservations {
  assertOrdinaryRegistrationAvailable(
    organizationId: string,
    role: AssistedRole,
    email: string
  ): void;
  assertIdentityRenameAvailable(
    nextEmail: string,
    contexts: readonly { organizationId: string; role: RoleUsers }[]
  ): void;
}

export type {
  AssistedFirstAccessAttempt,
  AssistedProfileInput,
  AssistedRole,
} from '../gateway/assisted-registration-store.gateway';

export interface AssistedFirstAccessProfiles {
  attempt(id: string): AssistedFirstAccessAttempt | undefined;
  openAttempt(attempt: AssistedFirstAccessAttempt, now: number): void;
  saveAttempt(attempt: AssistedFirstAccessAttempt): void;
  markActivated(
    attempt: AssistedFirstAccessAttempt,
    membership: { personId: string; membershipId: string },
    now: number
  ): void;
  boundProfile(
    attempt: AssistedFirstAccessAttempt,
    now: number
  ):
    | {
        id: string;
        organizationId: string;
        submitted: AssistedProfileInput;
      }
    | undefined;
}

export interface AssistedRegistrationOperations extends PersonPreRegistrationOperations {
  publish(access: string, value: unknown, key: string): Promise<AssistedCommandResult>;
  listProfiles(
    access: string,
    size: number,
    cursor?: string,
    email?: string
  ): Promise<{
    data: AssistedListItem[];
    meta: { next: string | null };
  }>;
  getProfile(access: string, id: string): Promise<AssistedDetails>;
  updateProfile(
    access: string,
    id: string,
    version: number,
    value: unknown
  ): Promise<AssistedStateResult>;
  reissue(
    access: string,
    id: string,
    version: number,
    value: unknown,
    key: string
  ): Promise<AssistedCommandResult>;
  recover(access: string, key: string): Promise<AssistedReceiptResult>;
  handover(access: string, id: string, version: number, value: unknown): Promise<void>;
}

export interface PersonPreRegistrationOperations {
  list(
    access: string,
    size: number,
    cursor?: string
  ): Promise<{
    data: PersonPreRegistration[];
    page: { next: string | null };
  }>;
  create(access: string, value: unknown, key: string): Promise<PersonPreRegistration>;
  get(access: string, id: string): Promise<PersonPreRegistration>;
  replace(
    access: string,
    id: string,
    value: unknown,
    version: number
  ): Promise<PersonPreRegistration>;
}
