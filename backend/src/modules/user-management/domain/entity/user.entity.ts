import { AppError } from '@/modules/@shared/errors/errors';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import {
  isNotEmpty,
  isString,
  validDate,
  validEmail,
} from '@/modules/@shared/utils/validations';
import Address from '../@shared/value-object/address.value-object';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import Name from '../@shared/value-object/name.value-object';
import { ValidationError } from '@/modules/@shared/domain/errors/validation.error';

export type UserBaseProps = {
  id?: Id;
  name: Name;
  address: Address;
  email: string;
  birthday: Date;
};

/** Canonical shared values retain both full and short name representations. */
export type SharedPersonData = {
  id: string;
  email: string;
  name: { fullName: string; shortName: string };
  address: Pick<Address, 'street' | 'city' | 'zip' | 'number' | 'avenue' | 'state'>;
  birthday: Date;
};

export class UserBase {
  private _id;
  private _name;
  private _address;
  private _email;
  private _birthday;

  constructor(input: UserBaseProps) {
    if (
      input.name === undefined ||
      input.address === undefined ||
      input.email === undefined ||
      input.birthday === undefined
    )
      throw new ValidationError('All fields except Id are mandatory');

    if (!(input.name instanceof Name)) throw new ValidationError('Invalid name');
    if (!(input.address instanceof Address)) throw new ValidationError('Invalid address');
    if (!this.validateBirthday(input.birthday))
      throw new ValidationError('Field birthday is not valid');
    if (!this.validateEmail(input.email))
      throw new ValidationError('Field email is not valid');
    if (input.id) {
      if (!(input.id instanceof Id)) throw new ValidationError('Invalid id');
      this._id = input.id;
    } else {
      this._id = new Id();
    }

    this._name = input.name;
    this._address = input.address;
    this._birthday = input.birthday;
    this._email = input.email;
  }

  /** Reusing a person for another role cannot silently overwrite shared data. */
  static assertSharedData(current: SharedPersonData, candidate: SharedPersonData): void {
    const equal =
      current.id === candidate.id &&
      current.email === candidate.email &&
      current.name.fullName === candidate.name.fullName &&
      current.name.shortName === candidate.name.shortName &&
      current.birthday.getTime() === candidate.birthday.getTime() &&
      current.address.street === candidate.address.street &&
      current.address.city === candidate.address.city &&
      current.address.zip === candidate.address.zip &&
      current.address.number === candidate.address.number &&
      current.address.avenue === candidate.address.avenue &&
      current.address.state === candidate.address.state;
    if (!equal)
      throw new AppError(
        ErrorKindEnum.CONFLICT,
        'SHARED_PERSON_DATA_MISMATCH',
        'Dados compartilhados divergentes. Edite a pessoa antes de adicionar o papel.'
      );
  }

  static assertPopulatedFields<T extends object>(
    current: { [K in keyof T]?: T[K] | null },
    candidate: T
  ): void {
    for (const key of Object.keys(current) as Array<keyof T>) {
      const value = current[key];
      const normalized = typeof value === 'string' ? value.trim() : value;
      if (normalized != null && normalized !== candidate[key])
        throw new AppError(
          ErrorKindEnum.CONFLICT,
          'SHARED_PERSON_DATA_MISMATCH',
          'Dados compartilhados divergentes. Edite a pessoa antes de adicionar o papel.'
        );
    }
  }

  get id(): Id {
    return this._id;
  }

  get name(): Name {
    return this._name;
  }

  get address(): Address {
    return this._address;
  }

  get email(): string {
    return this._email;
  }

  get birthday(): Date {
    return this._birthday;
  }

  set birthday(input: Date) {
    if (!this.validateBirthday(input))
      throw new ValidationError('Field birthday is not valid');
    this._birthday = input;
  }

  set email(input: string) {
    if (!this.validateEmail(input)) throw new ValidationError('Field email is not valid');
    this._email = input;
  }

  private validateEmail(input: string): boolean {
    return isString(input) && isNotEmpty(input) && validEmail(input);
  }

  private validateBirthday(input: Date): boolean {
    return validDate(input);
  }
}
