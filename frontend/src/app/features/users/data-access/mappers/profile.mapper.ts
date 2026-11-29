import { Salary } from '../../../../domain/users/profile.type';

/** Civil dates supplied by a form are already normalized and must not shift timezone. */
export function toIsoDate(value: Date | string): string {
  if (!value) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = typeof value === 'string' ? new Date(value) : value;
  const pad = (part: number) => part.toString().padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
export function normalizeCurrency(currency?: Salary['currency']): NonNullable<Salary['currency']> {
  return currency === '€' || currency === '$' ? currency : 'R$';
}
export function profileToRequest<T extends { birthday?: Date | string; salary?: Salary }>(
  input: T,
) {
  const { birthday, salary, ...rest } = input;
  return {
    ...rest,
    ...(birthday !== undefined ? { birthday: toIsoDate(birthday) } : {}),
    ...(salary !== undefined
      ? { salary: { ...salary, currency: normalizeCurrency(salary.currency) } }
      : {}),
  };
}
