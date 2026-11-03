import { randomUUID } from 'crypto';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { VersionedRecords } from '../gateway/records-state.gateway';
import type {
  CreateEvaluationInputDto,
  CreateEvaluationOutputDto,
  UpdateEvaluationInputDto,
  UpdateEvaluationOutputDto,
  DeleteEvaluationInputDto,
  DeleteEvaluationOutputDto,
} from '../dto/evaluation-usecase.dto';
import type { AcademicRecordsService } from './academic-records.service';

export interface EvaluationCommands {
  create(
    input: CreateEvaluationInputDto,
    context: TokenData
  ): Promise<CreateEvaluationOutputDto>;
  update(
    input: UpdateEvaluationInputDto,
    context: TokenData
  ): Promise<UpdateEvaluationOutputDto>;
  deactivate(
    input: DeleteEvaluationInputDto,
    context: TokenData
  ): Promise<DeleteEvaluationOutputDto>;
}

/** Maps the existing versionless adapter to the canonical rules inside one write. */
export class LegacyEvaluationCommands implements EvaluationCommands {
  constructor(
    private readonly records: AcademicRecordsService,
    private readonly versions: VersionedRecords,
    private readonly unitOfWork: UnitOfWork
  ) {}
  async create(
    input: CreateEvaluationInputDto,
    context: TokenData
  ): Promise<CreateEvaluationOutputDto> {
    const result = await this.records.create(
      'evaluation',
      context,
      {
        lessonId: input.lesson,
        teacherId: input.teacher,
        type: input.type,
        maxScore: input.value,
      },
      randomUUID()
    );
    return { id: result.data.id };
  }
  update(
    input: UpdateEvaluationInputDto,
    context: TokenData
  ): Promise<UpdateEvaluationOutputDto> {
    return this.unitOfWork.write(async () => {
      const raw = {
        ...(input.lesson !== undefined ? { lessonId: input.lesson } : {}),
        ...(input.teacher !== undefined ? { teacherId: input.teacher } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.value !== undefined ? { maxScore: input.value } : {}),
      };
      const result = await this.records.patch(
        'evaluation',
        context,
        input.id,
        raw,
        '"' + this.versions.version(context.masterId, input.id) + '"'
      );
      return {
        id: result.data.id,
        lesson: result.data.lessonId!,
        teacher: result.data.teacherId!,
        type: result.data.type!,
        value: result.data.maxScore!,
      };
    });
  }
  deactivate(
    input: DeleteEvaluationInputDto,
    context: TokenData
  ): Promise<DeleteEvaluationOutputDto> {
    return this.unitOfWork.write(async () => {
      await this.records.deactivate(
        'evaluation',
        context,
        input.id,
        '"' + this.versions.version(context.masterId, input.id) + '"'
      );
      return { message: 'Operation completed successfully' };
    });
  }
}
