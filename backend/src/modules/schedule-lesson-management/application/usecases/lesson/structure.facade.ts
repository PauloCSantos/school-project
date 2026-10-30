import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type {
  AcademicStructureFacade,
  LessonContext,
  LessonMutationFacade,
} from '../../public';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { CanonicalLessonService, Envelope } from './canonical.service';
import UpdateLesson from './update.usecase';
import type {
  UpdateLessonInputDto,
  UpdateLessonOutputDto,
} from '../../dto/lesson-usecase.dto';

/** Structure owns lesson mutation and exposes only authorized DTOs to other contexts. */
export class LessonStructureFacade
  implements LessonMutationFacade, AcademicStructureFacade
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
  async getLesson(context: TokenData, id: string): Promise<LessonContext> {
    return this.reference((await this.canonical.get(context, id)).data);
  }
  async listLessons(context: TokenData): Promise<LessonContext[]> {
    return this.unitOfWork.read(async () => {
      const result: LessonContext[] = [];
      let cursor: string | null = null;
      do {
        const page = await this.canonical.list(context, {
          'page[size]': '100',
          ...(cursor ? { 'page[after]': cursor } : {}),
        });
        result.push(...page.data.map(data => this.reference(data)));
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
  patchLesson(
    context: TokenData,
    id: string,
    raw: unknown,
    match: unknown
  ): Promise<Envelope> {
    return this.canonical.patch(context, id, raw, match);
  }
  updateLegacyLesson(
    context: TokenData,
    input: UpdateLessonInputDto
  ): Promise<UpdateLessonOutputDto> {
    return this.legacy.execute(input, context);
  }
}
