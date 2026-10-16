import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { AcademicApi, Subject } from './academic-api.service';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
describe('FEAT-004 canonical HTTP transport', () => {
    let api: AcademicApi, http: HttpTestingController;
    beforeEach(() => { TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), { provide: API_BASE_URL, useValue: 'http://api' }] }); api = TestBed.inject(AcademicApi); http = TestBed.inject(HttpTestingController); });
    afterEach(() => http.verify());
    it('AC-FR-006-01/02/03: follows opaque page.next and preserves ID selection beyond page one', () => {
        let ids: string[] = [];
        api.all<Subject>('subjects').subscribe(data => ids = data.map(x => x.id));
        const first = http.expectOne(r => r.url === 'http://api/api/v1/subjects' && !r.params.has('page[after]'));
        expect(first.request.params.get('page[size]')).toBe('100');
        first.flush({ data: [{ id: 'historical', state: 'inactive' }], page: { next: 'opaque+/=' } });
        const next = http.expectOne(r => r.params.get('page[after]') === 'opaque+/=');
        next.flush({ data: [{ id: 'page-two', state: 'active' }], page: { next: null } });
        expect(ids).toEqual(['historical', 'page-two']);
    });
    it('AC-FR-006-01: creation key and merge-patch version use canonical headers', () => {
        api.create('subjects', { name: 'A', description: '' }, 'safe-key-0123456789').subscribe();
        let request = http.expectOne('http://api/api/v1/subjects');
        expect(request.request.headers.get('Idempotency-Key')).toBe('safe-key-0123456789');
        request.flush({});
        api.patch('subjects', 's', { description: 'Changed' }, 3).subscribe();
        request = http.expectOne('http://api/api/v1/subjects/s');
        expect(request.request.headers.get('If-Match')).toBe('"3"');
        expect(request.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
        expect(request.request.body).toEqual({ description: 'Changed' });
        request.flush({});
    });
    it('AC-FR-006-02/03: PUT and DELETE associations target IDs and curriculum version', () => {
        api.relation('c', 's', true, 4).subscribe();
        let request = http.expectOne('http://api/api/v1/curricula/c/subjects/s');
        expect(request.request.method).toBe('PUT');
        expect(request.request.headers.get('If-Match')).toBe('"4"');
        request.flush(null, { status: 204, statusText: 'No Content' });
        api.relation('c', 's', false, 5).subscribe();
        request = http.expectOne('http://api/api/v1/curricula/c/subjects/s');
        expect(request.request.method).toBe('DELETE');
        expect(request.request.headers.get('If-Match')).toBe('"5"');
        request.flush(null, { status: 204, statusText: 'No Content' });
    });
});
