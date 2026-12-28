import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import { AssistedRegistrationApi } from './assisted-registration-api.service';
import type { AssistedRegistrationInput, RegistrationPreparation } from './dto/assisted-registration.dto';

describe('AssistedRegistrationApi', () => {
  const base = 'https://school.example.test/api/v1/people';
  const preparation: RegistrationPreparation = {
    id: 'preparation-id',
    version: 3,
    expiresAt: '2027-01-01T12:00:00Z',
    state: 'draft',
    draft: { role: 'student', mode: 'complete', person: { name: { firstName: 'Ana' } } },
  };
  const input: AssistedRegistrationInput = {
    role: 'student',
    email: 'ana@example.test',
    person: {
      name: { firstName: 'Ana', lastName: 'Silva' },
      birthday: '2010-05-10',
      address: { street: 'Rua Escola', avenue: 'Centro', city: 'São Paulo', zip: '01001000', number: 12, state: 'SP' },
    },
    profile: { paymentYear: 2027 },
    preparation: { id: preparation.id, version: preparation.version },
  };
  let api: AssistedRegistrationApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()), provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: 'https://school.example.test' },
      ],
    });
    api = TestBed.inject(AssistedRegistrationApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('uses separate opaque cursors and sends a normalized local filter only to the profiles list', () => {
    api.listPreparations('draft/+').subscribe();
    api.listProfiles('profiles+=', ' ANA@example.test ').subscribe();
    const drafts = http.expectOne(({ url }) => url === base + '/pre-registrations');
    expect(drafts.request.params.get('page[after]')).toBe('draft/+');
    expect(drafts.request.params.has('email')).toBeFalse();
    drafts.flush({ data: [], page: { next: null } });
    const profiles = http.expectOne(({ url }) => url === base + '/assisted-registrations');
    expect(profiles.request.params.get('page[after]')).toBe('profiles+=');
    expect(profiles.request.params.get('email')).toBe('ana@example.test');
    profiles.flush({ data: [], meta: { next: null } });
  });

  it('writes an incomplete preparation and edits it using the authorized version', () => {
    api.createPreparation(preparation.draft, 'synthetic-prepare-key').subscribe();
    const create = http.expectOne({ method: 'POST', url: base + '/pre-registrations' });
    expect(create.request.body).toEqual(preparation.draft);
    expect(create.request.headers.get('Idempotency-Key')).toBe('synthetic-prepare-key');
    create.flush(preparation, { status: 201, statusText: 'Created' });

    api.updatePreparation(preparation, { ...preparation.draft, email: input.email }).subscribe();
    const replace = http.expectOne({ method: 'PUT', url: base + '/pre-registrations/' + preparation.id });
    expect(replace.request.headers.get('If-Match')).toBe('"3"');
    expect(replace.request.body.email).toBe(input.email);
    replace.flush({ ...preparation, version: 4 });
  });

  it('sends current complete data and the original preparation reference and consults receipts by GET', () => {
    const key = 'synthetic-publish-key';
    api.publish(input, key).subscribe((response) => expect(response.status).toBe(201));
    const publish = http.expectOne({ method: 'POST', url: base + '/assisted-registrations' });
    expect(publish.request.headers.get('Idempotency-Key')).toBe(key);
    expect(publish.request.body).toEqual(input);
    const state = { id: 'profile-id', role: 'student', status: 'awaiting-first-access' };
    publish.flush({ data: { state, temporaryPassword: 'synthetic', expiresAt: preparation.expiresAt },
      meta: { version: 1 } }, { status: 201, statusText: 'Created' });

    api.getReceipt(key).subscribe();
    const receipt = http.expectOne({ method: 'GET', url: base + '/assisted-registrations/receipt' });
    expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
    expect(receipt.request.body).toBeNull();
    receipt.flush({ data: { operation: 'create', originalStatus: 201, original: { data: state, meta: { version: 1 } } } });
  });
});
