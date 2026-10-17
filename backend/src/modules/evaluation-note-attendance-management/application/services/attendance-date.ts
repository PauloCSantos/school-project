import { ValidationError } from '@/modules/@shared/application/errors/validation.error';
/** Legacy JSON adapters accept a civil date or an ISO instant, never coercible primitives. */
export function attendanceDate(raw: unknown): Date {
  if (Object.prototype.toString.call(raw) === '[object Date]') {
    const date = raw as Date;
    if (Number.isFinite(date.getTime())) return new Date(date.getTime());
  }
  if (
    typeof raw === 'string' &&
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(raw)
  ) {
    const date = new Date(raw);
    if (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === raw.slice(0, 10)
    )
      return date;
  }
  throw new ValidationError('Data civil inválida.');
}
