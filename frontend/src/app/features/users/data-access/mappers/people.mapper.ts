import { Draft } from '../../util/forms/people-form';
import {
  PersonInput,
  PersonRegistrationData,
  ProfileInput,
  RegistrationInput,
} from '../dto/people.dto';
export function draftFromRegistrationData(source: PersonRegistrationData): Partial<Draft> {
  const { name, address, birthday } = source.person ?? {};
  return {
    ...name,
    middleName: name?.middleName ?? (source.baseState === 'complete' ? '' : undefined),
    email: source.email,
    birthday,
    street: address?.street,
    avenue: address?.avenue,
    city: address?.city,
    zip: address?.zip,
    number: address?.number,
    addressState: address?.state,
  };
}
export function personFromDraft(draft: Draft): PersonInput {
  return {
    name: {
      firstName: draft.firstName.trim(),
      ...(draft.middleName.trim() ? { middleName: draft.middleName.trim() } : {}),
      lastName: draft.lastName.trim(),
    },
    address: {
      street: draft.street.trim(),
      avenue: draft.avenue.trim(),
      city: draft.city.trim(),
      zip: draft.zip.trim(),
      number: Number(draft.number),
      state: draft.addressState.trim(),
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
  if (draft.mode === 'partial')
    return { mode: 'partial', role: draft.role, credential, person: personFromDraft(draft) };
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
