import { Address, Name, Salary } from '../../../../../domain/users/profile.type';
import { toIsoDate } from '../../../data-access/mappers/profile.mapper';
export type LegacyProfileDraft = {
  name?: Partial<Name> | null;
  address?: Address | null;
  email?: string;
  birthday?: string | Date | null;
  salary?: { salary: number | null; currency?: Salary['currency'] } | null;
  graduation?: string;
  academicDegrees?: string;
  paymentYear?: number | null;
  cnpj?: string;
};
export function legacyBaseRequest(value: LegacyProfileDraft) {
  const middleName = value.name?.middleName?.trim();
  return {
    name: {
      firstName: value.name?.firstName?.trim() ?? '',
      lastName: value.name?.lastName?.trim() ?? '',
      ...(middleName ? { middleName } : {}),
    },
    email: value.email ?? '',
    birthday: value.birthday ? toIsoDate(value.birthday) : '',
    address: value.address ?? { street: '', avenue: '', city: '', zip: '', state: '', number: 0 },
  };
}
export function legacySalaryRequest(salary: LegacyProfileDraft['salary']): Salary {
  return { salary: salary?.salary ?? 0, currency: salary?.currency ?? 'R$' };
}
