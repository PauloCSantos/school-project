import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type { AcademicStateGateway } from '../../../application/gateway/academic-state.gateway';
import type { AcademicOffering } from '../../../domain/entity/academic-offering.entity';
import type {
  AcademicShift,
  AcademicStructureDefinition,
} from '../../../domain/entity/academic-structure.entity';

type SchoolState = {
  shifts: Map<string, AcademicShift>;
  structures: Map<string, AcademicStructureDefinition>;
  offerings: Map<string, AcademicOffering>;
  lessonIdsByOffering: Map<string, Set<string>>;
  offeringIdsByLesson: Map<string, Set<string>>;
};

function copyOffering(offering: AcademicOffering): AcademicOffering {
  return {
    ...offering,
    calendar: { ...offering.calendar },
    subjects: offering.subjects.map(subject => ({ ...subject })),
  };
}

export class MemoryAcademicStateRepository implements AcademicStateGateway {
  constructor(private readonly database: MemoryDatabase) {
    this.schools();
  }

  private schools(): Map<string, SchoolState> {
    return this.database.collection('academicStructureBySchool', () => new Map());
  }

  private school(schoolId: string): SchoolState {
    const schools = this.schools();
    const existing = schools.get(schoolId);
    if (existing) return existing;
    const state: SchoolState = {
      shifts: new Map(),
      structures: new Map(),
      offerings: new Map(),
      lessonIdsByOffering: new Map(),
      offeringIdsByLesson: new Map(),
    };
    schools.set(schoolId, state);
    return state;
  }

  findShift(schoolId: string, shiftId: string): AcademicShift | undefined {
    return structuredClone(this.schools().get(schoolId)?.shifts.get(shiftId));
  }

  listShifts(schoolId: string): AcademicShift[] {
    return Array.from(this.schools().get(schoolId)?.shifts.values() ?? [], shift =>
      structuredClone(shift)
    );
  }

  saveShift(schoolId: string, shift: AcademicShift): void {
    this.school(schoolId).shifts.set(shift.id, structuredClone(shift));
  }

  findStructure(
    schoolId: string,
    curriculumId: string
  ): AcademicStructureDefinition | undefined {
    return structuredClone(this.schools().get(schoolId)?.structures.get(curriculumId));
  }

  saveStructure(schoolId: string, structure: AcademicStructureDefinition): void {
    this.school(schoolId).structures.set(
      structure.curriculumId,
      structuredClone(structure)
    );
  }

  findOffering(schoolId: string, offeringId: string): AcademicOffering | undefined {
    const offering = this.schools().get(schoolId)?.offerings.get(offeringId);
    return offering && copyOffering(offering);
  }

  listOfferings(schoolId: string): AcademicOffering[] {
    return Array.from(
      this.schools().get(schoolId)?.offerings.values() ?? [],
      copyOffering
    );
  }

  saveOffering(schoolId: string, offering: AcademicOffering): void {
    this.school(schoolId).offerings.set(offering.id, copyOffering(offering));
  }

  lessonIds(schoolId: string, offeringId: string): string[] {
    return [...(this.schools().get(schoolId)?.lessonIdsByOffering.get(offeringId) ?? [])];
  }

  offerIds(schoolId: string, lessonId: string): string[] {
    return [...(this.schools().get(schoolId)?.offeringIdsByLesson.get(lessonId) ?? [])];
  }

  addLesson(schoolId: string, offeringId: string, lessonId: string): void {
    const { lessonIdsByOffering, offeringIdsByLesson } = this.school(schoolId);
    const lessons = lessonIdsByOffering.get(offeringId) ?? new Set<string>();
    const offerings = offeringIdsByLesson.get(lessonId) ?? new Set<string>();
    lessons.add(lessonId);
    offerings.add(offeringId);
    lessonIdsByOffering.set(offeringId, lessons);
    offeringIdsByLesson.set(lessonId, offerings);
  }
}
