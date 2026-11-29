import { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import CreateSubject from '../../usecases/subject/create.usecase';
import DeleteSubject from '../../usecases/subject/delete.usecase';
import FindAllSubject from '../../usecases/subject/find-all.usecase';
import FindSubject from '../../usecases/subject/find.usecase';
import UpdateSubject from '../../usecases/subject/update.usecase';
import SubjectFacadeInterface from '../interface/subject.interface';
import {
  CreateSubjectInputDto,
  CreateSubjectOutputDto,
  DeleteSubjectInputDto,
  DeleteSubjectOutputDto,
  FindAllSubjectInputDto,
  FindAllSubjectOutputDto,
  FindSubjectInputDto,
  FindSubjectOutputDto,
  UpdateSubjectInputDto,
  UpdateSubjectOutputDto,
} from '../../dto/subject-facade.dto';
import { TokenData } from '@/modules/@shared/type/sharedTypes';

type SubjectFacadeProps = {
  readonly unitOfWork: UnitOfWork;
  readonly createSubject: CreateSubject;
  readonly deleteSubject: DeleteSubject;
  readonly findAllSubject: FindAllSubject;
  readonly findSubject: FindSubject;
  readonly updateSubject: UpdateSubject;
};
export default class SubjectFacade implements SubjectFacadeInterface {
  private readonly _createSubject: CreateSubject;
  private readonly _deleteSubject: DeleteSubject;
  private readonly _findAllSubject: FindAllSubject;
  private readonly _findSubject: FindSubject;
  private readonly _updateSubject: UpdateSubject;

  private readonly unitOfWork: UnitOfWork;
  constructor(input: SubjectFacadeProps) {
    this.unitOfWork = input.unitOfWork;
    this._createSubject = input.createSubject;
    this._deleteSubject = input.deleteSubject;
    this._findAllSubject = input.findAllSubject;
    this._findSubject = input.findSubject;
    this._updateSubject = input.updateSubject;
  }

  async create(
    input: CreateSubjectInputDto,
    token: TokenData
  ): Promise<CreateSubjectOutputDto> {
    return this.unitOfWork.write(() => this._createSubject.execute(input, token));
  }
  async find(
    input: FindSubjectInputDto,
    token: TokenData
  ): Promise<FindSubjectOutputDto | null> {
    return this.unitOfWork.read(() => this._findSubject.execute(input, token));
  }
  async findAll(
    input: FindAllSubjectInputDto,
    token: TokenData
  ): Promise<FindAllSubjectOutputDto> {
    return this.unitOfWork.read(() => this._findAllSubject.execute(input, token));
  }
  async delete(
    input: DeleteSubjectInputDto,
    token: TokenData
  ): Promise<DeleteSubjectOutputDto> {
    return this.unitOfWork.write(() => this._deleteSubject.execute(input, token));
  }
  async update(
    input: UpdateSubjectInputDto,
    token: TokenData
  ): Promise<UpdateSubjectOutputDto> {
    return this.unitOfWork.write(() => this._updateSubject.execute(input, token));
  }
}
