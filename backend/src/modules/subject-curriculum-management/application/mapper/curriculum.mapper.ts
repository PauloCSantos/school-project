import Curriculum from '../../domain/entity/curriculum.entity';
import { FindCurriculumOutputDto } from '../dto/curriculum-usecase.dto';

export class CurriculumMapper {
  static toObj(input: Curriculum): FindCurriculumOutputDto {
    return {
      id: input.id.value,
      name: input.name,
      yearsToComplete: input.yearsToComplete,
      subjectsList: [...input.subjectList],
    };
  }
  static toObjList(input: Curriculum[]): FindCurriculumOutputDto[] {
    return input.map(value => this.toObj(value));
  }
}
