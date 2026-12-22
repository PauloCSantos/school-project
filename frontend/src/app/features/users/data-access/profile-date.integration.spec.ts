import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TeacherProfileService } from './services/teacher-profile.service';

describe('REGRESSION — civil profile birthday across a negative timezone', () => {
  it('STD-017/AC-STD-004: legacy HTTP preserves YYYY-MM-DD without converting it to the previous day', () => {
    const offset = new Date('1990-01-30').getTimezoneOffset();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withXhr()), provideHttpClientTesting()],
    });
    const service = TestBed.inject(TeacherProfileService);
    const http = TestBed.inject(HttpTestingController);
    for (const birthday of ['1990-01-30', '2024-02-29', '2026-01-01']) {
      service
        .create({
          name: { firstName: 'Ana', lastName: 'Martins' },
          email: 'ana@example.test',
          address: {
            street: 'Rua A',
            avenue: 'Centro',
            city: 'São Paulo',
            state: 'SP',
            zip: '01001000',
            number: 5,
          },
          birthday,
          graduation: 'Letras',
          academicDegrees: 'Mestrado',
          salary: { salary: 4000, currency: 'R$' },
        })
        .subscribe((response) => expect(response.id).toBe('profile'));
      const request = http.expectOne('/user-teacher');
      expect(request.request.method).toBe('POST');
      expect(request.request.body.birthday)
        .withContext(`Civil birthday ${birthday}; browser offset=${offset} minutes`)
        .toBe(birthday);
      request.flush({ id: 'profile' });
    }
    http.verify();
  });
});
