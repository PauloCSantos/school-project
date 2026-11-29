import { AcademicDecimal } from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import {
  isNotEmpty,
  isString,
  maxLengthInclusive,
  minLength,
} from '../../../@shared/utils/validations';
import { States } from '@/modules/@shared/type/sharedTypes';
import Lifecycle from '@/modules/@shared/domain/value-object/state.value-object';
import { StatesEnum } from '@/modules/@shared/enums/enums';
import { ValidationError } from '@/modules/@shared/domain/errors/validation.error';

type SubjectProps = {
  id?: Id;
  name: string;
  description: string;
  gradeCeiling?: string;
  state?: States;
};

export function isAcademicScaleMaximum(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const decimal = AcademicDecimal.parse(value);
    return (
      (value.split('.')[1]?.length ?? 0) <= 2 &&
      decimal.compare(AcademicDecimal.parse('0')) > 0
    );
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

export default class Subject {
  private _id;
  private _name;
  private _description;
  private _gradeCeiling?: string;
  private _lifecycle: Lifecycle;

  constructor({ id, name, description, gradeCeiling, state }: SubjectProps) {
    if (name === undefined || description === undefined)
      throw new ValidationError('Name and description are mandatory');
    if (!this.validateName(name)) throw new ValidationError('Field name is not valid');
    if (!this.validateDescription(description))
      throw new ValidationError('Field description is not valid');

    if (id) {
      if (!(id instanceof Id)) throw new ValidationError('Invalid id');
      this._id = id;
    } else {
      this._id = new Id();
    }

    this._name = name;
    this._description = description;
    if (gradeCeiling !== undefined) this.gradeCeiling = gradeCeiling;
    this._lifecycle = Lifecycle.from(state ?? StatesEnum.ACTIVE);
  }

  get id(): Id {
    return this._id;
  }

  get name(): string {
    return this._name;
  }

  get description(): string {
    return this._description;
  }

  get gradeCeiling(): string | undefined {
    return this._gradeCeiling;
  }

  set gradeCeiling(input: string) {
    if (!isAcademicScaleMaximum(input))
      throw new ValidationError('Invalid grade ceiling');
    this._gradeCeiling = input;
  }

  set name(input: string) {
    if (!this.validateName(input)) throw new ValidationError('Field name is not valid');
    this._name = input;
  }

  set description(input: string) {
    if (!this.validateDescription(input))
      throw new ValidationError('Field description is not valid');
    this._description = input;
  }

  private validateName(input: string): boolean {
    return (
      isString(input) &&
      isNotEmpty(input) &&
      maxLengthInclusive(input, 160) &&
      minLength(input, 1)
    );
  }
  private validateDescription(input: string): boolean {
    return isString(input) && maxLengthInclusive(input, 1000);
  }

  get state(): States {
    return this._lifecycle.value;
  }
  get isActive(): boolean {
    return !this._lifecycle.equals(StatesEnum.INACTIVE);
  }
  get isPending(): boolean {
    return this._lifecycle.equals(StatesEnum.PENDING);
  }

  deactivate(): void {
    this._lifecycle = this._lifecycle.deactivate();
  }
  reactivate(requireVerification = false): void {
    this._lifecycle = this._lifecycle.activate(requireVerification);
  }
  markVerified(): void {
    this._lifecycle = this._lifecycle.markVerified();
  }
}
