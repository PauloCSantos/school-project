import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type {
  AcademicStructureFacade,
  LessonContext,
  LessonMutationFacade,
  LessonMeeting,
  OfferingLessonFacade,
  OfferingLessonReference,
} from '../../public';
import type {
  AcademicLessonContext,
  AcademicStructureQueryFacade,
} from '../../academic-query.public';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { CanonicalLessonService, Envelope } from './canonical.service';
import UpdateLesson from './update.usecase';
import type {
  UpdateLessonInputDto,
  UpdateLessonOutputDto,
} from '../../dto/lesson-usecase.dto';

/** Structure owns lesson mutation and exposes only authorized DTOs to other contexts. */
export class LessonStructureFacade
  implements
    LessonMutationFacade,
    AcademicStructureFacade,
    AcademicStructureQueryFacade,
    OfferingLessonFacade
{
  constructor(
    private readonly canonical: CanonicalLessonService,
    private readonly legacy: UpdateLesson,
    private readonly unitOfWork: UnitOfWork
  ) {}
  private reference(data: Envelope['data']): LessonContext {
    return {
      id: data.id,
      version: data.version,
      state: data.state,
      teacherId: data.teacherId,
      studentIds: [...data.studentIds],
      meetings: structuredClone(data.meetings),
    };
  }
  private offeringReference(data: Envelope['data']): OfferingLessonReference {
    return {
      ...this.reference(data),
      name: data.name,
      subjectId: data.subjectId,
      durationMinutes: data.durationMinutes,
    };
  }
  async getOfferingLesson(
    context: TokenData,
    lessonId: string
  ): Promise<OfferingLessonReference> {
    return this.offeringReference((await this.canonical.get(context, lessonId)).data);
  }
  listOfferingLessons(context: TokenData): Promise<OfferingLessonReference[]> {
    return this.listReferences(context, data => this.offeringReference(data));
  }
  async initializeOfferingMeetings(
    context: TokenData,
    lessonId: string,
    version: number,
    meetings: ReadonlyArray<Omit<LessonMeeting, 'id'>>
  ): Promise<OfferingLessonReference> {
    const result = await this.canonical.initializeOfferingMeetings(
      context,
      lessonId,
      version,
      meetings
    );
    return this.offeringReference(result.data);
  }
  private academicReference(data: Envelope['data']): AcademicLessonContext {
    return { ...this.reference(data), name: data.name, semester: data.semester };
  }
  async getAcademicLesson(
    context: TokenData,
    id: string
  ): Promise<AcademicLessonContext> {
    return this.academicReference((await this.canonical.get(context, id)).data);
  }
  listAcademicLessons(context: TokenData): Promise<AcademicLessonContext[]> {
    return this.listReferences(context, data => this.academicReference(data));
  }
  async getLesson(context: TokenData, id: string): Promise<LessonContext> {
    return this.reference((await this.canonical.get(context, id)).data);
  }
  listLessons(context: TokenData): Promise<LessonContext[]> {
    return this.listReferences(context, data => this.reference(data));
  }
  private listReferences<T extends LessonContext>(
    context: TokenData,
    project: (data: Envelope['data']) => T
  ): Promise<T[]> {
    return this.unitOfWork.read(async () => {
      const result: T[] = [];
      let cursor: string | null = null;
      do {
        const page = await this.canonical.list(context, {
          'page[size]': '100',
          ...(cursor ? { 'page[after]': cursor } : {}),
        });
        result.push(...page.data.map(project));
        cursor = page.page.next;
      } while (cursor);
      return result;
    });
  }
  async changeTeacher(
    context: TokenData,
    input: { lessonId: string; teacherId: string; version: number }
  ): Promise<LessonContext> {
    return this.reference(
      (
        await this.patchLesson(
          context,
          input.lessonId,
          { teacherId: input.teacherId },
          '"' + input.version + '"'
        )
      ).data
    );
  }
  replaceSchedule: CanonicalLessonService['replaceSchedule'] = (...args) =>
    this.canonical.replaceSchedule(...args);

  patchLesson(
    context: TokenData,
    id: string,
    raw: unknown,
    match: unknown,
    renewMeetings?: boolean
  ): Promise<Envelope> {
    return this.canonical.patch(context, id, raw, match, renewMeetings);
  }
  updateLegacyLesson(
    context: TokenData,
    input: UpdateLessonInputDto
  ): Promise<UpdateLessonOutputDto> {
    return this.legacy.execute(input, context);
  }
}
