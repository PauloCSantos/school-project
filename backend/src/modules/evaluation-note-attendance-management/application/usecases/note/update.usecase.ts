import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import { UpdateNoteInputDto, UpdateNoteOutputDto } from '../../dto/note-usecase.dto';
import NoteGateway from '@/modules/evaluation-note-attendance-management/application/gateway/note.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { NoteMapper } from '@/modules/evaluation-note-attendance-management/infrastructure/mapper/note.mapper';
import { NoteNotFoundError } from '../../errors/note-not-found.error';

/**
 * Use case responsible for updating a note.
 *
 * Verifies note existence, applies updates, and persists changes.
 */
export default class UpdateNote
  implements UseCaseInterface<UpdateNoteInputDto, UpdateNoteOutputDto>
{
  /** Repository for persisting and retrieving notes */
  private readonly _noteRepository: NoteGateway;

  /**
   * Constructs a new instance of the UpdateNote use case.
   *
   * @param noteRepository - Gateway implementation for data persistence
   */
  constructor(
    noteRepository: NoteGateway,
    private readonly policiesService: PoliciesServiceInterface
  ) {
    this._noteRepository = noteRepository;
  }

  /**
   * Executes the update of a note.
   *
   * @param input - Input data containing the note id and fields to update
   * @returns Output data of the updated note
   * @throws Error if the note with the specified id does not exist
   */
  async execute(
    input: UpdateNoteInputDto,
    token: TokenData
  ): ReturnType<UpdateNote['executeInUnit']> {
    const work = () => this.executeInUnit(input, token);
    return this._noteRepository.write ? this._noteRepository.write!(work) : work();
  }
  async executeInUnit(
    { id, evaluation, note, student }: UpdateNoteInputDto,
    token: TokenData
  ): Promise<UpdateNoteOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.NOTE,
      FunctionCalledEnum.UPDATE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.NOTE,
      FunctionCalledEnum.UPDATE,
      { id, evaluation, note, student },
      token
    );

    const noteInstance = await this._noteRepository.find(token.masterId, id);
    if (!noteInstance) throw new NoteNotFoundError(id);

    evaluation !== undefined && (noteInstance.evaluation = evaluation);
    note !== undefined && (noteInstance.note = note);
    student !== undefined && (noteInstance.student = student);

    if (noteInstance.isPending) {
      noteInstance.markVerified();
    }

    const result = await this._noteRepository.update(token.masterId, noteInstance);

    return NoteMapper.toObj(result);
  }
}
