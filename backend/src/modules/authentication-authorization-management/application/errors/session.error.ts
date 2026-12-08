import { AppError } from '@/modules/@shared/errors/errors';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';

export class SessionError extends AppError {
  constructor(kind: 'UNAUTHORIZED' | 'FORBIDDEN' | 'BAD_REQUEST', message: string) {
    super(ErrorKindEnum[kind], kind, message);
  }
}

export class ContextRevalidationUnavailable extends Error {
  readonly code = 'CONTEXT_REVALIDATION_UNAVAILABLE';

  constructor() {
    super('Não foi possível revalidar o contexto. Tente novamente.');
  }
}
