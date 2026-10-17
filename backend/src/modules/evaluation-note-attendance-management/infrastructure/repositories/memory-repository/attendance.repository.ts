import { ConflictError } from '@/modules/@shared/application/errors/conflict.error';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import Attendance from '@/modules/evaluation-note-attendance-management/domain/entity/attendance.entity';
import AttendanceGateway from '../../../application/gateway/attendance.gateway';
import { AttendanceMapper, AttendanceMapperProps } from '../../mapper/attendance.mapper';
import { AttendanceNotFoundError } from '@/modules/evaluation-note-attendance-management/application/errors/attendance-not-found.error';

/**
 * In-memory implementation of AttendanceGateway.
 * Stores and manipulates attendance records in memory.
 */
export default class MemoryAttendanceRepository implements AttendanceGateway {
  private get _attendances(): Map<string, Map<string, AttendanceMapperProps>> {
    return this.database.collection('attendance.records', () => new Map());
  }
  read<T>(work: () => Promise<T>): Promise<T> {
    return this.database.read(work);
  }
  write<T>(work: () => Promise<T>): Promise<T> {
    return this.database.write(work);
  }
  version(tenant: string, id: string): number {
    return (
      this.database
        .collection<Map<string, number>>('attendance.versions', () => new Map())
        .get(JSON.stringify([tenant, id])) ?? 1
    );
  }
  private bump(tenant: string, id: string): void {
    this.database
      .collection<Map<string, number>>('attendance.versions', () => new Map())
      .set(JSON.stringify([tenant, id]), this.version(tenant, id) + 1);
  }

  /**
 * Creates a new in-memory repository.
 * @param attendancesRecords - Optional initial array of attendance records
  Ex.: new MemoryAttendanceRepository([{ masterId, records: [a1, a2] }])
 */
  constructor(
    attendancesRecords?: Array<{ masterId: string; records: Attendance[] }>,
    private readonly database = new MemoryDatabase()
  ) {
    if (attendancesRecords) {
      for (const { masterId, records } of attendancesRecords) {
        let attendances = this._attendances.get(masterId);
        if (!attendances) {
          attendances = new Map<string, AttendanceMapperProps>();
          this._attendances.set(masterId, attendances);
        }
        for (const attendance of records) {
          attendances.set(
            attendance.id.value,
            AttendanceMapper.toObjRepository(attendance)
          );
        }
      }
    }
  }

  /**
   * Finds an attendance record by its unique identifier.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier to search for
   * @returns Promise resolving to the found Attendance or null if not found
   */
  async find(masterId: string, id: string): Promise<Attendance | null> {
    const obj = this._attendances.get(masterId)?.get(id);
    return obj ? AttendanceMapper.toInstance(structuredClone(obj)) : null;
  }

  /**
   * Retrieves a collection of attendance records with pagination support.
   * @param masterId - The tenant unique identifier
   * @param quantity - Optional limit on the number of records to return (defaults to 10)
   * @param offSet - Optional number of records to skip for pagination (defaults to 0)
   * @returns Promise resolving to an array of Attendance entities
   */
  async findAll(
    masterId: string,
    quantity?: number,
    offSet?: number
  ): Promise<Attendance[]> {
    const offS = offSet ? offSet : 0;
    const qtd = quantity ? quantity : 10;
    const attendances = this._attendances.get(masterId);
    if (!attendances) return [];
    const page = Array.from(attendances.values()).slice(offS, offS + qtd);
    return AttendanceMapper.toInstanceList(structuredClone(page));
  }

  /**
   * Creates a new attendance record in memory.
   * @param masterId - The tenant unique identifier
   * @param attendance - The attendance entity to be created
   * @returns Promise resolving to the created attendance id
   */
  async create(masterId: string, attendance: Attendance): Promise<string> {
    const existing = (await this.findAll(masterId, Number.MAX_SAFE_INTEGER, 0)).find(
      e =>
        e.lesson === attendance.lesson &&
        e.date.toISOString().slice(0, 10) ===
          attendance.date.toISOString().slice(0, 10) &&
        e.hour === attendance.hour
    );
    if (existing) {
      if (
        existing.day === attendance.day &&
        JSON.stringify([...existing.studentsPresent].sort()) ===
          JSON.stringify([...attendance.studentsPresent].sort())
      )
        return existing.id.value;
      throw new ConflictError('Ocorrência já existente.');
    }
    const attendances = this.getOrCreateBucket(masterId);
    attendances.set(
      attendance.id.value,
      structuredClone(AttendanceMapper.toObjRepository(attendance))
    );
    return attendance.id.value;
  }

  /**
   * Updates an existing attendance.
   * @param masterId - The tenant unique identifier
   * @param attendance - The attendance entity with updated information
   * @returns Promise resolving to the updated Attendance entity
   * @throws Error if the attendance record is not found
   */
  async update(masterId: string, attendance: Attendance): Promise<Attendance> {
    if (
      (await this.findAll(masterId, Number.MAX_SAFE_INTEGER, 0)).some(
        e =>
          e.id.value !== attendance.id.value &&
          e.lesson === attendance.lesson &&
          e.date.toISOString().slice(0, 10) ===
            attendance.date.toISOString().slice(0, 10) &&
          e.hour === attendance.hour
      )
    )
      throw new ConflictError('Ocorrência já existente.');
    const attendances = this._attendances.get(masterId);
    if (!attendances || !attendances.has(attendance.id.value)) {
      throw new AttendanceNotFoundError(attendance.id.value);
    }
    this.bump(masterId, attendance.id.value);
    attendances.set(
      attendance.id.value,
      structuredClone(AttendanceMapper.toObjRepository(attendance))
    );
    return attendance;
  }

  /**
   * Deletes an attendance record by its unique identifier.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier of the attendance record to delete
   * @returns Promise resolving to a success message
   * @throws Error if the attendance record is not found
   */
  async delete(masterId: string, attendance: Attendance): Promise<string> {
    const attendances = this._attendances.get(masterId);
    if (!attendances || !attendances.has(attendance.id.value)) {
      throw new AttendanceNotFoundError(attendance.id.value);
    }
    this.bump(masterId, attendance.id.value);
    attendances.set(
      attendance.id.value,
      structuredClone(AttendanceMapper.toObjRepository(attendance))
    );
    return 'Operation completed successfully';
  }

  /**
   * Adds multiple students to an existing attendance record.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier of the attendance record
   * @param attendance - The attendance entity with updated students
   * @returns Promise resolving to a success message indicating number of students added
   * @throws Error if the attendance record is not found or student addition fails
   */
  async addStudent(
    masterId: string,
    id: string,
    attendance: Attendance
  ): Promise<string> {
    const attendances = this._attendances.get(masterId);
    const obj = attendances?.get(id);
    if (!obj) {
      throw new AttendanceNotFoundError(id);
    }
    this.bump(masterId, id);
    attendances!.set(id, AttendanceMapper.toObjRepository(attendance));
    const totalStudents = attendance.studentsPresent.length - obj.studentsPresent.length;
    return `${totalStudents} ${
      totalStudents === 1 ? 'value was' : 'values were'
    } entered`;
  }

  /**
   * Removes multiple students from an existing attendance record.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier of the attendance record
   * @param attendance - The attendance entity with updated students
   * @returns Promise resolving to a success message indicating number of students removed
   * @throws Error if the attendance record is not found or student removal fails
   */
  async removeStudent(
    masterId: string,
    id: string,
    attendance: Attendance
  ): Promise<string> {
    const attendances = this._attendances.get(masterId);
    const obj = attendances?.get(id);
    if (!obj) {
      throw new AttendanceNotFoundError(id);
    }

    this.bump(masterId, id);
    attendances!.set(id, AttendanceMapper.toObjRepository(attendance));

    const totalStudents = obj.studentsPresent.length - attendance.studentsPresent.length;
    return `${totalStudents} ${
      totalStudents === 1 ? 'value was' : 'values were'
    } removed`;
  }

  private getOrCreateBucket(masterId: string): Map<string, AttendanceMapperProps> {
    let attendances = this._attendances.get(masterId);
    if (!attendances) {
      attendances = new Map<string, AttendanceMapperProps>();
      this._attendances.set(masterId, attendances);
    }
    return attendances;
  }
}
