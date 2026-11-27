import { ConflictError } from '@/modules/@shared/domain/errors/conflict.error';
import { ValidationError } from '@/modules/@shared/domain/errors/validation.error';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import Lifecycle from '@/modules/@shared/domain/value-object/state.value-object';
import { StatesEnum } from '@/modules/@shared/enums/enums';
import { States } from '@/modules/@shared/type/sharedTypes';
import { validDay, validHour24h, validId } from '@/modules/@shared/utils/validations';

/**
 * Properties required to create an attendance record
 */
export type AttendanceProps = {
  id?: Id;
  lesson: string;
  date: Date;
  hour: Hour;
  day: DayOfWeek;
  studentsPresent?: string[];
  student?: string;
  present?: boolean;
  realizedOccurrenceId?: string;
  state?: States;
};

/**
 * Entity representing an attendance record in the system
 *
 * Responsible for tracking which students are present in a specific lesson
 */
export default class Attendance {
  private _id: Id;
  private _lesson: string;
  private _date: Date;
  private _hour: Hour;
  private _day: DayOfWeek;
  private readonly _student: string;
  private _present: boolean;
  readonly realizedOccurrenceId?: string;
  private _lifecycle: Lifecycle;

  /**
   * Creates a new attendance record
   *
   * @param input - Attendance properties including lesson, date, hour, day, and students present
   * @throws Error if any required field is missing or invalid
   */
  constructor(input: AttendanceProps) {
    this.validateConstructorParams(input);

    this._id = input.id || new Id();
    this._lesson = input.lesson;
    this._date = input.date;
    this._hour = input.hour;
    this._day = input.day;
    this._student = input.student ?? input.studentsPresent![0];
    this._present = input.present ?? true;
    this.realizedOccurrenceId = input.realizedOccurrenceId;
    this._lifecycle = Lifecycle.from(input.state ?? StatesEnum.ACTIVE);
  }

  /**
   * Validates all parameters provided to the constructor
   */
  private validateConstructorParams(input: AttendanceProps): void {
    if (
      input.lesson === undefined ||
      input.date === undefined ||
      input.hour === undefined ||
      input.day === undefined ||
      (input.student === undefined && input.studentsPresent === undefined)
    ) {
      throw new ValidationError('All attendance fields are mandatory');
    }

    if (input.id && !(input.id instanceof Id)) {
      throw new ValidationError('Invalid id');
    }

    if (input.realizedOccurrenceId !== undefined && !validId(input.realizedOccurrenceId)) {
      throw new ValidationError('Academic occurrence id is not valid');
    }

    if (!validId(input.lesson)) {
      throw new ValidationError('Lesson id is not valid');
    }

    if (
      !(
        Object.prototype.toString.call(input.date) === '[object Date]' &&
        Number.isFinite(input.date.getTime())
      )
    ) {
      throw new ValidationError('Date is not up to standard');
    }

    if (!validHour24h(input.hour)) {
      throw new ValidationError('Hour is not up to standard');
    }

    if (!validDay(input.day)) {
      throw new ValidationError('Day is not up to standard');
    }

    if (
      !validId(input.student ?? input.studentsPresent?.[0] ?? '') ||
      (input.student === undefined && input.studentsPresent?.length !== 1) ||
      (input.present !== undefined && typeof input.present !== 'boolean')
    ) {
      throw new ValidationError('All student IDs do not follow standards');
    }
  }

  /**
   * Unique identifier for this attendance record
   */
  get id(): Id {
    return this._id;
  }

  /**
   * ID of the lesson this attendance record is for
   */
  get lesson(): string {
    return this._lesson;
  }

  /**
   * Sets a new lesson ID after validation
   */
  set lesson(value: string) {
    if (!validId(value)) {
      throw new ValidationError('Lesson id is not valid');
    }
    this._lesson = value;
  }

  /**
   * Date when this attendance was recorded
   */
  get date(): Date {
    return this._date;
  }

  /**
   * Sets a new date after validation
   */
  set date(value: Date) {
    if (
      !(
        Object.prototype.toString.call(value) === '[object Date]' &&
        Number.isFinite(value.getTime())
      )
    ) {
      throw new ValidationError('Date is not up to standard');
    }
    this._date = value;
  }

  /**
   * Hour of the day when this attendance was recorded
   */
  get hour(): Hour {
    return this._hour;
  }

  /**
   * Sets a new hour after validation
   */
  set hour(value: Hour) {
    if (!validHour24h(value)) {
      throw new ValidationError('Hour is not up to standard');
    }
    this._hour = value;
  }

  /**
   * Day of the week when this attendance was recorded
   */
  get day(): DayOfWeek {
    return this._day;
  }

  /**
   * Sets a new day after validation
   */
  set day(value: DayOfWeek) {
    if (!validDay(value)) {
      throw new ValidationError('Day is not up to standard');
    }
    this._day = value;
  }

  /**
   * List of student IDs who were present
   */
  get studentsPresent(): string[] {
    return this._present ? [this._student] : [];
  }

  get student(): string {
    return this._student;
  }
  sameOccurrenceAs(other: Attendance): boolean {
    if (this.student !== other.student) return false;
    if (this.realizedOccurrenceId || other.realizedOccurrenceId)
      return this.realizedOccurrenceId === other.realizedOccurrenceId;
    return (
      this.lesson === other.lesson &&
      this.date.toISOString().slice(0, 10) === other.date.toISOString().slice(0, 10) &&
      this.hour === other.hour
    );
  }

  get present(): boolean {
    return this._present;
  }
  set present(value: boolean) {
    if (typeof value !== 'boolean')
      throw new ValidationError('Presence must be explicit');
    this._present = value;
  }
  addStudent(id: string): void {
    if (!validId(id)) throw new ValidationError('Student id is not valid');
    if (id !== this._student) throw new ConflictError('Attendance owner is immutable');
    this._present = true;
  }
  removeStudent(id: string): void {
    if (!validId(id)) throw new ValidationError('Student id is not valid');
    if (id !== this._student) throw new ConflictError('Attendance owner is immutable');
    this._present = false;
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
