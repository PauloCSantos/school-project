import { isAppError } from '../../errors/errors';
import { HttpResponseData } from './http.interface';
import { HttpStatus } from '@/modules/@shared/enums/enums';

export function mapErrorToHttp(error: unknown): HttpResponseData {
  if (!(error instanceof Error)) {
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    };
  }

  if (isAppError(error)) {
    const status = kindToStatus(error.kind);
    if (status === HttpStatus.INTERNAL_SERVER_ERROR) {
      return {
        statusCode: status,
        body: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
      };
    }

    return {
      statusCode: status,
      body: {
        code: error.code,
        message: error.message,
        details: error.details ?? undefined,
      },
    };
  }

  return {
    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
    body: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
  };
}

function kindToStatus(kind: string): HttpStatus {
  switch (kind) {
    case 'NOT_FOUND':
      return HttpStatus.NOT_FOUND;
    case 'VALIDATION':
      return HttpStatus.UNPROCESSABLE_ENTITY;
    case 'CONFLICT':
      return HttpStatus.CONFLICT;
    case 'FORBIDDEN':
      return HttpStatus.FORBIDDEN;
    case 'UNAUTHORIZED':
      return HttpStatus.UNAUTHORIZED;
    case 'INTEGRATION':
      return HttpStatus.INTERNAL_SERVER_ERROR;
    case 'BAD_REQUEST':
    case 'INVALID_ROLE':
      return HttpStatus.BAD_REQUEST;
    default:
      return HttpStatus.INTERNAL_SERVER_ERROR;
  }
}
