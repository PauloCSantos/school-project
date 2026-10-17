import { ConflictError } from '@/modules/@shared/application/errors/conflict.error';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import Note from '@/modules/evaluation-note-attendance-management/domain/entity/note.entity';
import NoteGateway from '../../../application/gateway/note.gateway';
import { NoteMapper, NoteMapperProps } from '../../mapper/note.mapper';
import { NoteNotFoundError } from '@/modules/evaluation-note-attendance-management/application/errors/note-not-found.error';

/**
 * In-memory implementation of NoteGateway.
 * Stores and manipulates note records in memory.
 */
export default class MemoryNoteRepository implements NoteGateway {
  private get _notes(): Map<string, Map<string, NoteMapperProps>> {
    return this.database.collection('note.records', () => new Map());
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
        .collection<Map<string, number>>('note.versions', () => new Map())
        .get(JSON.stringify([tenant, id])) ?? 1
    );
  }
  private bump(tenant: string, id: string): void {
    this.database
      .collection<Map<string, number>>('note.versions', () => new Map())
      .set(JSON.stringify([tenant, id]), this.version(tenant, id) + 1);
  }

  /**
 * Creates a new in-memory repository.
 * @param notesRecords - Optional initial array of note records
  Ex.: new MemoryNoteRepository([{ masterId, records: [n1, n2] }])
 */
  constructor(
    notesRecords?: Array<{ masterId: string; records: Note[] }>,
    private readonly database = new MemoryDatabase()
  ) {
    if (notesRecords) {
      for (const { masterId, records } of notesRecords) {
        let notes = this._notes.get(masterId);
        if (!notes) {
          notes = new Map<string, NoteMapperProps>();
          this._notes.set(masterId, notes);
        }
        for (const note of records) {
          notes.set(note.id.value, structuredClone(NoteMapper.toObjRepository(note)));
        }
      }
    }
  }

  /**
   * Finds a note record by its unique identifier.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier to search for
   * @returns Promise resolving to the found Note or null if not found
   */
  async find(masterId: string, id: string): Promise<Note | null> {
    const obj = this._notes.get(masterId)?.get(id);
    return obj ? NoteMapper.toInstance(structuredClone(obj)) : null;
  }

  /**
   * Retrieves a collection of note records with pagination support.
   * @param masterId - The tenant unique identifier
   * @param quantity - Optional limit on the number of records to return (defaults to 10)
   * @param offSet - Optional number of records to skip for pagination (defaults to 0)
   * @returns Promise resolving to an array of Note entities
   */
  async findAll(
    masterId: string,
    quantity?: number | undefined,
    offSet?: number | undefined
  ): Promise<Note[]> {
    const offS = offSet ? offSet : 0;
    const qtd = quantity ? quantity : 10;
    const notes = this._notes.get(masterId);
    if (!notes) return [];
    const page = Array.from(notes.values()).slice(offS, offS + qtd);
    return NoteMapper.toInstanceList(structuredClone(page));
  }

  /**
   * Creates a new note record in memory.
   * @param masterId - The tenant unique identifier
   * @param note - The note entity to be created
   * @returns Promise resolving to the unique identifier of the created note record
   */
  async create(masterId: string, note: Note): Promise<string> {
    if (
      (await this.findAll(masterId, Number.MAX_SAFE_INTEGER, 0)).some(
        e => e.isActive && e.evaluation === note.evaluation && e.student === note.student
      )
    )
      throw new ConflictError('Registro já existente.');
    const notes = this.getOrCreateBucket(masterId);
    notes.set(note.id.value, structuredClone(NoteMapper.toObjRepository(note)));
    return note.id.value;
  }

  /**
   * Updates an existing note record identified by its ID.
   * @param masterId - The tenant unique identifier
   * @param note - The note entity with updated information
   * @returns Promise resolving to the updated Note entity
   * @throws Error if the note record is not found
   */
  async update(masterId: string, note: Note): Promise<Note> {
    if (
      (await this.findAll(masterId, Number.MAX_SAFE_INTEGER, 0)).some(
        e =>
          e.isActive &&
          e.id.value !== note.id.value &&
          e.evaluation === note.evaluation &&
          e.student === note.student
      )
    )
      throw new ConflictError('Nota ativa já existente.');
    const notes = this._notes.get(masterId);
    if (!notes || !notes.has(note.id.value)) {
      throw new NoteNotFoundError(note.id.value);
    }
    this.bump(masterId, note.id.value);
    notes.set(note.id.value, structuredClone(NoteMapper.toObjRepository(note)));
    return note;
  }

  /**
   * Deletes a note record by its unique identifier.
   * @param masterId - The tenant unique identifier
   * @param id - The unique identifier of the note record to delete
   * @returns Promise resolving to a success message
   * @throws Error if the note record is not found
   */
  async delete(masterId: string, note: Note): Promise<string> {
    const notes = this._notes.get(masterId);
    if (!notes || !notes.has(note.id.value)) {
      throw new NoteNotFoundError(note.id.value);
    }
    this.bump(masterId, note.id.value);
    notes.set(note.id.value, structuredClone(NoteMapper.toObjRepository(note)));
    return 'Operation completed successfully';
  }

  private getOrCreateBucket(masterId: string): Map<string, NoteMapperProps> {
    let notes = this._notes.get(masterId);
    if (!notes) {
      notes = new Map<string, NoteMapperProps>();
      this._notes.set(masterId, notes);
    }
    return notes;
  }
}
