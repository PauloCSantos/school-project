import type { AcademicOffering } from '../../domain/entity/academic-offering.entity';
import type {
  AcademicShift,
  AcademicStructureDefinition,
} from '../../domain/entity/academic-structure.entity';

export interface AcademicStateGateway {
  findShift(schoolId: string, shiftId: string): AcademicShift | undefined;
  listShifts(schoolId: string): AcademicShift[];
  saveShift(schoolId: string, shift: AcademicShift): void;
  findStructure(
    schoolId: string,
    curriculumId: string
  ): AcademicStructureDefinition | undefined;
  saveStructure(schoolId: string, structure: AcademicStructureDefinition): void;
  findOffering(schoolId: string, offeringId: string): AcademicOffering | undefined;
  listOfferings(schoolId: string): AcademicOffering[];
  saveOffering(schoolId: string, offering: AcademicOffering): void;
  lessonIds(schoolId: string, offeringId: string): string[];
  offerIds(schoolId: string, lessonId: string): string[];
  addLesson(schoolId: string, offeringId: string, lessonId: string): void;
}
