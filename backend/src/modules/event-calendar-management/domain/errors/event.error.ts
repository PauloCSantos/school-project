import { AppError } from '@/modules/@shared/errors/errors';
import { ErrorKind } from '@/modules/@shared/type/sharedTypes';

/** Stable business/application classification; HTTP translation belongs to the adapter. */
export class EventError extends AppError {
  constructor(kind: ErrorKind, code: string, message: string) {
    super(kind, code, message);
  }
}
