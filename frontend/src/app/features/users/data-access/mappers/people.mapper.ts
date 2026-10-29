import { Draft } from '../../util/forms/people-form';
import { PersonInput, ProfileInput, RegistrationInput } from '../dto/people.dto';
export function personFromDraft(draft: Draft): PersonInput {
  return {
    name: {
      firstName: draft.firstName,
      ...(draft.middleName ? { middleName: draft.middleName } : {}),
      lastName: draft.lastName,
    },
    address: {
      street: draft.street,
      avenue: draft.avenue,
      city: draft.city,
      zip: draft.zip,
      number: Number(draft.number),
      state: draft.addressState,
    },
    birthday: draft.birthday,
  };
}
export function profileFromDraft(draft: Draft): ProfileInput {
  const salary = { amount: Number(draft.salaryAmount), currency: draft.currency };
  switch (draft.role) {
    case 'master':
      return { cnpj: draft.cnpj };
    case 'administrator':
      return { graduation: draft.graduation, salary };
    case 'teacher':
      return { graduation: draft.graduation, academicTitle: draft.academicTitle, salary };
    case 'student':
      return { paymentYear: Number(draft.paymentYear) };
    case 'worker':
      return { salary };
  }
}
export function registrationFromDraft(
  draft: Draft & { role: Exclude<Draft['role'], 'master'> },
): RegistrationInput {
  const credential = {
    email: draft.email.trim().toLowerCase(),
    ...(draft.credentialMode === 'new' ? { initialPassword: draft.initialPassword } : {}),
  };
  if (draft.mode === 'partial') return { mode: 'partial', role: draft.role, credential };
  const common = { mode: 'complete' as const, credential, person: personFromDraft(draft) };
  const salary = { amount: Number(draft.salaryAmount), currency: draft.currency };
  switch (draft.role) {
    case 'administrator':
      return { ...common, role: draft.role, profile: { graduation: draft.graduation, salary } };
    case 'teacher':
      return {
        ...common,
        role: draft.role,
        profile: { graduation: draft.graduation, academicTitle: draft.academicTitle, salary },
      };
    case 'student':
      return { ...common, role: draft.role, profile: { paymentYear: Number(draft.paymentYear) } };
    case 'worker':
      return { ...common, role: draft.role, profile: { salary } };
  }
}
