import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { OfferingLessonReference } from '@/modules/schedule-lesson-management/application/public';
import type {
  AcademicFulfillmentAttempt,
  AcademicOffering,
} from '@/modules/subject-curriculum-management/application/public';
import type {
  AcademicDistributionRecordsFacade,
  AcademicGradingQueryFacade,
  AcademicPolicy,
  ClosedOfferingResult,
  ClosedOfferingSnapshot,
} from '../public';
import { distribution } from './academic-distribution.service';

export type OfferingAttempt = AcademicFulfillmentAttempt & { journeyId: string };
type PendingCode =
  | 'STRUCTURE_INCOMPLETE'
  | 'POLICY_MISSING'
  | 'DISTRIBUTION_INCOMPLETE'
  | 'GRADE_MISSING'
  | 'ENTRY_SCORE_MISSING'
  | 'ATTENDANCE_MISSING'
  | 'NO_REALIZED_OCCURRENCES'
  | 'OFFERING_SUBJECT_UNOFFERED';

const messages: Record<PendingCode, string> = {
  STRUCTURE_INCOMPLETE: 'A composição da realização precisa de conferência.',
  POLICY_MISSING: 'A realização precisa de uma política acadêmica.',
  DISTRIBUTION_INCOMPLETE:
    'A soma dos máximos precisa corresponder ao teto da disciplina.',
  GRADE_MISSING: 'Há uma avaliação exigível sem nota.',
  ENTRY_SCORE_MISSING: 'A nota de entrada precisa ser confirmada.',
  ATTENDANCE_MISSING: 'Há uma presença ou falta a registrar na ocorrência realizada.',
  NO_REALIZED_OCCURRENCES:
    'A tentativa ativa precisa ter uma ocorrência realizada abrangida.',
  OFFERING_SUBJECT_UNOFFERED:
    'A disciplina precisa de uma aula física associada à realização.',
};

type PendingItem = {
  code: PendingCode;
  resourceId: string;
  message: string;
  studentId?: string;
};

type Dependencies = {
  records: Pick<AcademicDistributionRecordsFacade, 'distributionEvaluations'>;
  grading: Pick<AcademicGradingQueryFacade, 'regularResult'>;
  policy(context: TokenData, id: string): AcademicPolicy | undefined;
  attempts(
    context: TokenData,
    lesson: OfferingLessonReference,
    offeringId: string
  ): Promise<{
    attempts: OfferingAttempt[];
    mappedStudents: ReadonlySet<string>;
  }>;
  attendance(
    context: TokenData,
    attempt: OfferingAttempt
  ): Promise<{
    occurrenceIds: string[];
    missingOccurrenceIds: string[];
    marks: { id: string; occurrenceId: string; present: boolean }[];
  }>;
  result(context: TokenData, attempt: OfferingAttempt): Promise<ClosedOfferingResult>;
};

export class AcademicPendingService {
  constructor(private readonly d: Dependencies) {}

  async scan(
    context: TokenData,
    offering: AcademicOffering,
    lessons: readonly OfferingLessonReference[],
    linkedCount: number,
    freeze = false
  ) {
    const items: PendingItem[] = [];
    const candidates: (Omit<ClosedOfferingSnapshot, 'result'> & {
      attempt: OfferingAttempt;
    })[] = [];
    if (offering.state === 'concluded') return { items, snapshots: [] };

    const add = (code: PendingCode, resourceId: string, studentId?: string) => {
      items.push({
        code,
        resourceId,
        message: messages[code],
        ...(studentId ? { studentId } : {}),
      });
    };
    const management = context.role === 'master' || context.role === 'administrator';
    const policy = this.d.policy(context, offering.policyId);
    if (!policy) add('POLICY_MISSING', offering.id);
    if (management) {
      if (linkedCount !== lessons.length || !offering.subjects.length)
        add('STRUCTURE_INCOMPLETE', offering.id);
      for (const subject of offering.subjects) {
        if (
          !lessons.some(
            lesson => lesson.subjectId === subject.subjectId && lesson.state === 'active'
          )
        )
          add('OFFERING_SUBJECT_UNOFFERED', subject.subjectId);
      }
    }

    for (const lesson of lessons) {
      const subject = offering.subjects.find(row => row.subjectId === lesson.subjectId);
      if (!subject || lesson.state !== 'active') {
        add('STRUCTURE_INCOMPLETE', lesson.id);
        continue;
      }
      const evaluations = await this.d.records.distributionEvaluations(
        context,
        lesson.id,
        true
      );
      if (!distribution(lesson.id, subject.gradeCeiling, evaluations, []).complete)
        add('DISTRIBUTION_INCOMPLETE', lesson.id);

      const { attempts, mappedStudents } = await this.d.attempts(
        context,
        lesson,
        offering.id
      );
      if (lesson.studentIds.some(id => !mappedStudents.has(id)))
        add('STRUCTURE_INCOMPLETE', lesson.id);
      if (!policy) continue;

      for (const attempt of attempts) {
        const grade = await this.d.grading.regularResult(
          context,
          attempt,
          subject.gradeCeiling,
          policy
        );
        for (const id of grade.pendingEvaluationIds)
          add('GRADE_MISSING', id, attempt.studentId);
        if (grade.entryScoreMissing)
          add('ENTRY_SCORE_MISSING', attempt.id, attempt.studentId);

        const attendance = await this.d.attendance(context, attempt);
        if (attempt.state === 'active' && !attendance.occurrenceIds.length)
          add('NO_REALIZED_OCCURRENCES', lesson.id, attempt.studentId);
        for (const id of attendance.missingOccurrenceIds)
          add('ATTENDANCE_MISSING', id, attempt.studentId);

        if (freeze) {
          candidates.push({
            attempt,
            policyId: policy.id,
            lessonId: lesson.id,
            studentId: attempt.studentId,
            localScores: grade.localScores,
            attendanceMarks: attendance.marks.map(({ id, occurrenceId, present }) => ({
              id,
              occurrenceId,
              present,
            })),
          });
        }
      }
    }
    const distinct = new Map(items.map(item => [JSON.stringify(item), item]));
    return {
      snapshots: items.length
        ? []
        : await Promise.all(
            candidates.map(async ({ attempt, ...references }) => ({
              ...references,
              result: await this.d.result(context, attempt),
            }))
          ),
      items: [...distinct.values()].sort(
        (a, b) =>
          a.code.localeCompare(b.code) ||
          a.resourceId.localeCompare(b.resourceId) ||
          (a.studentId ?? '').localeCompare(b.studentId ?? '')
      ),
    };
  }
}
