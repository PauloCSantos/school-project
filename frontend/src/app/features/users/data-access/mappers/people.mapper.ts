import { Draft } from '../../util/forms/people-form';
import type { AssistedRegistrationInput, PreparationDraft } from '../dto/assisted-registration.dto';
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
  const credential = { email: draft.email.trim().toLowerCase() };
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

export function assistedRegistrationFromDraft(
  draft: Draft & { role: AssistedRegistrationInput['role'] },
  preparation?: AssistedRegistrationInput['preparation'],
): AssistedRegistrationInput {
  const registration = registrationFromDraft({ ...draft, mode: 'complete' });
  if (registration.mode !== 'complete') throw new Error('Preencha o cadastro completo.');
  const { credential, role, person, profile } = registration;
  return {
    role, person, profile, email: credential.email, ...(preparation ? { preparation } : {}),
  } as AssistedRegistrationInput;
}

export function preparationFromDraft(draft: Draft & { role: AssistedRegistrationInput['role'] }): PreparationDraft {
  const person = personFromDraft(draft);
  const { number, ...address } = person.address;
  const profile = profileFromDraft(draft);
  const { graduation, academicTitle, salary, paymentYear } = profile;
  return {
    ...(draft.email ? { email: draft.email } : {}),
    role: draft.role,
    mode: 'complete',
    person: {
      name: {
        ...(person.name.firstName ? { firstName: person.name.firstName } : {}),
        ...(person.name.middleName ? { middleName: person.name.middleName } : {}),
        ...(person.name.lastName ? { lastName: person.name.lastName } : {}),
      },
      ...(person.birthday ? { birthday: person.birthday } : {}),
      address: {
        ...Object.fromEntries(Object.entries(address).filter(([, value]) => value)),
        ...(draft.number !== null ? { number } : {}),
      },
    },
    profile: {
      ...(graduation ? { graduation } : {}),
      ...(academicTitle ? { academicTitle } : {}),
      ...(salary && salary.amount > 0 ? { salary } : {}),
      ...(paymentYear ? { paymentYear } : {}),
    },
  };
}

export function draftFromPreparation(preparation: PreparationDraft): Partial<Draft> {
  const { person, profile } = preparation;
  return {
    ...person?.name,
    ...(preparation.email ? { email: preparation.email } : {}),
    ...(preparation.role ? { role: preparation.role } : {}),
    ...(person?.birthday ? { birthday: person.birthday } : {}),
    ...(person?.address ? {
      street: person.address.street ?? '',
      avenue: person.address.avenue ?? '',
      city: person.address.city ?? '',
      zip: person.address.zip ?? '',
      number: person.address.number ?? null,
      addressState: person.address.state ?? '',
    } : {}),
    graduation: profile?.graduation ?? '',
    academicTitle: profile?.academicTitle ?? '',
    salaryAmount: profile?.salary?.amount ?? 0,
    currency: profile?.salary?.currency ?? 'BRL',
    paymentYear: profile?.paymentYear ?? 0,
  };
}
