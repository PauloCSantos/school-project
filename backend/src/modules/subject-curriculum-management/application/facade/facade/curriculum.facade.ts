import { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import CreateCurriculum from '../../usecases/curriculum/create.usecase';
import DeleteCurriculum from '../../usecases/curriculum/delete.usecase';
import FindAllCurriculum from '../../usecases/curriculum/find-all.usecase';
import FindCurriculum from '../../usecases/curriculum/find.usecase';
import RemoveSubjects from '../../usecases/curriculum/remove-subjects.usecase';
import UpdateCurriculum from '../../usecases/curriculum/update.usecase';
import CurriculumFacadeInterface from '../interface/curriculum.interface';
import AddSubjects from '../../usecases/curriculum/add-subjects.usecase';
import {
  AddSubjectsInputDto,
  AddSubjectsOutputDto,
  CreateCurriculumInputDto,
  CreateCurriculumOutputDto,
  DeleteCurriculumInputDto,
  DeleteCurriculumOutputDto,
  FindAllCurriculumInputDto,
  FindAllCurriculumOutputDto,
  FindCurriculumInputDto,
  FindCurriculumOutputDto,
  RemoveSubjectsInputDto,
  RemoveSubjectsOutputDto,
  UpdateCurriculumInputDto,
  UpdateCurriculumOutputDto,
} from '../../dto/curriculum-facade.dto';
import { TokenData } from '@/modules/@shared/type/sharedTypes';

type CurriculumFacadeProps = {
  readonly unitOfWork: UnitOfWork;
  readonly createCurriculum: CreateCurriculum;
  readonly deleteCurriculum: DeleteCurriculum;
  readonly findAllCurriculum: FindAllCurriculum;
  readonly findCurriculum: FindCurriculum;
  readonly updateCurriculum: UpdateCurriculum;
  readonly addSubjects: AddSubjects;
  readonly removeSubjects: RemoveSubjects;
};
export default class CurriculumFacade implements CurriculumFacadeInterface {
  private readonly _createCurriculum: CreateCurriculum;
  private readonly _deleteCurriculum: DeleteCurriculum;
  private readonly _findAllCurriculum: FindAllCurriculum;
  private readonly _findCurriculum: FindCurriculum;
  private readonly _updateCurriculum: UpdateCurriculum;
  private readonly _addSubjects: AddSubjects;
  private readonly _removeSubjects: RemoveSubjects;

  private readonly unitOfWork: UnitOfWork;
  constructor(input: CurriculumFacadeProps) {
    this.unitOfWork = input.unitOfWork;
    this._createCurriculum = input.createCurriculum;
    this._deleteCurriculum = input.deleteCurriculum;
    this._findAllCurriculum = input.findAllCurriculum;
    this._findCurriculum = input.findCurriculum;
    this._updateCurriculum = input.updateCurriculum;
    this._addSubjects = input.addSubjects;
    this._removeSubjects = input.removeSubjects;
  }

  async create(
    input: CreateCurriculumInputDto,
    token: TokenData
  ): Promise<CreateCurriculumOutputDto> {
    return this.unitOfWork.write(() => this._createCurriculum.execute(input, token));
  }
  async find(
    input: FindCurriculumInputDto,
    token: TokenData
  ): Promise<FindCurriculumOutputDto | null> {
    return this.unitOfWork.read(() => this._findCurriculum.execute(input, token));
  }
  async findAll(
    input: FindAllCurriculumInputDto,
    token: TokenData
  ): Promise<FindAllCurriculumOutputDto> {
    return this.unitOfWork.read(() => this._findAllCurriculum.execute(input, token));
  }
  async delete(
    input: DeleteCurriculumInputDto,
    token: TokenData
  ): Promise<DeleteCurriculumOutputDto> {
    return this.unitOfWork.write(() => this._deleteCurriculum.execute(input, token));
  }
  async update(
    input: UpdateCurriculumInputDto,
    token: TokenData
  ): Promise<UpdateCurriculumOutputDto> {
    return this.unitOfWork.write(() => this._updateCurriculum.execute(input, token));
  }
  async addSubjects(
    input: AddSubjectsInputDto,
    token: TokenData
  ): Promise<AddSubjectsOutputDto> {
    return this.unitOfWork.write(() => this._addSubjects.execute(input, token));
  }
  async removeSubjects(
    input: RemoveSubjectsInputDto,
    token: TokenData
  ): Promise<RemoveSubjectsOutputDto> {
    return this.unitOfWork.write(() => this._removeSubjects.execute(input, token));
  }
}
