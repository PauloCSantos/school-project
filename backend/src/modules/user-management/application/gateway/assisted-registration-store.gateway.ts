import type { RoleUsers } from '@/modules/@shared/type/sharedTypes';
import type {
  Envelope,
  PersonInput,
  ProfileInput,
  StoredPersonData,
} from '../dto/people.dto';

export type PersonPreRegistrationInput = {
  email?: string;
  role?: Exclude<RoleUsers, 'master'>;
  mode?: 'partial' | 'complete';
  person?: StoredPersonData;
  profile?: Omit<ProfileInput, 'cnpj'>;
};

export type PersonPreRegistration = {
  id: string;
  version: number;
  expiresAt: string;
  state: 'draft';
  draft: PersonPreRegistrationInput;
};

export type PreparationOrigin = {
  personId: string;
  organizationId: string;
  role: 'master' | 'administrator';
};

export type StoredPreparation = {
  origin: PreparationOrigin;
  current: PersonPreRegistration;
  creationKey: string;
  original: PersonPreRegistration;
};

export type AssistedRole = NonNullable<PersonPreRegistrationInput['role']>;
export type AssistedProfileInput = {
  email: string;
  role: AssistedRole;
  person: PersonInput;
  profile: Omit<ProfileInput, 'cnpj'>;
};
export type AssistedStatus = 'awaiting-first-access' | 'inactive' | 'activated';
export type AssistedState = { id: string; role: AssistedRole; status: AssistedStatus };
export type AssistedStateResult = Envelope<AssistedState>;
export type AssistedIssuanceResult = Envelope<{
  state: AssistedState;
  temporaryPassword: string;
  expiresAt: string;
}>;
export type AssistedReceiptResult = {
  data: {
    operation: 'create' | 'reissue';
    originalStatus: 201;
    original: AssistedStateResult;
  };
};
export type AssistedListItem = {
  state: AssistedState;
  name: PersonInput['name'];
  email: string;
  version: number;
};
export type AssistedDetails = Envelope<{
  state: AssistedState;
  submitted: AssistedProfileInput;
}>;
export type AssistedCommandResult =
  | { status: 200; body: AssistedStateResult }
  | { status: 201; body: AssistedIssuanceResult };
export type AssistedProfile = {
  id: string;
  organizationId: string;
  submitted: AssistedProfileInput;
  version: number;
  status: AssistedStatus;
  issuance: {
    hash: string;
    expiresAt: string;
    version: number;
    attemptId: string | null;
  } | null;
  history: { status: AssistedStatus; at: string; reason: string }[];
  activatedMembership?: { personId: string; membershipId: string };
};
export type AssistedReceipt = {
  origin: PreparationOrigin;
  key: string;
  digest: string;
  operation: 'create' | 'reissue';
  expiresAt: number;
  result: AssistedStateResult;
};

export type AssistedAttemptBinding = {
  registrationId: string;
  version: number;
  issuanceHash: string;
};
export type AssistedReview = {
  proofHash: string;
  expiresAt: number;
  credential: string | null;
  submittedDigest: string;
};
export type AssistedFirstAccessAttempt = {
  id: string;
  proofHash: string;
  expiresAt: number;
  binding?: AssistedAttemptBinding;
  review?: AssistedReview;
  result?: {
    key: string;
    digest: string;
    membershipId: string;
    organizationId: string;
    email: string;
    role: AssistedRole;
    credential: string;
  };
};

export interface AssistedRegistrationStore {
  attempt(id: string): AssistedFirstAccessAttempt | undefined;
  saveAttempt(attempt: AssistedFirstAccessAttempt): void;
  purgeAttempts(now: number): void;
  profile(id: string): AssistedProfile | undefined;
  profiles(): AssistedProfile[];
  saveProfile(profile: AssistedProfile): void;
  receipt(origin: PreparationOrigin, key: string): AssistedReceipt | undefined;
  saveReceipt(receipt: AssistedReceipt, now: number): void;
  preparation(id: string): StoredPreparation | undefined;
  preparations(): StoredPreparation[];
  savePreparation(preparation: StoredPreparation): void;
  removePreparation(id: string): void;
}
