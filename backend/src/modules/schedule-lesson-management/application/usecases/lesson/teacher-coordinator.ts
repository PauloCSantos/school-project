import Lesson from '../../../domain/entity/lesson.entity';
import EvaluationGateway from '@/modules/evaluation-note-attendance-management/application/gateway/evaluation.gateway';

/** Runs inside the caller's shared write candidate, before lesson publication. */
export class LessonTeacherCoordinator {
  constructor(private readonly evaluations: EvaluationGateway) {}
  async transfer(tenant: string, current: Lesson, next: Lesson): Promise<void> {
    if (current.teacher === next.teacher) return;
    if (!this.evaluations.findByLesson)
      throw new Error('Complete evaluation query is required');
    const linked = await this.evaluations.findByLesson(tenant, current.id.value);
    for (const evaluation of linked) {
      if (evaluation.teacher === next.teacher) continue;
      evaluation.teacher = next.teacher;
      await this.evaluations.update(tenant, evaluation);
    }
  }
}
