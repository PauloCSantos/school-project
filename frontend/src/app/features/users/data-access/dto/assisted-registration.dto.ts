import type { Envelope, PersonInput, ProfileByRole, StoredPersonData } from './people.dto';

export type AssistedRole = keyof ProfileByRole;

export type PreparationDraft = {
  email?: string;
  role?: AssistedRole;
  mode?: 'partial' | 'complete';
  person?: StoredPersonData;
  profile?: Partial<ProfileByRole['teacher'] & ProfileByRole['student']>;
};

export type RegistrationPreparation = {
  id: string;
  version: number;
  expiresAt: string;
  state: 'draft';
  draft: PreparationDraft;
};

export type AssistedRegistrationInput = {
  [R in AssistedRole]: {
    role: R;
    email: string;
    person: PersonInput;
    profile: ProfileByRole[R];
    preparation?: Pick<RegistrationPreparation, 'id' | 'version'>;
  };
}[AssistedRole];

export type AssistedRegistrationState = {
  id: string;
  role: AssistedRole;
  status: 'awaiting-first-access' | 'inactive' | 'activated';
};

export type AssistedRegistrationListItem = {
  state: AssistedRegistrationState;
  name: PersonInput['name'];
  email: string;
  version: number;
};

export type AssistedRegistrationDetails = Envelope<{
  state: AssistedRegistrationState;
  submitted: AssistedRegistrationInput;
}>;

export type AssistedRegistrationIssuance = {
  state: AssistedRegistrationState;
  temporaryPassword: string;
  expiresAt: string;
};

export type AssistedRegistrationResult = Envelope<AssistedRegistrationState | AssistedRegistrationIssuance>;

export type AssistedRegistrationReceipt = {
  data: {
    operation: 'create' | 'reissue';
    originalStatus: 200 | 201;
    original: Envelope<AssistedRegistrationState>;
  };
};

export type AssistedRegistrationUpdate =
  | { action: 'edit'; submitted: AssistedRegistrationInput }
  | { action: 'inactivate' | 'reactivate'; reason: string };
