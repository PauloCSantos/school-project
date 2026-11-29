import Id from '@/modules/@shared/domain/value-object/id.value-object';
import Note from '@/modules/evaluation-note-attendance-management/domain/entity/note.entity';
export type NoteMapperProps = {
  id: string;
  evaluation: string;
  student: string;
  note: number;
  exactScore?: string;
  attemptId?: string;
  state: string;
};
import { toStateType } from '@/modules/@shared/utils/formatting';
import { ValidationError as MapperError } from '@/modules/@shared/domain/errors/validation.error';
import { FindNoteOutputDto } from '../dto/note-usecase.dto';

/**
 * Interface that defines the data structure for mapping Note entities
 */
/**
 * Mapper responsible for converting between Note entity and DTOs
 */
export class NoteMapper {
  /**
   * Converts a Note entity into a plain object (DTO) to the repository
   */
  static toObjRepository(input: Note): NoteMapperProps {
    if (!input || !(input instanceof Note)) {
      throw new MapperError('Invalid Note entity provided to mapper');
    }

    return {
      id: input.id.value,
      evaluation: input.evaluation,
      student: input.student,
      note: input.note,
      state: input.state,
      ...(input.exactScore === undefined ? {} : { exactScore: input.exactScore }),
      ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
    };
  }
  /**
   * Converts a Note entity into a plain object (DTO)
   */
  static toObj(input: Note): FindNoteOutputDto {
    if (!input || !(input instanceof Note)) {
      throw new MapperError('Invalid Note entity provided to mapper');
    }

    return {
      id: input.id.value,
      evaluation: input.evaluation,
      student: input.student,
      note: input.note,
    };
  }

  /**
   * Converts a plain object (DTO) into a Note entity
   */
  static toInstance(input: NoteMapperProps): Note {
    if (!input || !input.id) {
      throw new MapperError('Invalid note data provided to mapper');
    }

    return new Note({
      id: new Id(input.id),
      evaluation: input.evaluation,
      student: input.student,
      note: input.note,
      state: toStateType(input.state),
      exactScore: input.exactScore,
      attemptId: input.attemptId,
    });
  }

  /**
   * Converts a list of Note entities into plain objects (DTOs)
   */
  static toObjList(entities: Note[]): FindNoteOutputDto[] {
    return entities.map(entity => this.toObj(entity));
  }

  /**
   * Converts a list of plain objects (DTOs) into Note entities
   */
  static toInstanceList(inputs: NoteMapperProps[]): Note[] {
    return inputs.map(input => this.toInstance(input));
  }
}
