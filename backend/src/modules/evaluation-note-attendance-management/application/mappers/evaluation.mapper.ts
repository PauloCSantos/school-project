import type { EvaluationApplication } from '../../domain/entity/evaluation-application';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import Evaluation from '@/modules/evaluation-note-attendance-management/domain/entity/evaluation.entity';
export type EvaluationMapperProps = {
  id: string;
  teacher: string;
  lesson: string;
  type: string;
  value: number;
  state: string;
  exactMaximum?: string;
  application?: EvaluationApplication;
};
import { toStateType } from '@/modules/@shared/utils/formatting';
import { ValidationError } from '@/modules/@shared/application/errors/validation.error';
import { FindEvaluationOutputDto } from '../dto/evaluation-usecase.dto';

/**
 * Interface that defines the data structure for mapping Evaluation entities
 */

/**
 * Mapper responsible for converting between Evaluation entity and DTOs
 */
export class EvaluationMapper {
  /**
   * Converts an Evaluation entity into a plain object (DTO) to the repository
   */
  static toObjRepository(input: Evaluation): EvaluationMapperProps {
    if (!input || !(input instanceof Evaluation)) {
      throw new ValidationError('Invalid Evaluation entity provided to mapper');
    }

    return {
      id: input.id.value,
      teacher: input.teacher,
      lesson: input.lesson,
      type: input.type,
      value: input.value,
      state: input.state,
      ...(input.exactMaximum === undefined ? {} : { exactMaximum: input.exactMaximum }),
      ...(input.application === undefined ? {} : { application: input.application }),
    };
  }
  /**
   * Converts an Evaluation entity into a plain object (DTO)
   */
  static toObj(input: Evaluation): FindEvaluationOutputDto {
    if (!input || !(input instanceof Evaluation)) {
      throw new ValidationError('Invalid Evaluation entity provided to mapper');
    }

    return {
      id: input.id.value,
      teacher: input.teacher,
      lesson: input.lesson,
      type: input.type,
      value: input.value,
    };
  }

  /**
   * Converts a plain object (DTO) into an Evaluation entity
   */
  static toInstance(input: EvaluationMapperProps): Evaluation {
    if (!input || !input.id) {
      throw new ValidationError('Invalid evaluation data provided to mapper');
    }

    return new Evaluation({
      id: new Id(input.id),
      teacher: input.teacher,
      lesson: input.lesson,
      type: input.type,
      value: input.value,
      state: toStateType(input.state),
      exactMaximum: input.exactMaximum,
      application: input.application,
    });
  }

  /**
   * Converts a list of Evaluation entities into plain objects (DTOs)
   */
  static toObjList(entities: Evaluation[]): FindEvaluationOutputDto[] {
    return entities.map(entity => this.toObj(entity));
  }

  /**
   * Converts a list of plain objects (DTOs) into Evaluation entities
   */
  static toInstanceList(inputs: EvaluationMapperProps[]): Evaluation[] {
    return inputs.map(input => this.toInstance(input));
  }
}
