import { AppError } from '@/modules/@shared/errors/errors';
import { ErrorKind } from '@/modules/@shared/type/sharedTypes';

/** Stable use-case classification; the shared HTTP mapper supplies transport status. */
export class AcademicError extends AppError {
  constructor(kind: ErrorKind, code: string, message: string) {
    super(kind, code, message);
  }
}
