import { HttpErrorResponse } from '@angular/common/http';
import { mapHttpError } from './http-error.mapper';
describe('FEAT-003 REGRESSION', () => {
  it('AC-FR-022-04: preserves the canonical error message and conflict code for recovery', () => {
    const error = new HttpErrorResponse({
      status: 409,
      error: {
        error: {
          code: 'VERSION_CONFLICT',
          message: 'Confira antes de retomar.',
          requestId: 'synthetic',
        },
      },
    });
    const mapped = mapHttpError(error);
    expect(mapped.statusCode).toBe(409);
    expect(mapped.body.code).toBe('VERSION_CONFLICT');
    expect(mapped.body.message).toBe('Confira antes de retomar.');
  });
});
