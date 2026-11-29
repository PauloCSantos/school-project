export type ApiErrorCode = string;

export interface ApiErrorBody {
  code: ApiErrorCode;
  message: string;
  details?: unknown;
  requestId?: string;
}

export interface ApiErrorEnvelope {
  statusCode: number;
  body: ApiErrorBody;
}

export interface ApiSuccessEnvelope<T> {
  statusCode: number;
  body: T;
}

export type ApiEnvelope<T> = ApiSuccessEnvelope<T> | ApiErrorEnvelope;

export const isApiErrorEnvelope = (v: unknown): v is ApiErrorEnvelope =>
  typeof v === 'object' &&
  v !== null &&
  'statusCode' in v &&
  'body' in v &&
  typeof v.statusCode === 'number' &&
  isApiErrorBody(v.body);

export const isApiErrorBody = (v: unknown): v is ApiErrorBody =>
  typeof v === 'object' &&
  v !== null &&
  'code' in v &&
  'message' in v &&
  typeof v.code === 'string' &&
  typeof v.message === 'string';
