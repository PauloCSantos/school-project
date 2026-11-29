import Subject from '../../domain/entity/subject.entity';
import { FindSubjectOutputDto } from '../dto/subject-usecase.dto';

export class SubjectMapper {
  static toObj(input: Subject): FindSubjectOutputDto {
    return { id: input.id.value, name: input.name, description: input.description };
  }
  static toObjList(input: Subject[]): FindSubjectOutputDto[] {
    return input.map(value => this.toObj(value));
  }
}
