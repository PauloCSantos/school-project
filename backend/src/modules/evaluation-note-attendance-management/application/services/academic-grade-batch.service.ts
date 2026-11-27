import type { AcademicGradingAttempt } from '@/modules/subject-curriculum-management/application/public';
import { AcademicDecimal } from '@/modules/@shared/domain/value-object/academic-decimal.value-object';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import { validId } from '@/modules/@shared/utils/validations';
import type { AcademicIndividualGrade } from '../public';

type ExpectedGrade =
  | Readonly<{ kind: 'absent' }>
  | Readonly<{ kind: 'existing'; gradeId: string; version: number }>;

export type GradeBatchItem = Readonly<{
  studentId: string;
  attemptId: string;
  score: string;
  expected: ExpectedGrade;
}>;

type GradeBatchField = 'studentId' | 'attemptId' | 'score' | 'expected';

function invalid(index: number, field: GradeBatchField, reason: string): never {
  throw new AppError(
    ErrorKindEnum.VALIDATION,
    'GRADE_BATCH_INVALID',
    'Corrija os itens indicados no lote.',
    { field: 'items[' + index + '].' + field, reason }
  );
}

function record(
  raw: unknown,
  allowed: readonly string[]
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  return Object.keys(value).every(key => allowed.includes(key)) ? value : null;
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && validId(value);

function expectedGrade(raw: unknown, index: number): ExpectedGrade {
  const expected = record(raw, ['kind', 'gradeId', 'version']);
  if (expected?.kind === 'absent' && Object.keys(expected).length === 1)
    return { kind: 'absent' };
  if (
    expected?.kind === 'existing' &&
    identifier(expected.gradeId) &&
    typeof expected.version === 'number' &&
    Number.isSafeInteger(expected.version) &&
    expected.version > 0
  )
    return {
      kind: 'existing',
      gradeId: expected.gradeId.toLowerCase(),
      version: expected.version,
    };

  return invalid(index, 'expected', 'INVALID_EXPECTATION');
}

export function parseGradeBatchItems(items: unknown): GradeBatchItem[] {
  if (!Array.isArray(items) || items.length < 1 || items.length > 100) {
    throw new AppError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
  }

  const students = new Set<string>();
  return items.map((raw, index) => {
    const item = record(raw, ['studentId', 'attemptId', 'score', 'expected']);
    if (!item || !identifier(item.studentId))
      return invalid(index, 'studentId', 'INVALID_STUDENT');
    if (!identifier(item.attemptId))
      return invalid(index, 'attemptId', 'INVALID_ATTEMPT');
    const studentId = item.studentId.toLowerCase();
    if (students.has(studentId)) return invalid(index, 'studentId', 'DUPLICATE_STUDENT');
    students.add(studentId);

    let score: AcademicDecimal;
    try {
      if (typeof item.score !== 'string') throw new RangeError('Missing grade score');
      score = AcademicDecimal.parse(item.score);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return invalid(index, 'score', 'DECIMAL_RANGE');
    }

    return {
      studentId,
      attemptId: item.attemptId.toLowerCase(),
      score: score.toString(),
      expected: expectedGrade(item.expected, index),
    };
  });
}

export interface AcademicGradeBatchRecords {
  writeBatchGrade(
    context: TokenData,
    evaluationId: string,
    item: GradeBatchItem,
    attempt: AcademicGradingAttempt
  ): Promise<AcademicIndividualGrade>;
}

export class AcademicGradeBatchService {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly records: AcademicGradeBatchRecords
  ) {}

  write(
    context: TokenData,
    evaluationId: string,
    items: readonly Readonly<{ item: GradeBatchItem; attempt: AcademicGradingAttempt }>[]
  ): Promise<AcademicIndividualGrade[]> {
    return this.unitOfWork.write(async () => {
      const grades: AcademicIndividualGrade[] = [];
      for (const [index, { item, attempt }] of items.entries()) {
        if (
          attempt.state !== 'active' ||
          attempt.id !== item.attemptId ||
          attempt.studentId !== item.studentId ||
          !attempt.localEvaluationIds.includes(evaluationId)
        )
          invalid(index, 'attemptId', 'ASSESSMENT_NOT_COVERED');

        try {
          grades.push(
            await this.records.writeBatchGrade(context, evaluationId, item, attempt)
          );
        } catch (error) {
          if (!(error instanceof AppError) || error.kind !== ErrorKindEnum.VALIDATION)
            throw error;
          return invalid(index, 'score', error.code);
        }
      }
      return grades;
    });
  }
}
