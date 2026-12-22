import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { API_BASE_URL } from '../tokens/api-base-url.token';
import { AcademicOperationReceipts } from './academic-operation-receipts.service';

describe('Academic operation receipts', () => {
  const base = 'https://school.test/api/v1';
  const id = '46a3ecc5-b293-4379-96b1-d8972e55af3c';
  let service: AcademicOperationReceipts;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: 'https://school.test' },
      ],
    });
    service = TestBed.inject(AcademicOperationReceipts);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('consults the same command after a lost response without resending its body', () => {
    const command = service.command('PUT', 'academic/shifts/' + id);
    service.send(command, { name: 'Diurno' }, 3).subscribe({ error: () => undefined });
    const write = http.expectOne(base + '/academic/shifts/' + id);
    expect(write.request.headers.get('If-Match')).toBe('"3"');
    expect(write.request.headers.get('Idempotency-Key')).toBe(command.key);
    write.error(new ProgressEvent('error'));

    service.lookup(command).subscribe({ error: () => undefined });
    const lookup = http.expectOne((request) => request.url === base + '/operation-receipts');
    expect(lookup.request.method).toBe('GET');
    expect(lookup.request.headers.get('Idempotency-Key')).toBe(command.key);
    expect(lookup.request.params.get('method')).toBe('PUT');
    expect(lookup.request.params.get('path')).toBe('/api/v1/academic/shifts/' + id);
    expect(lookup.request.body).toBeNull();
    lookup.flush({}, { status: 409, statusText: 'Pending' });
    http.expectNone((request) => request.method !== 'GET');
  });

  it('uses the validated receipt ID on the configured API origin', () => {
    const command = service.command('POST', 'academic/policies');
    service.send(command, {}).subscribe();
    http.expectOne(base + '/academic/policies').flush(
      {},
      {
        headers: { 'Operation-Receipt': '/api/v1/operation-receipts/' + id },
      },
    );
    const result = {
      receiptId: id,
      state: 'committed',
      operationId: 'createAcademicPolicy',
      committedAt: '2026-11-25T10:00:00Z',
      expiresAt: '2026-11-26T10:00:00Z',
      resourceIds: [id],
      result: { minimumGradePercent: '0.000000000001' },
    };
    service.lookup<{ minimumGradePercent: string }>(command).subscribe((receipt) => {
      expect(receipt.result.minimumGradePercent).toBe('0.000000000001');
    });
    http
      .expectOne(base + '/operation-receipts/' + id)
      .flush({ data: result, meta: { version: 1 } }, { headers: { ETag: '"1"' } });
  });

  it('does not follow an external receipt URL from an HTTP header', () => {
    const command = service.command('POST', 'academic/offerings');
    service.send(command, {}).subscribe();
    http.expectOne(base + '/academic/offerings').flush(
      {},
      {
        headers: { 'Operation-Receipt': 'https://external.test/api/v1/operation-receipts/' + id },
      },
    );
    expect(command.receiptId).toBeUndefined();
    service.lookup(command).subscribe({ error: () => undefined });
    http.expectOne((request) => request.url === base + '/operation-receipts').flush({ data: {} });
    http.expectNone((request) => request.url.startsWith('https://external.test/'));
  });

  it('keeps a 2xx with missing receipt fields unconfirmed', () => {
    const command = service.command('POST', 'academic/policies');
    service.lookup(command).subscribe({
      next: () => fail('Incomplete receipt accepted'),
      error: (error: Error) => expect(error.message).toContain('Recibo sem confirmação'),
    });
    http
      .expectOne((request) => request.url === base + '/operation-receipts')
      .flush({
        data: { state: 'committed', operationId: 'createAcademicPolicy' },
        meta: { version: 1 },
      });
  });
});
